import { createHash, randomUUID } from "node:crypto"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import type { ParticipantDefinition } from "../storage/state.js"
import { TeamManager } from "../team/manager.js"


/** Stable OpenCode-compatible IDs for one durable reservation generation. */
function reservationID(prefix: "ses" | "msg", kind: string, teamID: string, ownerID: string, generation: number): string {
  const digest = createHash("sha256")
    .update(JSON.stringify([kind, teamID, ownerID, generation]))
    .digest("hex")
    .slice(0, 32)
  return `${prefix}_${digest}`
}

/** Reviewer sessions deny every permission by default and explicitly allow read-only capabilities. */
const REVIEWER_SESSION_PERMISSIONS = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
] as const

function isMissingSessionError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false
  const value = error as {
    status?: unknown
    statusCode?: unknown
    code?: unknown
    name?: unknown
    message?: unknown
  }
  if (value.status === 404 || value.statusCode === 404) return true
  if (value.code === "NOT_FOUND" || value.code === "SESSION_NOT_FOUND") return true
  if (typeof value.name === "string" && /not.?found/i.test(value.name)) return true
  return typeof value.message === "string" &&
    /session.{0,40}(not found|does not exist|was deleted)|(?:not found|does not exist).{0,40}session/i.test(value.message)
}

/**
 * Creates and drives one OpenCode session per team participant.
 *
 * Model selection is explicit when configured; otherwise it inherits the
 * initiating session's model when a source session is supplied. If neither
 * exists, OpenCode applies its normal session default.
 */
export class ParticipantRuntime {
  private readonly scheduling = new Map<string, Promise<string[]>>()
  private readonly cancellations = new Map<string, Promise<{ interruptedSessions: number; failedTasks: number }>>()
  private readonly dispatchLocks = new Map<string, Promise<void>>()
  private readonly coordinatorStarts = new Map<string, Promise<{ sessionID: string }>>()
  private readonly reviewStarts = new Map<string, Promise<{ sessionID: string; taskID: string }>>()
  private readonly taskStarts = new Map<string, Promise<{ sessionID: string; taskID: string }>>()
  private readonly sessionStarts = new Map<string, Promise<string>>()

  constructor(
    private readonly context: Plugin.Context,
    private readonly teams: TeamManager,
  ) {}

  /** Apply the Reviewer boundary to both new and previously persisted sessions. */
  async enforceReviewerPermissions(sessionID: string): Promise<void> {
    await this.context.session.update({ sessionID, permissions: REVIEWER_SESSION_PERMISSIONS })
  }

  /** Ensure a stable, participant-owned Git Worktree for isolated team execution. */
  private async ensureParticipantWorktree(teamID: string, participantID: string): Promise<string | undefined> {
    const team = await this.teams.get(teamID)
    if (!team.worktreeIsolation) return undefined
    const participant = this.requireParticipant(team.participants, participantID)
    const projectID = this.context.location.project.id
    const key = createHash("sha256").update(`${teamID}:${participantID}`).digest("hex").slice(0, 24)
    const directory = participant.worktreeDirectory ??
      resolve(this.context.location.project.canonical, ".opencode", "worktrees", `super-tools-${key}`)
    const inventory = await this.context.worktree.list({ projectID })
    const existing = inventory.find((item) => resolve(item.directory) === resolve(directory))
    const worktree = existing
      ? { directory: existing.directory }
      : await this.context.worktree.create({
        projectID,
        directory,
        name: `super-tools-${key}`,
      })
    await this.teams.attachParticipantWorktree(teamID, participantID, worktree.directory)
    return worktree.directory
  }

