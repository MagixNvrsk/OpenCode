import { randomUUID } from "node:crypto"
import type { AuditEvent, ParticipantDefinition, TaskRecord, TeamRecord, TeamStatus } from "../storage/state.js"
import { diagnoseTeam as buildTeamDiagnostics, type TeamDiagnosticReport } from "./diagnostics.js"
import { StateStore } from "../storage/state.js"

export const DEFAULT_EXECUTION_TIMEOUT_MS = 30 * 60 * 1000
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 5 * 60 * 1000
const MAX_EXECUTION_TIMEOUT_MS = 24 * 60 * 60 * 1000

export interface CreateTeamInput {
  name: string
  participants?: ParticipantDefinition[]
  iterationLimit?: number
  executionTimeoutMs?: number
  heartbeatTimeoutMs?: number
  worktreeIsolation?: boolean
}

export interface CreateTaskInput {
  title: string
  description: string
  assigneeID?: string
  dependsOn?: string[]
  acceptanceCriteria?: string[]
  requireHumanApproval?: boolean
  /** Internal provenance for idempotent Coordinator follow-up recovery. */
  origin?: "coordinator"
  coordinatorSessionID?: string
  coordinatorFollowUpIndex?: number
}

const TEAM_TRANSITIONS: Record<TeamStatus, readonly TeamStatus[]> = {
  idle: ["running", "cancelled"],
  running: ["paused", "completed", "failed", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  failed: ["running", "cancelled"],
  cancelled: [],
}

function assertNonEmpty(value: string, field: string): void {
  if (!value.trim()) throw new Error(`${field} must not be empty`)
}

export class TeamManager {
  private readonly teamLocks = new Map<string, Promise<void>>()

  constructor(private readonly store: StateStore) {}

  /** Serialize task starts with team lifecycle transitions for the same team. */
  private async withTeamLock<T>(teamID: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.teamLocks.get(teamID) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => { release = resolve })
    this.teamLocks.set(teamID, current)
    await previous
    try {
      return await operation()
    } finally {
      release()
      if (this.teamLocks.get(teamID) === current) this.teamLocks.delete(teamID)
    }
  }

  async create(input: CreateTeamInput): Promise<TeamRecord> {
    assertNonEmpty(input.name, "Team name")
    const iterationLimit = input.iterationLimit ?? 5
    if (!Number.isInteger(iterationLimit) || iterationLimit < 1 || iterationLimit > 50) {
      throw new Error("Iteration limit must be an integer between 1 and 50")
    }

    const executionTimeoutMs = input.executionTimeoutMs ?? DEFAULT_EXECUTION_TIMEOUT_MS
    const heartbeatTimeoutMs = input.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS
    for (const [field, value] of [["Execution timeout", executionTimeoutMs], ["Heartbeat timeout", heartbeatTimeoutMs]] as const) {
      if (!Number.isInteger(value) || value < 1_000 || value > MAX_EXECUTION_TIMEOUT_MS) {
        throw new Error(`${field} must be an integer between 1000 and ${MAX_EXECUTION_TIMEOUT_MS} milliseconds`)
      }
    }
    if (heartbeatTimeoutMs > executionTimeoutMs) {
      throw new Error("Heartbeat timeout cannot exceed execution timeout")
    }

    const now = Date.now()
    const team: TeamRecord = {
      id: `team_${crypto.randomUUID()}`,
      name: input.name.trim(),
      status: "idle",
      participants: input.participants ?? [],
      createdAt: now,
      updatedAt: now,
      iteration: 0,
      iterationLimit,
      executionTimeoutMs,
      heartbeatTimeoutMs,
      worktreeIsolation: input.worktreeIsolation ?? false,
    }

    await this.store.saveTeam(team)
    await this.event(team.id, "team.created", { name: team.name })
    return team
  }

  async get(teamID: string): Promise<TeamRecord> {
    const team = await this.store.getTeam(teamID)
    if (!team) throw new Error(`Team not found: ${teamID}`)
    return team
  }

  list(): Promise<TeamRecord[]> {
    return this.store.listTeams()
  }

  async addParticipant(teamID: string, participant: ParticipantDefinition): Promise<TeamRecord> {
    assertNonEmpty(participant.id, "Participant ID")
    assertNonEmpty(participant.name, "Participant name")
    assertNonEmpty(participant.soulPath, "Participant soul path")

    const team = await this.get(teamID)
    if (team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot modify a ${team.status} team`)
    }
    if (team.participants.some((item) => item.id === participant.id)) {
      throw new Error(`Participant already exists: ${participant.id}`)
    }

    const updated = { ...team, participants: [...team.participants, participant], updatedAt: Date.now() }
    await this.store.saveTeam(updated)
    await this.event(teamID, "participant.added", { participantID: participant.id, role: participant.role })
    return updated
  }

  async attachParticipantWorktree(teamID: string, participantID: string, directory: string): Promise<TeamRecord> {
    return this.withTeamLock(teamID, async () => {
      assertNonEmpty(directory, "Worktree directory")
      const team = await this.get(teamID)
      const participant = team.participants.find((item) => item.id === participantID)
      if (!participant) throw new Error(`Participant not found: ${participantID}`)
      if (participant.worktreeDirectory && participant.worktreeDirectory !== directory) {
        throw new Error("Participant already has a different worktree assigned")
      }
      if (team.participants.some((item) => item.id !== participantID && item.worktreeDirectory === directory)) {
        throw new Error("Worktree directory is already assigned to another participant")
      }
      if (participant.worktreeDirectory === directory) return team
      const updated = {
        ...team,
        participants: team.participants.map((item) =>
          item.id === participantID ? { ...item, worktreeDirectory: directory } : item,
        ),
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      await this.event(teamID, "participant.worktree_attached", { participantID, directory })
      return updated
    })
  }

  async clearParticipantWorktree(teamID: string, participantID: string, expectedDirectory: string): Promise<TeamRecord> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      const participant = team.participants.find((item) => item.id === participantID)
      if (!participant) throw new Error(`Participant not found: ${participantID}`)
      if (participant.worktreeDirectory !== expectedDirectory) return team
      const updated = {
        ...team,
        participants: team.participants.map((item) =>
          item.id === participantID ? { ...item, worktreeDirectory: undefined } : item,
        ),
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      await this.event(teamID, "participant.worktree_cleared", { participantID, directory: expectedDirectory })
      return updated
    })
  }

  async attachSession(teamID: string, participantID: string, sessionID: string): Promise<TeamRecord> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      const participant = team.participants.find((item) => item.id === participantID)
      if (!participant) throw new Error(`Participant not found: ${participantID}`)
      if (participant.sessionID && participant.sessionID !== sessionID) {
        throw new Error(`Participant already has a session: ${participant.sessionID}`)
      }
      if (participant.sessionID === sessionID) return team

      const updated = {
        ...team,
        participants: team.participants.map((item) =>
          item.id === participantID ? { ...item, sessionID, pendingSessionID: undefined } : item,
        ),
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      await this.event(teamID, "participant.session_attached", { participantID, sessionID })
      return updated
    })
  }

  /** Persist the OpenCode ID before creating the session. Repeated reservations return the same ID. */
  async reserveParticipantSession(teamID: string, participantID: string, sessionID: string): Promise<string> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      const participant = team.participants.find((item) => item.id === participantID)
      if (!participant) throw new Error(`Participant not found: ${participantID}`)
      if (participant.sessionID) return participant.sessionID
      if (participant.pendingSessionID) return participant.pendingSessionID
      const updated = {
        ...team,
        participants: team.participants.map((item) =>
          item.id === participantID ? { ...item, pendingSessionID: sessionID } : item,
        ),
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      await this.event(teamID, "participant.session_reserved", { participantID, sessionID })
      return sessionID
    })
  }

  /**
   * Clears a participant's session only when it still matches the stale ID
   * observed by the caller. This prevents recovery from erasing a replacement
   * session attached concurrently by another execution.
   */
  async invalidateParticipantSession(
    teamID: string,
    participantID: string,
    expectedSessionID: string,
    reason: string,
  ): Promise<boolean> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      const participant = team.participants.find((item) => item.id === participantID)
      if (!participant) throw new Error(`Participant not found: ${participantID}`)
      if (participant.sessionID !== expectedSessionID) return false

      const updated = {
        ...team,
        participants: team.participants.map((item) =>
          item.id === participantID ? {
            ...item,
            sessionID: undefined,
            pendingSessionID: undefined,
            sessionGeneration: (item.sessionGeneration ?? 0) + 1,
          } : item,
        ),
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      let clearedDispatchIDs = 0
      for (const task of await this.store.listTasks(teamID)) {
        if (task.assigneeID !== participantID || !task.dispatchMessageID) continue
        await this.store.saveTask({ ...task, dispatchMessageID: undefined, updatedAt: Date.now() })
        clearedDispatchIDs++
      }
      await this.event(teamID, "participant.session_invalidated", {
        participantID,
        sessionID: expectedSessionID,
        reason,
        clearedDispatchIDs,
      })
      return true
    })
  }

  async setStatus(teamID: string, status: TeamStatus): Promise<TeamRecord> {
    return this.withTeamLock(teamID, () => this.setStatusUnlocked(teamID, status))
  }

  private async setStatusUnlocked(teamID: string, status: TeamStatus): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.status === status) return team
    if (!TEAM_TRANSITIONS[team.status].includes(status)) {
      throw new Error(`Invalid team status transition: ${team.status} -> ${status}`)
    }

    const updated = { ...team, status, updatedAt: Date.now() }
    await this.store.saveTeam(updated)
    await this.event(teamID, "team.status_changed", { from: team.status, to: status })
    return updated
  }

  /**
   * Pause only at a safe checkpoint. Active executions are not force-interrupted;
   * callers must wait until Developer, Reviewer, and Coordinator work has settled.
   */
  async pauseTeam(teamID: string): Promise<TeamRecord> {
    // Keep the safe-point check and transition in the same critical section as
    // startTask. Otherwise a task can start after the check but before pause.
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      if (team.status !== "running") {
        throw new Error(`Cannot pause a team in ${team.status} state`)
      }
      const tasks = await this.store.listTasks(teamID)
      const activeTask = tasks.find((task) => task.status === "running" || task.status === "review")
      if (activeTask) {
        throw new Error(`Cannot pause while task is ${activeTask.status}: ${activeTask.id}`)
      }
      if (team.coordinatorSessionID) {
        throw new Error("Cannot pause while Coordinator execution is active")
      }
      return this.setStatusUnlocked(teamID, "paused")
    })
  }

  /**
   * Atomically snapshots active work and revokes the team's ability to start
   * more tasks. The same lock is used by startTask.
   */
  async beginCancellation(teamID: string): Promise<{ team: TeamRecord; tasks: TaskRecord[] }> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      if (team.status === "completed" || team.status === "cancelled") {
        throw new Error(`Cannot cancel a ${team.status} team`)
      }
      const tasks = await this.store.listTasks(teamID)
      const cancelledTeam = await this.setStatusUnlocked(teamID, "cancelled")
      return { team: cancelledTeam, tasks }
    })
  }

  async resumeTeam(teamID: string): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.status !== "paused") {
      throw new Error(`Cannot resume a team in ${team.status} state`)
    }
    return this.setStatus(teamID, "running")
  }

  async startTeam(teamID: string): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.status === "running") return team
    if (team.status !== "idle" && team.status !== "failed") {
      throw new Error(`Cannot start a team in ${team.status} state`)
    }
    const tasks = await this.store.listTasks(teamID)
    if (tasks.length === 0) throw new Error("Cannot start a team without tasks")
    return this.setStatus(teamID, "running")
  }

  async createTask(teamID: string, input: CreateTaskInput): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.createTaskUnlocked(teamID, input))
  }

  private async createTaskUnlocked(teamID: string, input: CreateTaskInput): Promise<TaskRecord> {
    assertNonEmpty(input.title, "Task title")
    const team = await this.get(teamID)
    if (team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot add tasks to a ${team.status} team`)
    }
    if (input.assigneeID) {
      const assignee = team.participants.find((item) => item.id === input.assigneeID)
      if (!assignee) throw new Error(`Task assignee not found: ${input.assigneeID}`)
      if (assignee.role !== "developer" && assignee.role !== "custom") {
        throw new Error("Tasks can only be assigned to developer or custom participants")
      }
    }
    const dependencies = input.dependsOn ?? []
    if (new Set(dependencies).size !== dependencies.length) {
      throw new Error("Task dependencies must not contain duplicates")
    }
    for (const dependencyID of dependencies) {
      if (dependencyID === "") throw new Error("Task dependency ID must not be empty")
      await this.getTask(teamID, dependencyID)
    }
    if ((await this.store.listTasks(teamID)).length >= 100) {
      throw new Error("Team task limit of 100 would be exceeded")
    }

    const now = Date.now()
    const task: TaskRecord = {
      id: `task_${crypto.randomUUID()}`,
      teamID,
      title: input.title.trim(),
      description: input.description,
      status: "pending",
      assigneeID: input.assigneeID,
      dependsOn: dependencies,
      acceptanceCriteria: input.acceptanceCriteria ?? [],
      ...(input.requireHumanApproval ? { requireHumanApproval: true } : {}),
      ...(input.origin ? { origin: input.origin } : {}),
      ...(input.coordinatorSessionID ? { coordinatorSessionID: input.coordinatorSessionID } : {}),
      ...(input.coordinatorFollowUpIndex !== undefined
        ? { coordinatorFollowUpIndex: input.coordinatorFollowUpIndex }
        : {}),
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }

    await this.store.saveTask(task)
    await this.event(teamID, "task.created", { taskID: task.id, title: task.title })
    return task
  }

  async assignTask(teamID: string, taskID: string, participantID: string): Promise<TaskRecord> {
    return this.withTeamLock(teamID, async () => {
    assertNonEmpty(participantID, "Participant ID")
    const team = await this.get(teamID)
    if (team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot assign tasks in a ${team.status} team`)
    }
    const participant = team.participants.find((item) => item.id === participantID)
    if (!participant) throw new Error(`Participant not found: ${participantID}`)
    if (participant.role !== "developer" && participant.role !== "custom") {
      throw new Error("Tasks can only be assigned to developer or custom participants")
    }

    const task = await this.getTask(teamID, taskID)
    if (task.status !== "pending" && task.status !== "ready" && task.status !== "failed" && task.status !== "blocked") {
      throw new Error(`Cannot reassign a task in ${task.status} state`)
    }
    const updated: TaskRecord = {
      ...task,
      assigneeID: participantID,
      error: undefined,
      updatedAt: Date.now(),
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.assigned", {
      taskID,
      previousAssigneeID: task.assigneeID ?? null,
      assigneeID: participantID,
    }, taskID)
    return updated
    })
  }

  async getTask(teamID: string, taskID: string): Promise<TaskRecord> {
    const task = await this.store.getTask(teamID, taskID)
    if (!task) throw new Error(`Task not found: ${taskID}`)
    return task
  }

  listTasks(teamID: string): Promise<TaskRecord[]> {
    return this.store.listTasks(teamID)
  }

  listEvents(teamID: string): Promise<AuditEvent[]> {
    return this.store.listEvents(teamID)
  }

  async startTask(teamID: string, taskID: string): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.startTaskUnlocked(teamID, taskID))
  }

  private async startTaskUnlocked(teamID: string, taskID: string): Promise<TaskRecord> {
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "pending" && task.status !== "ready" && task.status !== "failed") {
      throw new Error(`Cannot start a task in ${task.status} state`)
    }
    const team = await this.get(teamID)
    if (task.attempts >= team.iterationLimit) {
      throw new Error(`Task iteration limit reached: ${team.iterationLimit}`)
    }
    if (team.status === "paused" || team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot start tasks while team is ${team.status}`)
    }
    if (task.assigneeID) {
      const assignee = team.participants.find((item) => item.id === task.assigneeID)
      if (!assignee) throw new Error(`Task assignee not found: ${task.assigneeID}`)
      if (assignee.role !== "developer" && assignee.role !== "custom") {
        throw new Error("Tasks can only be assigned to developer or custom participants")
      }
    }
    for (const dependencyID of task.dependsOn) {
      const dependency = await this.getTask(teamID, dependencyID)
      if (dependency.status !== "completed") {
        throw new Error(`Task dependency is not completed: ${dependencyID}`)
      }
    }
    if (task.assigneeID) {
      const active = (await this.store.listTasks(teamID)).find(
        (item) => item.id !== taskID && item.assigneeID === task.assigneeID && item.status === "running",
      )
      if (active) throw new Error(`Participant already has a running task: ${active.id}`)
    }
    if (team.status === "idle" || team.status === "failed") {
      await this.setStatusUnlocked(teamID, "running")
    }
    const now = Date.now()
    const updated: TaskRecord = {
      ...task,
      status: "running",
      error: undefined,
      attempts: task.attempts + 1,
      dispatchMessageID: task.dispatchMessageID ?? `msg_${randomUUID().replaceAll("-", "")}`,
      startedAt: now,
      heartbeatAt: now,
      reviewerStartedAt: undefined,
      reviewerHeartbeatAt: undefined,
      finishedAt: undefined,
      review: undefined,
      humanApproval: undefined,
      reviewerID: undefined,
      reviewerSessionID: undefined,
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.started", { taskID, attempt: updated.attempts })
    return updated
  }

  async findReviewTaskBySession(sessionID: string): Promise<{ teamID: string; task: TaskRecord; reviewerID: string } | undefined> {
    for (const team of await this.store.listTeams()) {
      const task = (await this.store.listTasks(team.id)).find(
        (item) => item.status === "review" && item.reviewerSessionID === sessionID && item.reviewerID,
      )
      if (task?.reviewerID) return { teamID: team.id, task, reviewerID: task.reviewerID }
    }
    return undefined
  }

  /** Reserve the Coordinator session and prompt identity before calling session.create. */
  async reserveCoordinatorSession(
    teamID: string,
    sessionID: string,
    messageID: string,
  ): Promise<{ sessionID: string; messageID: string }> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      if (team.status !== "running") throw new Error(`Cannot reserve coordinator while team is ${team.status}`)
      if (team.coordinatorSessionID) {
        return { sessionID: team.coordinatorSessionID, messageID: team.coordinatorMessageID ?? messageID }
      }
      if (team.pendingCoordinatorSessionID) {
        return { sessionID: team.pendingCoordinatorSessionID, messageID: team.coordinatorMessageID ?? messageID }
      }
      const updated = {
        ...team,
        pendingCoordinatorSessionID: sessionID,
        coordinatorMessageID: messageID,
        updatedAt: Date.now(),
      }
      await this.store.saveTeam(updated)
      await this.event(teamID, "team.coordinator_session_reserved", { sessionID })
      return { sessionID, messageID }
    })
  }

  async attachCoordinatorSession(teamID: string, sessionID: string, messageID = `msg_${randomUUID().replaceAll("-", "")}`): Promise<TeamRecord> {
    return this.withTeamLock(teamID, () => this.attachCoordinatorSessionUnlocked(teamID, sessionID, messageID))
  }

  private async attachCoordinatorSessionUnlocked(teamID: string, sessionID: string, messageID: string): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.status !== "running") throw new Error(`Cannot start coordinator while team is ${team.status}`)
    if (team.coordinatorSessionID && team.coordinatorSessionID !== sessionID) {
      throw new Error("A coordinator session is already assigned to this team")
    }
    const now = Date.now()
    const updated = {
      ...team,
      coordinatorSessionID: sessionID,
      pendingCoordinatorSessionID: undefined,
      coordinatorMessageID: messageID,
      coordinatorStartedAt: team.coordinatorStartedAt ?? now,
      coordinatorHeartbeatAt: team.coordinatorHeartbeatAt ?? now,
      updatedAt: now,
    }
    await this.store.saveTeam(updated)
    await this.event(teamID, "team.coordinator_session_attached", { sessionID })
    return updated
  }

  async releaseCoordinatorSession(teamID: string, sessionID: string, reason: string): Promise<TeamRecord> {
    return this.withTeamLock(teamID, () => this.releaseCoordinatorSessionUnlocked(teamID, sessionID, reason))
  }

  private async releaseCoordinatorSessionUnlocked(
    teamID: string,
    sessionID: string,
    reason: string,
  ): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.coordinatorSessionID !== sessionID) return team
    const updated = {
      ...team,
      coordinatorSessionID: undefined,
      pendingCoordinatorSessionID: undefined,
      coordinatorSessionGeneration: (team.coordinatorSessionGeneration ?? 0) + 1,
      coordinatorMessageID: undefined,
      coordinatorStartedAt: undefined,
      coordinatorHeartbeatAt: undefined,
      updatedAt: Date.now(),
    }
    await this.store.saveTeam(updated)
    await this.event(teamID, "team.coordinator_session_released", { sessionID, reason })
    return updated
  }

  async findCoordinatorTeamBySession(sessionID: string): Promise<TeamRecord | undefined> {
    return (await this.store.listTeams()).find(
      (team) => team.coordinatorSessionID === sessionID && team.status === "running",
    )
  }

  async recordCoordinatorOutcome(
    teamID: string,
    outcome: "completed" | "needs_attention",
    report: string,
    expectedSessionID?: string,
  ): Promise<TeamRecord> {
    return this.withTeamLock(teamID, () =>
      this.recordCoordinatorOutcomeUnlocked(teamID, outcome, report, expectedSessionID))
  }

  private async recordCoordinatorOutcomeUnlocked(
    teamID: string,
    outcome: "completed" | "needs_attention",
    report: string,
    expectedSessionID?: string,
  ): Promise<TeamRecord> {
    assertNonEmpty(report, "Coordinator report")
    const team = await this.get(teamID)
    if (team.status !== "running") throw new Error(`Cannot record coordinator outcome for a ${team.status} team`)
    if (expectedSessionID && team.coordinatorSessionID !== expectedSessionID) {
      throw new Error("Coordinator session is no longer assigned to this team")
    }
    // Startup transcript replay may reach this point more than once if the host
    // stopped after persisting the outcome but before accepting follow-up tasks.
    if (team.coordinatorOutcome === outcome && team.finalReport === report.trim()) {
      // A crash may occur after persisting a completed outcome but before the
      // terminal team transition. Replay must finish that transition.
      if (outcome === "completed" && team.status === "running") return this.setStatusUnlocked(teamID, "completed")
      return team
    }
    const updated = { ...team, coordinatorOutcome: outcome, finalReport: report.trim(), updatedAt: Date.now() }
    await this.store.saveTeam(updated)
    await this.event(
      teamID,
      outcome === "completed" ? "team.coordinator_completed" : "team.coordinator_needs_attention",
      { outcome, reportLength: report.trim().length },
    )
    if (outcome === "completed") return this.setStatusUnlocked(teamID, "completed")
    return updated
  }

  async acceptCoordinatorFollowUps(
    teamID: string,
    sessionID: string,
    followUps: Array<{ title: string; description: string; acceptanceCriteria: string[] }>,
    report: string,
  ): Promise<TaskRecord[]> {
    return this.withTeamLock(teamID, () =>
      this.acceptCoordinatorFollowUpsUnlocked(teamID, sessionID, followUps, report))
  }

  private async acceptCoordinatorFollowUpsUnlocked(
    teamID: string,
    sessionID: string,
    followUps: Array<{ title: string; description: string; acceptanceCriteria: string[] }>,
    report: string,
  ): Promise<TaskRecord[]> {
    if (followUps.length === 0) return []
    if (followUps.length > 10) throw new Error("Coordinator may propose at most 10 follow-up tasks")
    const team = await this.get(teamID)
    const existing = await this.store.listTasks(teamID)
    const priorFollowUps = existing
      .filter((task) => task.origin === "coordinator" && task.coordinatorSessionID === sessionID)
      .sort((left, right) =>
        (left.coordinatorFollowUpIndex ?? Number.MAX_SAFE_INTEGER) -
        (right.coordinatorFollowUpIndex ?? Number.MAX_SAFE_INTEGER),
      )
    const fullyPersisted = priorFollowUps.length === followUps.length && priorFollowUps.every((persisted, index) => {
      const proposed = followUps[index]
      return !!proposed &&
        persisted.coordinatorFollowUpIndex === index &&
        persisted.title === proposed.title.trim() &&
        persisted.description === proposed.description &&
        JSON.stringify(persisted.acceptanceCriteria) === JSON.stringify(proposed.acceptanceCriteria)
    })
    const ownsSession = team.status === "running" && team.coordinatorSessionID === sessionID
    // A concurrent replay may arrive after the first caller persisted the whole
    // batch and released the Coordinator session. Returning that exact batch is
    // safe and keeps acceptance idempotent without authorizing new writes.
    if (!ownsSession) {
      if (fullyPersisted) return priorFollowUps
      throw new Error("Coordinator session is no longer authorized to add follow-up tasks")
    }
    const previousTasks = existing.filter((task) => !priorFollowUps.includes(task))
    if (previousTasks.some((task) => task.status !== "completed")) {
      throw new Error("Coordinator follow-up tasks require all existing tasks to be completed")
    }
    if (priorFollowUps.length > followUps.length) {
      throw new Error("Persisted Coordinator follow-up batch is longer than the recovered decision")
    }
    for (let index = 0; index < priorFollowUps.length; index++) {
      const persisted = priorFollowUps[index]
      const proposed = followUps[index]
      if (
        persisted.coordinatorFollowUpIndex !== index ||
        persisted.title !== proposed.title.trim() ||
        persisted.description !== proposed.description ||
        JSON.stringify(persisted.acceptanceCriteria) !== JSON.stringify(proposed.acceptanceCriteria)
      ) {
        throw new Error("Recovered Coordinator decision does not match the persisted follow-up batch")
      }
    }
    const developer = team.participants.find((participant) => participant.role === "developer")
    if (!developer) throw new Error("Cannot execute Coordinator follow-ups without a developer participant")
    if (existing.length - priorFollowUps.length + followUps.length > 100) {
      throw new Error("Team task limit of 100 would be exceeded")
    }

    // Existing entries are a durable prefix. Resume at the first task not yet
    // written instead of duplicating or abandoning the rest of the decision.
    const created: TaskRecord[] = [...priorFollowUps]
    for (const followUp of followUps.slice(priorFollowUps.length)) {
      assertNonEmpty(followUp.title, "Follow-up task title")
      assertNonEmpty(followUp.description, "Follow-up task description")
      const task = await this.createTaskUnlocked(teamID, {
        title: followUp.title,
        description: followUp.description,
        assigneeID: developer.id,
        acceptanceCriteria: followUp.acceptanceCriteria,
        origin: "coordinator",
        coordinatorSessionID: sessionID,
        coordinatorFollowUpIndex: created.length,
      })
      created.push(task)
    }

    const updated = {
      ...team,
      coordinatorSessionID: undefined,
      pendingCoordinatorSessionID: undefined,
      coordinatorSessionGeneration: (team.coordinatorSessionGeneration ?? 0) + 1,
      coordinatorMessageID: undefined,
      coordinatorStartedAt: undefined,
      coordinatorHeartbeatAt: undefined,
      coordinatorOutcome: "needs_attention" as const,
      finalReport: report.trim(),
      updatedAt: Date.now(),
    }
    await this.store.saveTeam(updated)
    await this.event(teamID, "team.coordinator_followups_accepted", {
      coordinatorSessionID: sessionID,
      taskIDs: created.map((task) => task.id),
    })
    return created
  }

  async nextCoordinatorTask(teamID: string): Promise<TaskRecord | undefined> {
    const team = await this.get(teamID)
    if (team.status !== "running") return undefined
    const tasks = await this.store.listTasks(teamID)
    return tasks
      .filter((task) =>
        task.origin === "coordinator" &&
        (task.status === "pending" || task.status === "ready" || task.status === "failed") &&
        task.attempts < team.iterationLimit &&
        !!task.assigneeID &&
        task.dependsOn.every((dependencyID) =>
          tasks.some((dependency) => dependency.id === dependencyID && dependency.status === "completed"),
        ) &&
        !tasks.some((active) =>
          active.assigneeID === task.assigneeID && active.status === "running",
        ),
      )
      .sort((left, right) => left.createdAt - right.createdAt)[0]
  }

  /** Reserve the Reviewer session and prompt identity before calling session.create. */
  async reserveReviewSession(
    teamID: string,
    taskID: string,
    reviewerID: string,
    sessionID: string,
    messageID: string,
  ): Promise<{ sessionID: string; messageID: string }> {
    return this.withTeamLock(teamID, async () => {
      const task = await this.getTask(teamID, taskID)
      if (task.status !== "review") throw new Error(`Cannot reserve a reviewer session for a task in ${task.status} state`)
      const team = await this.get(teamID)
      if (team.status !== "running") throw new Error(`Cannot reserve a reviewer session while team is ${team.status}`)
      if (!team.participants.some((item) => item.id === reviewerID && item.role === "reviewer")) {
        throw new Error("Only a reviewer participant can own a review session")
      }
      if (task.reviewerSessionID) {
        return { sessionID: task.reviewerSessionID, messageID: task.reviewerMessageID ?? messageID }
      }
      if (task.pendingReviewerSessionID) {
        return { sessionID: task.pendingReviewerSessionID, messageID: task.reviewerMessageID ?? messageID }
      }
      await this.store.saveTask({
        ...task,
        reviewerID,
        pendingReviewerSessionID: sessionID,
        reviewerMessageID: messageID,
        updatedAt: Date.now(),
      })
      await this.event(teamID, "task.reviewer_session_reserved", { taskID, reviewerID, sessionID }, taskID)
      return { sessionID, messageID }
    })
  }

  async attachReviewSession(
    teamID: string,
    taskID: string,
    reviewerID: string,
    sessionID: string,
    messageID = `msg_${randomUUID().replaceAll("-", "")}`,
  ): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () =>
      this.attachReviewSessionUnlocked(teamID, taskID, reviewerID, sessionID, messageID))
  }

  private async attachReviewSessionUnlocked(
    teamID: string,
    taskID: string,
    reviewerID: string,
    sessionID: string,
    messageID: string,
  ): Promise<TaskRecord> {
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "review") throw new Error(`Cannot attach a reviewer session to a task in ${task.status} state`)
    const team = await this.get(teamID)
    if (team.status !== "running") throw new Error(`Cannot attach a reviewer session while team is ${team.status}`)
    if (task.reviewerSessionID && task.reviewerSessionID !== sessionID) {
      throw new Error("A different reviewer session is already assigned to this task")
    }
    const reviewer = team.participants.find((item) => item.id === reviewerID && item.role === "reviewer")
    if (!reviewer) throw new Error("Only a reviewer participant can own a review session")
    const now = Date.now()
    const updated = {
      ...task,
      reviewerID,
      reviewerSessionID: sessionID,
      pendingReviewerSessionID: undefined,
      reviewerMessageID: messageID,
      reviewerStartedAt: task.reviewerStartedAt ?? now,
      reviewerHeartbeatAt: task.reviewerHeartbeatAt ?? now,
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.reviewer_session_attached", { taskID, reviewerID, sessionID }, taskID)
    return updated
  }

  async releaseReviewSession(teamID: string, taskID: string, sessionID: string, reason: string): Promise<TaskRecord> {
    return this.withTeamLock(teamID, async () => {
      const task = await this.getTask(teamID, taskID)
      if (task.reviewerSessionID !== sessionID) return task
      const updated = {
        ...task,
        reviewerSessionID: undefined,
        pendingReviewerSessionID: undefined,
        reviewerSessionGeneration: (task.reviewerSessionGeneration ?? 0) + 1,
        reviewerMessageID: undefined,
        reviewerStartedAt: undefined,
        reviewerHeartbeatAt: undefined,
        updatedAt: Date.now(),
      }
      await this.store.saveTask(updated)
      await this.event(teamID, "task.reviewer_session_released", { taskID, sessionID, reason }, taskID)
      return updated
    })
  }

  /** Persist meaningful activity without producing an audit entry for every text block. */
  async recordTaskHeartbeat(
    teamID: string,
    taskID: string,
    stage: "developer" | "reviewer",
    sessionID: string,
  ): Promise<boolean> {
    return this.withTeamLock(teamID, async () => {
      const task = await this.getTask(teamID, taskID)
      const now = Date.now()
      if (stage === "developer") {
        const team = await this.get(teamID)
        const participant = team.participants.find((item) => item.id === task.assigneeID)
        if (team.status !== "running" || task.status !== "running" || participant?.sessionID !== sessionID) return false
        await this.store.saveTask({ ...task, heartbeatAt: now, updatedAt: now })
        return true
      }
      if (task.status !== "review" || task.reviewerSessionID !== sessionID) return false
      await this.store.saveTask({ ...task, reviewerHeartbeatAt: now, updatedAt: now })
      return true
    })
  }

  async recordCoordinatorHeartbeat(teamID: string, sessionID: string): Promise<boolean> {
    return this.withTeamLock(teamID, async () => {
      const team = await this.get(teamID)
      if (team.status !== "running" || team.coordinatorSessionID !== sessionID) return false
      const now = Date.now()
      await this.store.saveTeam({ ...team, coordinatorHeartbeatAt: now, updatedAt: now })
      return true
    })
  }

  async recordEvent(teamID: string, type: string, payload: Record<string, unknown>, taskID?: string): Promise<void> {
    await this.event(teamID, type, payload, taskID)
  }

  async blockTask(teamID: string, taskID: string, reason: string): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.blockTaskUnlocked(teamID, taskID, reason))
  }

  private async blockTaskUnlocked(teamID: string, taskID: string, reason: string): Promise<TaskRecord> {
    assertNonEmpty(reason, "Task block reason")
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "pending" && task.status !== "review" && task.status !== "ready" && task.status !== "failed") {
      throw new Error(`Cannot block a task in ${task.status} state`)
    }
    const now = Date.now()
    const updated: TaskRecord = {
      ...task,
      status: "blocked",
      error: reason.trim(),
      finishedAt: now,
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.blocked", { taskID, reason: reason.trim() }, taskID)
    return updated
  }

  /**
   * Diagnoses scheduling deadlocks and converts tasks that cannot progress into
   * an explicit blocked state. Repeats analysis so blocked dependencies are
   * propagated to their dependants in the same pass.
   */
  async diagnoseTeam(teamID: string): Promise<TeamDiagnosticReport> {
    return this.withTeamLock(teamID, () => this.diagnoseTeamUnlocked(teamID))
  }

  private async diagnoseTeamUnlocked(teamID: string): Promise<TeamDiagnosticReport> {
    let team = await this.get(teamID)
    let tasks = await this.listTasks(teamID)
    const diagnostics: TeamDiagnosticReport["diagnostics"] = []
    const blocked = new Set<string>()

    for (let pass = 0; pass <= tasks.length; pass++) {
      const report = buildTeamDiagnostics(team, tasks)
      diagnostics.push(...report.diagnostics)
      const candidates = report.blockedTaskIDs.filter((id) => {
        const task = tasks.find((item) => item.id === id)
        return task && ["pending", "ready", "failed", "review"].includes(task.status)
      })
      if (candidates.length === 0) break

      for (const taskID of candidates) {
        const reason = report.diagnostics.find((item) => item.taskID === taskID)?.message ??
          "Task cannot progress automatically."
        await this.blockTaskUnlocked(teamID, taskID, reason)
        blocked.add(taskID)
      }
      tasks = await this.listTasks(teamID)
    }

    team = await this.get(teamID)
    const finalReport = buildTeamDiagnostics(team, tasks)
    const uniqueDiagnostics = [...new Map(
      [...diagnostics, ...finalReport.diagnostics].map((item) => [`${item.taskID}:${item.code}`, item]),
    ).values()]
    const hasActiveWork = tasks.some((task) => task.status === "running" || task.status === "review" || task.status === "awaiting_approval")
    const hasRetryableWork = tasks.some((task) =>
      ["pending", "ready", "failed"].includes(task.status) &&
      task.attempts < team.iterationLimit &&
      !!task.assigneeID &&
      team.participants.some((participant) =>
        participant.id === task.assigneeID &&
        (participant.role === "developer" || participant.role === "custom"),
      ) &&
      task.dependsOn.every((id) => tasks.some((dependency) => dependency.id === id && dependency.status === "completed")),
    )
    if (team.status === "running" && !hasActiveWork && !hasRetryableWork &&
      tasks.some((task) => task.status === "blocked" || task.status === "failed")) {
      await this.setStatusUnlocked(teamID, "failed")
      team = await this.get(teamID)
      await this.event(teamID, "team.deadlocked", {
        blockedTaskIDs: tasks.filter((task) => task.status === "blocked").map((task) => task.id),
        reason: "No task can be started and no active execution can make progress.",
      })
    }

    const blockedTaskIDs = tasks.filter((task) => task.status === "blocked").map((task) => task.id)
    const retryableTaskIDs = tasks.filter((task) =>
      ["pending", "ready", "failed"].includes(task.status) && task.attempts < team.iterationLimit,
    ).map((task) => task.id)
    const healthyTaskIDs = tasks.filter((task) =>
      ["running", "review", "awaiting_approval", "completed"].includes(task.status),
    ).map((task) => task.id)
    const report: TeamDiagnosticReport = {
      teamID,
      checkedAt: Date.now(),
      diagnostics: uniqueDiagnostics,
      blockedTaskIDs,
      retryableTaskIDs,
      healthyTaskIDs,
      canProgress: hasActiveWork || hasRetryableWork,
    }
    await this.event(teamID, "team.diagnostics_completed", {
      blockedTaskIDs: report.blockedTaskIDs,
      retryableTaskIDs: report.retryableTaskIDs,
      canProgress: report.canProgress,
      newlyBlockedTaskIDs: [...blocked],
    })
    return report
  }

  /**
   * Reconciles work left in an executing state when the plugin host starts again.
   * OpenCode does not replay execution-start events for sessions that were already
   * active before this monitor subscribed, so these assignments must be made retryable.
   */
  /**
   * Reconciles interrupted Developer work at plugin startup. Reviewer and
   * Coordinator session assignments are preserved for runtime liveness checks.
   */
  /**
   * Reconciles executing tasks against the host's session liveness check.
   * Without a checker, running tasks are conservatively made retryable.
   */
  async recoverAfterRestart(
    isSessionActive?: (sessionID: string) => Promise<boolean>,
  ): Promise<{ teams: number; interruptedTasks: number; preservedTasks: number; releasedCoordinatorSessions: number }> {
    const teams = await this.store.listTeams()
    let interruptedTasks = 0
    let preservedTasks = 0
    for (const team of teams) {
      if (team.status !== "running" && team.status !== "paused") continue
      const tasks = await this.store.listTasks(team.id)
      let teamInterruptedTasks = 0
      let teamPreservedTasks = 0
      for (const task of tasks) {
        if (task.status !== "running") continue
        const participant = team.participants.find((item) => item.id === task.assigneeID)
        const active = team.status === "running" && !!participant?.sessionID && !!isSessionActive
          ? await isSessionActive(participant.sessionID)
          : false
        if (active) {
          preservedTasks++
          teamPreservedTasks++
          continue
        }
        await this.failTask(
          team.id,
          task.id,
          "OpenCode restarted while this task was running; retry it to resume work.",
          { preserveDispatchMessageID: true },
        )
        interruptedTasks++
        teamInterruptedTasks++
      }
      await this.event(team.id, "team.restart_reconciled", {
        interruptedTasks: teamInterruptedTasks,
        preservedTasks: teamPreservedTasks,
        coordinatorSessionPreserved: !!team.coordinatorSessionID,
        reviewTasksRequireAttention: tasks.filter((task) => task.status === "review").length,
      })
    }
    return { teams: teams.length, interruptedTasks, preservedTasks, releasedCoordinatorSessions: 0 }
  }

  async findRunningTaskBySession(sessionID: string): Promise<{ teamID: string; task: TaskRecord } | undefined> {
    for (const team of await this.store.listTeams()) {
      const participant = team.participants.find((item) => item.sessionID === sessionID)
      if (!participant) continue
      const task = (await this.store.listTasks(team.id)).find(
        (item) => item.assigneeID === participant.id && item.status === "running",
      )
      if (task) return { teamID: team.id, task }
    }
    return undefined
  }

  async failTask(
    teamID: string,
    taskID: string,
    error: string,
    options: { preserveDispatchMessageID?: boolean } = {},
  ): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.failTaskUnlocked(teamID, taskID, error, options))
  }

  private async failTaskUnlocked(
    teamID: string,
    taskID: string,
    error: string,
    options: { preserveDispatchMessageID?: boolean },
  ): Promise<TaskRecord> {
    assertNonEmpty(error, "Task error")
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "running") return task
    const now = Date.now()
    const updated: TaskRecord = {
      ...task,
      status: "failed",
      dispatchMessageID: options.preserveDispatchMessageID ? task.dispatchMessageID : undefined,
      error: error.trim(),
      finishedAt: now,
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.execution_failed", { taskID, error: error.trim() }, taskID)
    return updated
  }

  async submitTaskResult(teamID: string, taskID: string, result: string): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.submitTaskResultUnlocked(teamID, taskID, result))
  }

  private async submitTaskResultUnlocked(teamID: string, taskID: string, result: string): Promise<TaskRecord> {
    assertNonEmpty(result, "Task result")
    const team = await this.get(teamID)
    if (team.status !== "running") throw new Error(`Cannot submit task results while team is ${team.status}`)
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "running") throw new Error(`Cannot submit a result for a task in ${task.status} state`)
    const currentTeam = await this.get(teamID)
    if (currentTeam.status !== "running") throw new Error(`Cannot submit task results while team is ${currentTeam.status}`)
    const now = Date.now()
    const updated: TaskRecord = {
      ...task,
      status: "review",
      dispatchMessageID: undefined,
      result: result.trim(),
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, "task.result_submitted", { taskID, resultLength: result.trim().length })
    return updated
  }

  async reviewTask(
    teamID: string,
    taskID: string,
    input: { reviewerID: string; approved: boolean; feedback?: string; expectedSessionID?: string },
  ): Promise<TaskRecord> {
    return this.withTeamLock(teamID, () => this.reviewTaskUnlocked(teamID, taskID, input))
  }

  private async reviewTaskUnlocked(
    teamID: string,
    taskID: string,
    input: { reviewerID: string; approved: boolean; feedback?: string; expectedSessionID?: string },
  ): Promise<TaskRecord> {
    const team = await this.get(teamID)
    if (team.status !== "running") throw new Error(`Cannot review tasks while team is ${team.status}`)
    const task = await this.getTask(teamID, taskID)
    if (task.status !== "review") throw new Error(`Cannot review a task in ${task.status} state`)
    if (input.expectedSessionID && task.reviewerSessionID !== input.expectedSessionID) {
      throw new Error("Reviewer session is no longer assigned to this task")
    }
    const currentTeam = await this.get(teamID)
    if (currentTeam.status !== "running") throw new Error(`Cannot review tasks while team is ${currentTeam.status}`)
    const reviewer = team.participants.find((item) => item.id === input.reviewerID)
    if (!reviewer || reviewer.role !== "reviewer") throw new Error("Only a reviewer participant can review tasks")
    const now = Date.now()
    const feedback = input.feedback?.trim() ?? ""
    const updated: TaskRecord = {
      ...task,
      status: input.approved ? (task.requireHumanApproval ? "awaiting_approval" : "completed") : "ready",
      review: { approved: input.approved, feedback, reviewedAt: now },
      reviewerSessionID: undefined,
      reviewerMessageID: undefined,
      reviewerStartedAt: undefined,
      reviewerHeartbeatAt: undefined,
      finishedAt: input.approved && !task.requireHumanApproval ? now : undefined,
      updatedAt: now,
    }
    await this.store.saveTask(updated)
    await this.event(teamID, input.approved ? "task.review_approved" : "task.review_rejected", {
      taskID,
      feedback,
    })
    return updated
  }

  async approveTask(teamID: string, taskID: string, actor: string, comment = ""): Promise<TaskRecord> {
    return this.resolveHumanApproval(teamID, taskID, true, actor, comment)
  }

  async rejectTask(teamID: string, taskID: string, actor: string, comment: string): Promise<TaskRecord> {
    return this.resolveHumanApproval(teamID, taskID, false, actor, comment)
  }

  private async resolveHumanApproval(
    teamID: string,
    taskID: string,
    approved: boolean,
    actor: string,
    comment: string,
  ): Promise<TaskRecord> {
    return this.withTeamLock(teamID, async () => {
      assertNonEmpty(actor, "Approval actor")
      if (!approved) assertNonEmpty(comment, "Rejection comment")
      const team = await this.get(teamID)
      if (team.status !== "running" && team.status !== "paused") {
        throw new Error(`Cannot resolve human approval while team is ${team.status}`)
      }
      const task = await this.getTask(teamID, taskID)
      if (task.status !== "awaiting_approval" || !task.requireHumanApproval) {
        throw new Error(`Task is not awaiting human approval: ${taskID}`)
      }
      const now = Date.now()
      const decision = {
        approved,
        actor: actor.trim(),
        comment: comment.trim(),
        decidedAt: now,
      }
      const updated: TaskRecord = {
        ...task,
        status: approved ? "completed" : "ready",
        humanApproval: decision,
        error: approved ? undefined : comment.trim(),
        finishedAt: approved ? now : undefined,
        updatedAt: now,
      }
      await this.store.saveTask(updated)
      await this.event(teamID, approved ? "task.human_approved" : "task.human_rejected", {
        taskID,
        actor: decision.actor,
        comment: decision.comment,
      }, taskID)
      return updated
    })
  }

  private async event(teamID: string, type: string, payload: Record<string, unknown>, taskID?: string): Promise<void> {
    const event: AuditEvent = {
      id: `event_${crypto.randomUUID()}`,
      teamID,
      ...(taskID ? { taskID } : {}),
      type,
      timestamp: Date.now(),
      payload,
    }
    await this.store.appendEvent(event)
  }
}