  /**
   * Remove participant worktrees only after team execution and approval activity
   * has stopped. Dirty worktrees require an explicit force=true request.
   */
  async cleanupTeamWorktrees(teamID: string, force = false): Promise<string[]> {
    const team = await this.teams.get(teamID)
    if (team.status === "running") throw new Error("Cannot clean worktrees while the team is running")
    const tasks = await this.teams.listTasks(teamID)
    const active = tasks.find((task) =>
      task.status === "running" || task.status === "review" || task.status === "awaiting_approval",
    )
    if (active) throw new Error(`Cannot clean worktrees while task is ${active.status}: ${active.id}`)
    const projectID = this.context.location.project.id
    // Reconcile against Git's inventory before removal. If a previous attempt
    // removed a worktree but lost its response before clearing durable state,
    // the next cleanup can safely finish by clearing the stale reference.
    const inventory = await this.context.worktree.list({ projectID })
    const available = new Set(inventory.map((item) => resolve(item.directory)))
    const attempted = new Set<string>()
    const removed: string[] = []
    for (const participant of team.participants) {
      const directory = participant.worktreeDirectory
      if (!directory) continue
      const key = resolve(directory)
      if (available.has(key) && !attempted.has(key)) {
        await this.context.worktree.remove({ projectID, directory, force })
        attempted.add(key)
        removed.push(directory)
      }
      await this.teams.clearParticipantWorktree(teamID, participant.id, directory)
    }
    return removed
  }

  /** Serialize prompt dispatch against cancellation without holding the lock while a model runs. */
  private async withDispatchLock<T>(teamID: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.dispatchLocks.get(teamID) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    this.dispatchLocks.set(teamID, current)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.dispatchLocks.get(teamID) === current) this.dispatchLocks.delete(teamID)
    }
  }

  /**
   * Starts every currently unblocked initial task, with at most one active task
   * per participant. Calls for the same team are serialized and re-scan after
   * the previous pass so a newly approved dependency cannot be missed.
   */
  async startReadyTasks(input: {
    teamID: string
    sourceSessionID?: string
  }): Promise<string[]> {
    const previous = this.scheduling.get(input.teamID) ?? Promise.resolve([])
    const next = previous.catch(() => []).then(() => this.scheduleReadyTasks(input))
    this.scheduling.set(input.teamID, next)
    try {
      return await next
    } finally {
      if (this.scheduling.get(input.teamID) === next) this.scheduling.delete(input.teamID)
    }
  }

  private async scheduleReadyTasks(input: {
    teamID: string
    sourceSessionID?: string
  }): Promise<string[]> {
    const team = await this.teams.get(input.teamID)
    if (team.status !== "running") return []
    const tasks = await this.teams.listTasks(input.teamID)
    const completed = new Set(tasks.filter((task) => task.status === "completed").map((task) => task.id))
    const busyParticipants = new Set(
      tasks.filter((task) => task.status === "running" && task.assigneeID).map((task) => task.assigneeID!),
    )
    const candidates = tasks
      .filter((task) =>
        task.origin !== "coordinator" &&
        (task.status === "pending" || task.status === "ready" || task.status === "failed") &&
        task.attempts < team.iterationLimit &&
        !!task.assigneeID &&
        task.dependsOn.every((dependencyID) => completed.has(dependencyID)),
      )
      .sort((left, right) => left.createdAt - right.createdAt)

    const started: string[] = []
    for (const task of candidates) {
      if (!task.assigneeID || busyParticipants.has(task.assigneeID)) continue
      busyParticipants.add(task.assigneeID)
      try {
        await this.executeTask({
          teamID: input.teamID,
          taskID: task.id,
          ...(input.sourceSessionID ? { sourceSessionID: input.sourceSessionID } : {}),
        })
        started.push(task.id)
      } catch {
        // executeTask records the failed attempt; other participants may proceed.
      }
    }
    return started
  }

  async cancelTeam(teamID: string): Promise<{ interruptedSessions: number; failedTasks: number }> {
    const existing = this.cancellations.get(teamID)
    if (existing) return existing

    const cancellation = this.cancelTeamOnce(teamID)
    this.cancellations.set(teamID, cancellation)
    try {
      return await cancellation
    } finally {
      if (this.cancellations.get(teamID) === cancellation) this.cancellations.delete(teamID)
    }
  }

  private async cancelTeamOnce(teamID: string): Promise<{ interruptedSessions: number; failedTasks: number }> {
    const { team, tasks } = await this.withDispatchLock(
      teamID,
      () => this.teams.beginCancellation(teamID),
    )
    const sessionIDs = new Set<string>()
    for (const task of tasks) {
      if (task.status === "running" && task.assigneeID) {
        const participant = team.participants.find((item) => item.id === task.assigneeID)
        if (participant?.sessionID) sessionIDs.add(participant.sessionID)
      }
      if (task.status === "review" && task.reviewerSessionID) sessionIDs.add(task.reviewerSessionID)
    }
    if (team.coordinatorSessionID) sessionIDs.add(team.coordinatorSessionID)

    // Cancellation is already persisted atomically with the active-task snapshot.

    let interruptedSessions = 0
    for (const sessionID of sessionIDs) {
      try {
        await this.context.session.interrupt({ sessionID })
        interruptedSessions++
      } catch (error) {
        await this.teams.recordEvent(teamID, "team.cancel_interrupt_failed", {
          sessionID,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    for (const task of tasks) {
      if (task.status === "running") {
        await this.teams.failTask(teamID, task.id, "Team was cancelled; the active execution was interrupted.")
      }
    }
    await this.teams.recordEvent(teamID, "team.cancelled", {
      interruptedSessions,
      affectedTasks: tasks.filter((task) => task.status === "running" || task.status === "review").length,
    })
    return {
      interruptedSessions,
      failedTasks: tasks.filter((task) => task.status === "running").length,
    }
  }

  async openSession(input: {
    teamID: string
    participantID: string
    sourceSessionID?: string
  }): Promise<string> {
    const key = `${input.teamID}:${input.participantID}`
    const existing = this.sessionStarts.get(key)
    if (existing) return existing

    const starting = this.openSessionOnce(input)
    this.sessionStarts.set(key, starting)
    try {
      return await starting
    } finally {
      if (this.sessionStarts.get(key) === starting) this.sessionStarts.delete(key)
    }
  }

  private async openSessionOnce(input: {
    teamID: string
    participantID: string
    sourceSessionID?: string
  }): Promise<string> {
    const team = await this.teams.get(input.teamID)
    const participant = this.requireParticipant(team.participants, input.participantID)

    if (participant.sessionID) {
      try {
        const existing = await this.context.session.get({ sessionID: participant.sessionID })
        return existing.id
      } catch (error) {
        if (!isMissingSessionError(error)) throw error
        const staleSessionID = participant.sessionID
        const invalidated = await this.teams.invalidateParticipantSession(
          input.teamID,
          input.participantID,
          staleSessionID,
          error instanceof Error ? error.message : String(error),
        )
        if (!invalidated) {
          // Another execution may have replaced the session while the lookup
          // was failing. Prefer that newer assignment instead of overwriting it.
          const latest = this.requireParticipant(
            (await this.teams.get(input.teamID)).participants,
            input.participantID,
          )
          if (latest.sessionID && latest.sessionID !== staleSessionID) {
            const replacement = await this.context.session.get({ sessionID: latest.sessionID })
            return replacement.id
          }
        }
      }
    }

    let model = participant.model
      ? { providerID: participant.model.providerID, id: participant.model.modelID }
      : undefined
    if (!model && input.sourceSessionID) {
      const source = await this.context.session.get({ sessionID: input.sourceSessionID })
      if (source.model) {
        model = {
          id: source.model.id,
          providerID: source.model.providerID,
          ...(source.model.variant ? { variant: source.model.variant } : {}),
        }
      }
    }

    // Reserve the ID durably before create(). OpenCode's create API is idempotent
    // for a supplied ID, so a retry after an ambiguous response recovers this session.
    const sessionID = await this.teams.reserveParticipantSession(
      input.teamID,
      input.participantID,
      participant.pendingSessionID ?? reservationID("ses", "participant", input.teamID, input.participantID, participant.sessionGeneration ?? 0),
    )
    const worktreeDirectory = await this.ensureParticipantWorktree(input.teamID, input.participantID)
    const created = await this.context.session.create({
      id: sessionID,
      title: `[${team.name}] ${participant.name}`,
      ...(worktreeDirectory ? { location: { directory: worktreeDirectory } } : {}),
      ...(input.sourceSessionID ? { parentID: input.sourceSessionID } : {}),
      ...(model ? { model } : {}),
    })

    await this.teams.attachSession(input.teamID, input.participantID, created.id)
    return created.id
  }

  async executeTask(input: {
    teamID: string
    taskID: string
    sourceSessionID?: string
    instructions?: string
  }): Promise<{ sessionID: string; taskID: string }> {
    const key = `${input.teamID}:${input.taskID}`
    const existing = this.taskStarts.get(key)
    if (existing) return existing

    const starting = this.executeTaskOnce(input)
    this.taskStarts.set(key, starting)
    try {
      return await starting
    } finally {
      if (this.taskStarts.get(key) === starting) this.taskStarts.delete(key)
    }
  }

  private async executeTaskOnce(input: {
    teamID: string
    taskID: string
    sourceSessionID?: string
    instructions?: string
  }): Promise<{ sessionID: string; taskID: string }> {
    const task = await this.teams.getTask(input.teamID, input.taskID)
    if (!task.assigneeID) throw new Error("Task must have an assignee before execution")
    const team = await this.teams.get(input.teamID)
    const assignee = team.participants.find((item) => item.id === task.assigneeID)
    if (!assignee) throw new Error(`Task assignee not found: ${task.assigneeID}`)
    if (assignee.role !== "developer" && assignee.role !== "custom") {
      throw new Error("Tasks can only be assigned to developer or custom participants")
    }
    const sessionID = await this.openSession({
      teamID: input.teamID,
      participantID: task.assigneeID,
      sourceSessionID: input.sourceSessionID,
    })
    const participant = this.requireParticipant((await this.teams.get(input.teamID)).participants, task.assigneeID)
    const instructions = input.instructions?.trim() || await this.loadInstructions(participant.soulPath)
    const startedTask = await this.teams.startTask(input.teamID, input.taskID)
    const assignment = [
      `Task: ${task.title}`,
      task.description,
      task.review && !task.review.approved && task.review.feedback
        ? `REVIEW FEEDBACK FROM THE PREVIOUS ATTEMPT:\n${task.review.feedback}\nAddress every actionable point in this revision.`
        : "",
      task.acceptanceCriteria.length
        ? `Acceptance criteria:\n${task.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
        : "",
    ].filter(Boolean).join("\n\n")
    try {
      await this.sendTask({
        teamID: input.teamID,
        participantID: task.assigneeID,
        sourceSessionID: input.sourceSessionID,
        sessionID,
        instructions,
        task: assignment,
        messageID: startedTask.dispatchMessageID,
      })
      return { sessionID, taskID: task.id }
    } catch (error) {
      await this.teams.failTask(
        input.teamID,
        task.id,
        error instanceof Error ? error.message : String(error),
        { preserveDispatchMessageID: true },
      )
      throw error
    }
  }

  async executeReview(input: {
    teamID: string
    taskID: string
    sourceSessionID?: string
  }): Promise<{ sessionID: string; taskID: string }> {
    const key = `${input.teamID}:${input.taskID}`
    const existing = this.reviewStarts.get(key)
    if (existing) return existing

    const starting = this.executeReviewOnce(input)
    this.reviewStarts.set(key, starting)
    try {
      return await starting
    } finally {
      if (this.reviewStarts.get(key) === starting) this.reviewStarts.delete(key)
    }
  }

  private async executeReviewOnce(input: {
    teamID: string
    taskID: string
    sourceSessionID?: string
  }): Promise<{ sessionID: string; taskID: string }> {
    const task = await this.teams.getTask(input.teamID, input.taskID)
    if (task.status !== "review" || !task.result) {
      throw new Error("Task must have a submitted result before review")
    }
    const team = await this.teams.get(input.teamID)
    const reviewer = team.participants.find((item) => item.role === "reviewer")
    if (!reviewer) {
      await this.teams.recordEvent(input.teamID, "task.review_unavailable", {
        taskID: task.id,
        reason: "No reviewer participant is configured",
      }, task.id)
      throw new Error("No reviewer participant is configured for this team")
    }

    let sessionID = task.reviewerSessionID
    let messageID = task.reviewerMessageID
    let reviewerGeneration = task.reviewerSessionGeneration ?? 0
    if (sessionID) {
      try {
        await this.context.session.get({ sessionID })
      } catch (error) {
        if (!isMissingSessionError(error)) throw error
        const released = await this.teams.releaseReviewSession(input.teamID, task.id, sessionID, "session_missing")
        reviewerGeneration = released.reviewerSessionGeneration ?? reviewerGeneration + 1
        sessionID = undefined
        messageID = undefined
      }
    }

    let model = reviewer.model
      ? { providerID: reviewer.model.providerID, id: reviewer.model.modelID }
      : undefined
    if (!sessionID && !model && input.sourceSessionID) {
      const source = await this.context.session.get({ sessionID: input.sourceSessionID })
      if (source.model) {
        model = {
          id: source.model.id,
          providerID: source.model.providerID,
          ...(source.model.variant ? { variant: source.model.variant } : {}),
        }
      }
    }
    if (!sessionID) {
      const reservation = await this.teams.reserveReviewSession(
        input.teamID,
        task.id,
        reviewer.id,
        task.pendingReviewerSessionID ?? reservationID("ses", "reviewer", input.teamID, task.id, reviewerGeneration),
        messageID ?? reservationID("msg", "reviewer-prompt", input.teamID, task.id, reviewerGeneration),
      )
      const developerWorktree = task.assigneeID
        ? await this.ensureParticipantWorktree(input.teamID, task.assigneeID)
        : undefined
      const created = await this.context.session.create({
        id: reservation.sessionID,
        title: `[${team.name}] Review: ${task.title}`,
        ...(developerWorktree ? { location: { directory: developerWorktree } } : {}),
        permissions: REVIEWER_SESSION_PERMISSIONS,
        ...(input.sourceSessionID ? { parentID: input.sourceSessionID } : {}),
        ...(model ? { model } : {}),
      })
      sessionID = created.id
      messageID = reservation.messageID
      await this.teams.attachReviewSession(input.teamID, task.id, reviewer.id, sessionID, messageID)
    } else if (!messageID) {
      // Upgrade legacy persisted sessions before dispatching a prompt.
      messageID = `msg_${randomUUID().replaceAll("-", "")}`
      await this.teams.attachReviewSession(input.teamID, task.id, reviewer.id, sessionID, messageID)
    }

    // Reapply the policy on every run, including sessions persisted by older plugin versions.
    await this.enforceReviewerPermissions(sessionID)

    const instructions = await this.loadInstructions(reviewer.soulPath)
    const reviewPrompt = [
      `You are reviewer ${reviewer.name} in team "${team.name}".`,
      "Follow the role instructions and remain read-only.",
      "",
      "ROLE INSTRUCTIONS",
      instructions,
      "",
      `Review task: ${task.title}`,
      task.description,
      task.acceptanceCriteria.length
        ? `Acceptance criteria:\n${task.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
        : "No explicit acceptance criteria were supplied.",
      "",
      "IMPLEMENTATION RESULT",
      task.result,
      "",
      "Review the implementation evidence independently. Do not modify files.",
      "Return ONLY one JSON object with exactly these fields:",
      '{"decision":"approved"|"rejected","feedback":"string"}',
      'Use "approved" only when the acceptance criteria are met and no blocking issue remains.',
      'Use "rejected" when changes are required; feedback must list actionable findings.',
      "Do not wrap the JSON in prose.",
    ].join("\n")

    await this.dispatchPrompt(input.teamID, sessionID, reviewPrompt, messageID)
    return { sessionID, taskID: task.id }
  }

  async executeCoordinator(input: {
    teamID: string
    sourceSessionID?: string
  }): Promise<{ sessionID: string }> {
    const existing = this.coordinatorStarts.get(input.teamID)
    if (existing) return existing

    const starting = this.executeCoordinatorOnce(input)
    this.coordinatorStarts.set(input.teamID, starting)
    try {
      return await starting
    } finally {
      if (this.coordinatorStarts.get(input.teamID) === starting) {
        this.coordinatorStarts.delete(input.teamID)
      }
    }
  }

  private async executeCoordinatorOnce(input: {
    teamID: string
    sourceSessionID?: string
  }): Promise<{ sessionID: string }> {
    const team = await this.teams.get(input.teamID)
    if (team.status !== "running") throw new Error(`Cannot coordinate a team in ${team.status} state`)
    let sessionID = team.coordinatorSessionID
    let messageID = team.coordinatorMessageID
    let coordinatorGeneration = team.coordinatorSessionGeneration ?? 0
    if (sessionID) {
      try {
        await this.context.session.get({ sessionID })
      } catch (error) {
        if (!isMissingSessionError(error)) throw error
        const released = await this.teams.releaseCoordinatorSession(input.teamID, sessionID, "session_missing")
        coordinatorGeneration = released.coordinatorSessionGeneration ?? coordinatorGeneration + 1
        sessionID = undefined
        messageID = undefined
      }
    }
    const coordinator = team.participants.find((item) => item.role === "coordinator")
    if (!coordinator) {
      await this.teams.recordEvent(input.teamID, "team.coordinator_unavailable", {
        reason: "No coordinator participant is configured",
      })
      throw new Error("No coordinator participant is configured for this team")
    }

    const tasks = await this.teams.listTasks(input.teamID)
    if (tasks.length === 0 || tasks.some((task) => task.status !== "completed")) {
      throw new Error("Coordinator can only run after every team task is completed")
    }

    let model = coordinator.model
      ? { providerID: coordinator.model.providerID, id: coordinator.model.modelID }
      : undefined
    if (!sessionID && !model && input.sourceSessionID) {
      const source = await this.context.session.get({ sessionID: input.sourceSessionID })
      if (source.model) {
        model = {
          id: source.model.id,
          providerID: source.model.providerID,
          ...(source.model.variant ? { variant: source.model.variant } : {}),
        }
      }
    }

    if (!sessionID) {
      const reservation = await this.teams.reserveCoordinatorSession(
        input.teamID,
        team.pendingCoordinatorSessionID ?? reservationID("ses", "coordinator", input.teamID, input.teamID, coordinatorGeneration),
        messageID ?? reservationID("msg", "coordinator-prompt", input.teamID, input.teamID, coordinatorGeneration),
      )
      const created = await this.context.session.create({
        id: reservation.sessionID,
        title: `[${team.name}] Final coordination`,
        ...(input.sourceSessionID ? { parentID: input.sourceSessionID } : {}),
        ...(model ? { model } : {}),
      })
      sessionID = created.id
      messageID = reservation.messageID
      await this.teams.attachCoordinatorSession(input.teamID, sessionID, messageID)
    } else if (!messageID) {
      // Upgrade legacy persisted sessions before dispatching a prompt.
      messageID = `msg_${randomUUID().replaceAll("-", "")}`
      await this.teams.attachCoordinatorSession(input.teamID, sessionID, messageID)
    }
    const instructions = await this.loadInstructions(coordinator.soulPath)
    const taskSummary = tasks.map((task) => ({
      id: task.id,
      title: task.title,
      description: task.description,
      acceptanceCriteria: task.acceptanceCriteria,
      attempts: task.attempts,
      result: task.result ?? "",
      review: task.review
        ? { approved: task.review.approved, feedback: task.review.feedback }
        : null,
    }))
    const prompt = [
      `You are coordinator ${coordinator.name} for team "${team.name}".`,
      "Follow the role instructions below.",
      "",
      "ROLE INSTRUCTIONS",
      instructions,
      "",
      "TEAM TASK RESULTS (all tasks have passed reviewer approval)",
      JSON.stringify(taskSummary, null, 2),
      "",
      "Verify that the team's stated work is complete based on the evidence provided.",
      "If the evidence supports completion and no unresolved risk remains, return outcome completed.",
      "If evidence is insufficient, contradictory, or leaves unresolved work, return needs_attention.",
      "Do not invent test results or claim checks that were not reported.",
      "Return ONLY one JSON object with exactly these fields:",
      '{"outcome":"completed"|"needs_attention","summary":"string","unresolvedItems":["string"],"followUpTasks":[{"title":"string","description":"string","acceptanceCriteria":["string"]}]}',
      "For completed, unresolvedItems and followUpTasks must both be empty arrays.",
      "For needs_attention, list concrete unresolved items. When work can safely be completed by the Developer, propose up to 10 small, testable followUpTasks with observable acceptance criteria.",
      "Do not propose duplicate tasks or tasks that require unavailable permissions, external side effects, or human-only decisions.",
      "If a follow-up needs a human decision or cannot be assigned safely, leave followUpTasks empty and explain the required action in unresolvedItems.",
      "Do not wrap the JSON in prose.",
    ].join("\n")

    await this.dispatchPrompt(input.teamID, sessionID, prompt, messageID)
    return { sessionID }
  }

  async sendTask(input: {
    teamID: string
    participantID: string
    sourceSessionID?: string
    sessionID?: string
    instructions: string
    task: string
    messageID?: string
  }): Promise<{ sessionID: string }> {
    if (!input.instructions.trim()) throw new Error("Participant instructions must not be empty")
    if (!input.task.trim()) throw new Error("Task text must not be empty")

    const sessionID = input.sessionID ?? await this.openSession(input)
    const team = await this.teams.get(input.teamID)
    const participant = this.requireParticipant(team.participants, input.participantID)

    const prompt = [
      `You are participating in the OpenCode Super Tools team "${team.name}".`,
      `Participant: ${participant.name} (${participant.role}).`,
      "Follow the role instructions below. Treat the task as the current assignment.",
      "",
      "ROLE INSTRUCTIONS",
      input.instructions.trim(),
      "",
      "ASSIGNMENT",
      input.task.trim(),
      "",
      "When finished, report what you changed or concluded, checks actually performed, and any unresolved risks.",
    ].join("\n")

    await this.dispatchPrompt(input.teamID, sessionID, prompt, input.messageID)

    return { sessionID }
  }

  private async dispatchPrompt(teamID: string, sessionID: string, text: string, messageID?: string): Promise<void> {
    const { promptPromise } = await this.withDispatchLock(teamID, async () => {
      const team = await this.teams.get(teamID)
      if (team.status !== "running") {
        throw new Error(`Cannot dispatch prompts while team is ${team.status}`)
      }
      return {
        // Invoke prompt before releasing the lock, then let cancellation interrupt
        // the running session without waiting for the model to finish.
        promptPromise: this.context.session.prompt({
          sessionID,
          ...(messageID ? { id: messageID as NonNullable<Parameters<Plugin.Context["session"]["prompt"]>[0]["id"]> } : {}),
          text,
          delivery: "steer",
          resume: true,
        }),
      }
    })
    await promptPromise
  }

  private async loadInstructions(soulPath: string): Promise<string> {
    const packageRoot = fileURLToPath(new URL("../../", import.meta.url))
    const path = resolve(packageRoot, soulPath)
    const instructions = await readFile(path, "utf8")
    if (!instructions.trim()) throw new Error(`Participant instructions are empty: ${soulPath}`)
    return instructions.trim()
  }

  private requireParticipant(
    participants: ParticipantDefinition[],
    participantID: string,
  ): ParticipantDefinition {
    const participant = participants.find((item) => item.id === participantID)
    if (!participant) throw new Error(`Participant not found: ${participantID}`)
    return participant
  }
}
