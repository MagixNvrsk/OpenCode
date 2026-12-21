import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { StateStore } from "../storage/state.js"
import { TeamManager } from "./manager.js"
import { ParticipantRuntime } from "./participant-runtime.js"

function createManager() {
  const values = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => {
      values.set(key, value)
    },
    remove: async (key: string) => {
      values.delete(key)
    },
    scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
      entries: [...values.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .slice(0, limit ?? 500)
        .map(([key, value]) => ({ key, value })),
    }),
  } as unknown as Plugin.Context["storage"]

  return new TeamManager(new StateStore(storage))
}

describe("TeamManager", () => {
  it("persists a new team and its audit event", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Test team" })

    expect(team.name).toBe("Test team")
    expect(team.status).toBe("idle")
    expect((await manager.list()).map((item) => item.id)).toContain(team.id)
  })

  it("reuses a prompt message ID after ambiguous recovery and rotates it after a definitive failure", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Prompt idempotency" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Stable prompt", description: "Retry delivery safely.", assigneeID: "developer",
    })

    const first = await manager.startTask(team.id, task.id)
    expect(first.dispatchMessageID).toMatch(/^msg_/)

    await manager.failTask(team.id, task.id, "Host restarted during prompt delivery", {
      preserveDispatchMessageID: true,
    })
    const recovered = await manager.startTask(team.id, task.id)
    expect(recovered.dispatchMessageID).toBe(first.dispatchMessageID)

    await manager.failTask(team.id, task.id, "Execution definitively failed")
    const retried = await manager.startTask(team.id, task.id)
    expect(retried.dispatchMessageID).toMatch(/^msg_/)
    expect(retried.dispatchMessageID).not.toBe(first.dispatchMessageID)
  })

  it("clears a preserved prompt ID when its participant session is invalidated", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Deleted session prompt key" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "deleted_session")
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Recover deleted session", description: "Use a new session.", assigneeID: "developer",
    })
    const started = await manager.startTask(team.id, task.id)
    await manager.failTask(team.id, task.id, "Ambiguous delivery", { preserveDispatchMessageID: true })

    expect(await manager.invalidateParticipantSession(
      team.id, "developer", "deleted_session", "session not found",
    )).toBe(true)
    expect((await manager.getTask(team.id, task.id)).dispatchMessageID).toBeUndefined()
    expect((await manager.get(team.id)).participants.find((item) => item.id === "developer")?.sessionID)
      .toBeUndefined()
    expect(started.dispatchMessageID).toMatch(/^msg_/)
  })

  it("enforces valid team status transitions", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Lifecycle" })

    await expect(manager.setStatus(team.id, "completed")).rejects.toThrow(
      "Invalid team status transition: idle -> completed",
    )
    expect((await manager.setStatus(team.id, "running")).status).toBe("running")
    expect((await manager.setStatus(team.id, "paused")).status).toBe("paused")
    expect((await manager.setStatus(team.id, "running")).status).toBe("running")
  })

  it("pauses a running team at a safe checkpoint and resumes it", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Pause and resume" })
    await manager.setStatus(team.id, "running")

    const paused = await manager.pauseTeam(team.id)
    expect(paused.status).toBe("paused")
    expect((await manager.listEvents(team.id)).some((event) =>
      event.type === "team.status_changed" && event.payload.to === "paused",
    )).toBe(true)

    const resumed = await manager.resumeTeam(team.id)
    expect(resumed.status).toBe("running")
    expect((await manager.listEvents(team.id)).some((event) =>
      event.type === "team.status_changed" && event.payload.to === "running",
    )).toBe(true)
  })

  it("rejects pausing while a Developer task is running", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Pause during development" })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, { title: "Active", description: "" })
    await manager.startTask(team.id, task.id)

    await expect(manager.pauseTeam(team.id)).rejects.toThrow(
      `Cannot pause while task is running: ${task.id}`,
    )
    expect((await manager.get(team.id)).status).toBe("running")
  })

  it("rejects pausing while a task is awaiting Reviewer approval", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Pause during review" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Review pending", description: "", assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Implementation complete")

    await expect(manager.pauseTeam(team.id)).rejects.toThrow(
      `Cannot pause while task is review: ${task.id}`,
    )
    expect((await manager.get(team.id)).status).toBe("running")
  })

  it("rejects pausing while the Coordinator session is active", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Pause during coordination" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_session")

    await expect(manager.pauseTeam(team.id)).rejects.toThrow(
      "Cannot pause while Coordinator execution is active",
    )
    expect((await manager.get(team.id)).status).toBe("running")
  })

  it("rejects pause and resume from invalid team states", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Invalid pause transitions" })

    await expect(manager.pauseTeam(team.id)).rejects.toThrow("Cannot pause a team in idle state")
    await expect(manager.resumeTeam(team.id)).rejects.toThrow("Cannot resume a team in idle state")
    await manager.setStatus(team.id, "running")
    await manager.pauseTeam(team.id)
    await expect(manager.pauseTeam(team.id)).rejects.toThrow("Cannot pause a team in paused state")
  })

  it("validates timeout configuration and persists stage heartbeats", async () => {
    const manager = createManager()
    await expect(manager.create({ name: "Too short", executionTimeoutMs: 500 }))
      .rejects.toThrow("Execution timeout must be an integer")
    await expect(manager.create({
      name: "Heartbeat longer than timeout",
      executionTimeoutMs: 5_000,
      heartbeatTimeoutMs: 6_000,
    })).rejects.toThrow("Heartbeat timeout cannot exceed execution timeout")

    const team = await manager.create({
      name: "Heartbeat lifecycle",
      executionTimeoutMs: 60_000,
      heartbeatTimeoutMs: 10_000,
    })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "developer_session")
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Heartbeat stages", description: "Track activity for each stage.", assigneeID: "developer",
    })
    const started = await manager.startTask(team.id, task.id)
    expect(started.heartbeatAt).toBe(started.startedAt)
    expect(await manager.recordTaskHeartbeat(team.id, task.id, "developer", "stale_session")).toBe(false)
    expect(await manager.recordTaskHeartbeat(team.id, task.id, "developer", "developer_session")).toBe(true)

    await manager.submitTaskResult(team.id, task.id, "Implementation complete.")
    await manager.attachReviewSession(team.id, task.id, "reviewer", "review_session")
    expect(await manager.recordTaskHeartbeat(team.id, task.id, "reviewer", "stale_review")).toBe(false)
    expect(await manager.recordTaskHeartbeat(team.id, task.id, "reviewer", "review_session")).toBe(true)
    const reviewed = await manager.getTask(team.id, task.id)
    expect(reviewed.reviewerStartedAt).toBeDefined()
    expect(reviewed.reviewerHeartbeatAt).toBeGreaterThanOrEqual(reviewed.reviewerStartedAt!)
  })

  it("clears Coordinator heartbeat state when its owning session is released", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator heartbeat" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_session")
    expect(await manager.recordCoordinatorHeartbeat(team.id, "stale_session")).toBe(false)
    expect(await manager.recordCoordinatorHeartbeat(team.id, "coordinator_session")).toBe(true)
    expect((await manager.get(team.id)).coordinatorHeartbeatAt).toBeDefined()
    await manager.releaseCoordinatorSession(team.id, "coordinator_session", "test")
    expect((await manager.get(team.id)).coordinatorHeartbeatAt).toBeUndefined()
  })

  it("stores participant session assignments and tasks", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Assignments" })
    await manager.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "session_123")

    const task = await manager.createTask(team.id, {
      title: "Implement feature",
      description: "Create a small feature.",
      assigneeID: "developer",
      acceptanceCriteria: ["Tests pass"],
    })

    expect((await manager.get(team.id)).participants[0]?.sessionID).toBe("session_123")
    expect((await manager.listTasks(team.id))[0]?.id).toBe(task.id)
  })
  it("reconciles running tasks while preserving coordinator assignments for liveness checks", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Restart recovery" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Interrupted work",
      description: "This task was active when OpenCode restarted.",
      assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)
    await manager.attachCoordinatorSession(team.id, "coordinator_session")

    const result = await manager.recoverAfterRestart()
    expect(result.interruptedTasks).toBe(1)
    expect(result.releasedCoordinatorSessions).toBe(0)
    expect((await manager.getTask(team.id, task.id)).status).toBe("failed")
    expect((await manager.get(team.id)).coordinatorSessionID).toBe("coordinator_session")
    expect((await manager.listEvents(team.id)).some((event) => event.type === "team.restart_reconciled")).toBe(true)
  })

  it("preserves a running task when its OpenCode session is still active", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Live session recovery" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "live_developer_session")
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Continue active work",
      description: "The session is still executing after restart.",
      assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)

    const result = await manager.recoverAfterRestart(async (sessionID) => sessionID === "live_developer_session")
    expect(result.interruptedTasks).toBe(0)
    expect(result.preservedTasks).toBe(1)
    expect((await manager.getTask(team.id, task.id)).status).toBe("running")
    expect((await manager.listEvents(team.id)).some((event) =>
      event.type === "team.restart_reconciled" && event.payload.preservedTasks === 1,
    )).toBe(true)
  })

  it("marks a running task retryable when its persisted session is no longer active", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Terminal session recovery" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "finished_developer_session")
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Recover finished work",
      description: "The persisted session has already reached a terminal state.",
      assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)

    const result = await manager.recoverAfterRestart(async () => false)
    expect(result.interruptedTasks).toBe(1)
    expect(result.preservedTasks).toBe(0)
    expect((await manager.getTask(team.id, task.id)).status).toBe("failed")
    expect((await manager.getTask(team.id, task.id)).error).toContain("retry it to resume work")
    expect((await manager.listEvents(team.id)).some((event) =>
      event.type === "team.restart_reconciled" && event.payload.interruptedTasks === 1,
    )).toBe(true)
  })

  it("runs a task through result submission and reviewer approval", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Review flow" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Implement feature",
      description: "Build and test the feature.",
    })

    expect((await manager.startTask(team.id, task.id)).status).toBe("running")
    await expect(manager.submitTaskResult(team.id, task.id, "  ")).rejects.toThrow(
      "Task result must not be empty",
    )

    const submitted = await manager.submitTaskResult(team.id, task.id, "Implemented; tests passed.")
    expect(submitted.status).toBe("review")
    expect(submitted.result).toBe("Implemented; tests passed.")

    await expect(manager.reviewTask(team.id, task.id, {
      reviewerID: "developer",
      approved: true,
    })).rejects.toThrow("Only a reviewer participant can review tasks")

    const rejected = await manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: false,
      feedback: "Add an edge-case test.",
    })
    expect(rejected.status).toBe("ready")
    expect(rejected.review?.approved).toBe(false)

    const restarted = await manager.startTask(team.id, task.id)
    expect(restarted.attempts).toBe(2)
    const secondResult = await manager.submitTaskResult(team.id, task.id, "Edge-case test added.")
    expect((await manager.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })).status).toBe("completed")
    expect(secondResult.result).toBe("Edge-case test added.")
  })

  it("holds reviewer-approved tasks for explicit human approval and records approve/reject decisions", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Human approval gate" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Require human sign-off",
      description: "Do not complete until a person approves.",
      assigneeID: "developer",
      requireHumanApproval: true,
    })

    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Implementation ready.")
    const reviewed = await manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: true,
    })
    expect(reviewed.status).toBe("awaiting_approval")
    expect(reviewed.finishedAt).toBeUndefined()
    await expect(manager.approveTask(team.id, task.id, "owner")).rejects.toThrow(
      "Task is not awaiting human approval",
    )

    const rejected = await manager.rejectTask(team.id, task.id, "owner", "Please add a migration note.")
    expect(rejected.status).toBe("ready")
    expect(rejected.humanApproval).toMatchObject({
      approved: false,
      actor: "owner",
      comment: "Please add a migration note.",
    })

    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Migration note added.")
    await manager.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })
    const approved = await manager.approveTask(team.id, task.id, "owner", "Verified manually.")
    expect(approved.status).toBe("completed")
    expect(approved.finishedAt).toBeDefined()
    expect(approved.humanApproval).toMatchObject({
      approved: true,
      actor: "owner",
      comment: "Verified manually.",
    })
    expect((await manager.listEvents(team.id)).map((event) => event.type)).toContain("task.human_approved")
    expect((await manager.listEvents(team.id)).map((event) => event.type)).toContain("task.human_rejected")
  })

  it("prevents one participant from running multiple tasks at once", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Single task per participant" })
    await manager.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    const first = await manager.createTask(team.id, {
      title: "First task",
      description: "",
      assigneeID: "developer",
    })
    const second = await manager.createTask(team.id, {
      title: "Second task",
      description: "",
      assigneeID: "developer",
    })
    await manager.startTask(team.id, first.id)
    await expect(manager.startTask(team.id, second.id)).rejects.toThrow(
      `Participant already has a running task: ${first.id}`,
    )
    expect((await manager.get(team.id)).status).toBe("running")
  })

  it("finds the running task for a participant session and records execution failure", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Session mapping" })
    await manager.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "session_dev")
    const task = await manager.createTask(team.id, {
      title: "Implement",
      description: "Do work",
      assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)

    const match = await manager.findRunningTaskBySession("session_dev")
    expect(match?.task.id).toBe(task.id)
    expect((await manager.failTask(team.id, task.id, "Provider error")).status).toBe("failed")
    expect((await manager.getTask(team.id, task.id)).error).toBe("Provider error")
  })

  it("validates task assignees and dependencies when creating tasks", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Task validation" })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const prerequisite = await manager.createTask(team.id, { title: "Prerequisite", description: "" })

    await expect(manager.createTask(team.id, {
      title: "Unknown owner", description: "", assigneeID: "missing",
    })).rejects.toThrow("Task assignee not found: missing")
    await expect(manager.createTask(team.id, {
      title: "Reviewer owner", description: "", assigneeID: "reviewer",
    })).rejects.toThrow("developer or custom")
    await expect(manager.createTask(team.id, {
      title: "Unknown dependency", description: "", dependsOn: ["missing"],
    })).rejects.toThrow("Task not found: missing")
    await expect(manager.createTask(team.id, {
      title: "Duplicate dependency", description: "", dependsOn: [prerequisite.id, prerequisite.id],
    })).rejects.toThrow("must not contain duplicates")
  })

  it("assigns and reassigns unstarted tasks and records the change", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Task assignment" })
    await manager.addParticipant(team.id, {
      id: "developer_a", name: "Developer A", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "developer_b", name: "Developer B", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, { title: "Unassigned", description: "" })

    await expect(manager.assignTask(team.id, task.id, "missing")).rejects.toThrow("Participant not found: missing")
    await expect(manager.assignTask(team.id, task.id, "reviewer")).rejects.toThrow("developer or custom")

    const assigned = await manager.assignTask(team.id, task.id, "developer_a")
    expect(assigned.assigneeID).toBe("developer_a")
    const reassigned = await manager.assignTask(team.id, task.id, "developer_b")
    expect(reassigned.assigneeID).toBe("developer_b")
    const events = await manager.listEvents(team.id)
    expect(events.filter((event) => event.type === "task.assigned")).toHaveLength(2)
    expect(events.at(-1)?.payload).toMatchObject({
      taskID: task.id,
      previousAssigneeID: "developer_a",
      assigneeID: "developer_b",
    })

    await manager.startTask(team.id, task.id)
    await expect(manager.assignTask(team.id, task.id, "developer_a")).rejects.toThrow("Cannot reassign a task in running state")
  })

  it("serializes task creation with cancellation so no task appears after cancellation", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Creation and cancellation race" })

    const [creation, cancellation] = await Promise.allSettled([
      manager.createTask(team.id, { title: "Race task", description: "Must be included in cancellation snapshot." }),
      manager.beginCancellation(team.id),
    ])
    if (cancellation.status !== "fulfilled") throw cancellation.reason
    expect((await manager.get(team.id)).status).toBe("cancelled")

    const persisted = await manager.listTasks(team.id)
    if (creation.status === "fulfilled") {
      expect(cancellation.value.tasks.map((task) => task.id)).toContain(creation.value.id)
      expect(persisted.map((task) => task.id)).toContain(creation.value.id)
    } else {
      expect(persisted).toHaveLength(0)
    }
  })

  it("serializes reassignment with task start so a stale assignment cannot undo the start", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Assignment and start race" })
    for (const id of ["developer_a", "developer_b"]) {
      await manager.addParticipant(team.id, {
        id, name: id, role: "developer", soulPath: "agents/developer/soul.md",
      })
    }
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Concurrent assignment", description: "Assignment must not overwrite a start.",
      assigneeID: "developer_a",
    })

    const results = await Promise.allSettled([
      manager.assignTask(team.id, task.id, "developer_b"),
      manager.startTask(team.id, task.id),
    ])
    expect(results.some((result) => result.status === "fulfilled")).toBe(true)
    const persisted = await manager.getTask(team.id, task.id)
    expect(persisted.status).toBe("running")
    expect(["developer_a", "developer_b"].includes(persisted.assigneeID ?? "")).toBe(true)
  })

  it("starts a team only after tasks exist and allows an idempotent start", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Team start" })
    await expect(manager.startTeam(team.id)).rejects.toThrow("without tasks")
    const task = await manager.createTask(team.id, { title: "First task", description: "Start work." })
    const started = await manager.startTeam(team.id)
    expect(started.status).toBe("running")
    expect((await manager.startTeam(team.id)).status).toBe("running")
    expect((await manager.getTask(team.id, task.id)).status).toBe("pending")
  })

  it("does not start a task before its dependencies are completed", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Dependencies" })
    const first = await manager.createTask(team.id, { title: "First", description: "" })
    const second = await manager.createTask(team.id, {
      title: "Second",
      description: "",
      dependsOn: [first.id],
    })

    await expect(manager.startTask(team.id, second.id)).rejects.toThrow(
      `Task dependency is not completed: ${first.id}`,
    )
  })

  it("enforces the team iteration limit when retrying rejected work", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Bounded retries", iterationLimit: 1 })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Implement safely", description: "Implement and pass review.", assigneeID: "developer",
    })

    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "First implementation")
    await manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: false, feedback: "Fix one issue",
    })

    await expect(manager.startTask(team.id, task.id)).rejects.toThrow(
      "Task iteration limit reached: 1",
    )
    expect((await manager.getTask(team.id, task.id)).status).toBe("ready")
  })

  it("revokes callback authorization before interrupting participant sessions", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Cancellation ordering" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.attachSession(team.id, "developer", "developer_session")
    const task = await manager.createTask(team.id, {
      title: "Active implementation", description: "Must be stopped safely.", assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)

    let interruptCalls = 0
    const context = {
      session: {
        interrupt: async ({ sessionID }: { sessionID: string }) => {
          interruptCalls++
          expect(sessionID).toBe("developer_session")
          expect((await manager.get(team.id)).status).toBe("cancelled")
          await expect(manager.submitTaskResult(team.id, task.id, "Late callback"))
            .rejects.toThrow("Cannot submit task results while team is cancelled")
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, manager)

    const result = await runtime.cancelTeam(team.id)
    expect(interruptCalls).toBe(1)
    expect(result).toEqual({ interruptedSessions: 1, failedTasks: 1 })
    expect((await manager.getTask(team.id, task.id)).status).toBe("failed")
  })

  it("rejects a late Developer result after team cancellation", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Cancelled Developer callback" })
    const task = await manager.createTask(team.id, {
      title: "Implement feature", description: "This execution will be cancelled.",
    })
    await manager.startTask(team.id, task.id)
    await manager.setStatus(team.id, "cancelled")
    await manager.failTask(team.id, task.id, "Team was cancelled")

    await expect(manager.submitTaskResult(team.id, task.id, "Late result"))
      .rejects.toThrow("Cannot submit task results while team is cancelled")
    expect((await manager.getTask(team.id, task.id)).status).toBe("failed")
  })

  it("rejects a late Reviewer decision after team cancellation", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Cancelled Reviewer callback" })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Review implementation", description: "A decision arrives after cancellation.",
    })
    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Implementation result")
    await manager.attachReviewSession(team.id, task.id, "reviewer", "review_session")
    await manager.setStatus(team.id, "cancelled")

    await expect(manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: true,
      expectedSessionID: "review_session",
    })).rejects.toThrow("Cannot review tasks while team is cancelled")
    expect((await manager.getTask(team.id, task.id)).status).toBe("review")
  })

  it("rejects a recovered review decision from a stale reviewer session", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Stale reviewer recovery" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Review implementation", description: "Validate the submitted result.",
    })
    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Implementation result")
    await manager.attachReviewSession(team.id, task.id, "reviewer", "current_reviewer_session")

    await expect(manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: true,
      expectedSessionID: "stale_reviewer_session",
    })).rejects.toThrow("Reviewer session is no longer assigned to this task")
    expect((await manager.getTask(team.id, task.id)).status).toBe("review")
  })

  it("rejects a recovered Coordinator decision from a stale session", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Stale coordinator recovery" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "current_coordinator_session")

    await expect(manager.recordCoordinatorOutcome(
      team.id,
      "completed",
      "All work is complete.",
      "stale_coordinator_session",
    )).rejects.toThrow("Coordinator session is no longer assigned to this team")
    expect((await manager.get(team.id)).status).toBe("running")
    expect((await manager.get(team.id)).coordinatorSessionID).toBe("current_coordinator_session")
  })

  it("does not let a stale task heartbeat overwrite a completed review", async () => {
    const values = new Map<string, unknown>()
    let blockNextTaskRead = false
    let enteredRead!: () => void
    let releaseRead!: () => void
    const readEntered = new Promise<void>((resolve) => { enteredRead = resolve })
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve })
    const storage = {
      get: async (key: string) => {
        const snapshot = values.get(key)
        if (blockNextTaskRead && key.startsWith("super-tools:v1:task:")) {
          blockNextTaskRead = false
          enteredRead()
          await readGate
        }
        return snapshot
      },
      set: async (key: string, value: unknown) => { values.set(key, value) },
      remove: async (key: string) => { values.delete(key) },
      scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
        entries: [...values.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .slice(0, limit ?? 500)
          .map(([key, value]) => ({ key, value })),
      }),
    } as unknown as Plugin.Context["storage"]
    const manager = new TeamManager(new StateStore(storage))
    const team = await manager.create({ name: "Heartbeat review race" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer",
      soulPath: "agents/developer/soul.md", sessionID: "developer_session",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, {
      title: "Review race", description: "Heartbeat must not resurrect this task.", assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Evidence is complete.")
    await manager.attachReviewSession(team.id, task.id, "reviewer", "reviewer_race_session")

    blockNextTaskRead = true
    const heartbeat = manager.recordTaskHeartbeat(team.id, task.id, "reviewer", "reviewer_race_session")
    await readEntered
    const review = manager.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: true, expectedSessionID: "reviewer_race_session",
    })
    releaseRead()
    await Promise.all([heartbeat, review])

    expect((await manager.getTask(team.id, task.id)).status).toBe("completed")
  })

  it("does not let a stale Coordinator heartbeat restore a released session", async () => {
    const values = new Map<string, unknown>()
    let blockNextTeamRead = false
    let enteredRead!: () => void
    let releaseRead!: () => void
    const readEntered = new Promise<void>((resolve) => { enteredRead = resolve })
    const readGate = new Promise<void>((resolve) => { releaseRead = resolve })
    const storage = {
      get: async (key: string) => {
        const snapshot = values.get(key)
        if (blockNextTeamRead && key.startsWith("super-tools:v1:team:")) {
          blockNextTeamRead = false
          enteredRead()
          await readGate
        }
        return snapshot
      },
      set: async (key: string, value: unknown) => { values.set(key, value) },
      remove: async (key: string) => { values.delete(key) },
      scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
        entries: [...values.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .slice(0, limit ?? 500)
          .map(([key, value]) => ({ key, value })),
      }),
    } as unknown as Plugin.Context["storage"]
    const manager = new TeamManager(new StateStore(storage))
    const team = await manager.create({ name: "Coordinator heartbeat race" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_race_session")

    blockNextTeamRead = true
    const heartbeat = manager.recordCoordinatorHeartbeat(team.id, "coordinator_race_session")
    await readEntered
    const release = manager.releaseCoordinatorSession(
      team.id, "coordinator_race_session", "execution_finished",
    )
    releaseRead()
    await Promise.all([heartbeat, release])

    expect((await manager.get(team.id)).coordinatorSessionID).toBeUndefined()
  })

  it("finds review work by the dedicated reviewer session and can block exhausted work", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Reviewer mapping", iterationLimit: 1 })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Review this", description: "Check the submitted result.", assigneeID: "developer",
    })
    await manager.startTask(team.id, task.id)
    await manager.submitTaskResult(team.id, task.id, "Implementation evidence")
    await manager.attachReviewSession(team.id, task.id, "reviewer", "review_session")

    const match = await manager.findReviewTaskBySession("review_session")
    expect(match?.task.id).toBe(task.id)
    expect(match?.reviewerID).toBe("reviewer")

    const blocked = await manager.blockTask(team.id, task.id, "Iteration limit reached")
    expect(blocked.status).toBe("blocked")
    expect(blocked.error).toBe("Iteration limit reached")
    expect((await manager.listEvents(team.id)).some((event) => event.type === "task.blocked")).toBe(true)
  })
  it("tracks coordinator synthesis and completes a team only after approval", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator lifecycle" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_session")

    expect((await manager.findCoordinatorTeamBySession("coordinator_session"))?.id).toBe(team.id)
    const completed = await manager.recordCoordinatorOutcome(
      team.id,
      "completed",
      "All acceptance criteria are satisfied.",
    )
    expect(completed.status).toBe("completed")
    expect(completed.coordinatorOutcome).toBe("completed")
    expect(completed.finalReport).toBe("All acceptance criteria are satisfied.")
  })

  it("finishes a persisted completed Coordinator outcome after a crash before the status transition", async () => {
    const values = new Map<string, unknown>()
    let failCompletedTransition = true
    const storage = {
      get: async (key: string) => values.get(key),
      set: async (key: string, value: unknown) => {
        const team = value as { status?: string; coordinatorOutcome?: string }
        if (key.startsWith("super-tools:v1:team:") &&
          team.status === "completed" &&
          team.coordinatorOutcome === "completed" &&
          failCompletedTransition) {
          failCompletedTransition = false
          throw new Error("Simulated crash before terminal status persistence")
        }
        values.set(key, value)
      },
      remove: async (key: string) => { values.delete(key) },
      scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
        entries: [...values.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .slice(0, limit ?? 500)
          .map(([key, value]) => ({ key, value })),
      }),
    } as unknown as Plugin.Context["storage"]
    const manager = new TeamManager(new StateStore(storage))
    const team = await manager.create({ name: "Coordinator terminal transition recovery" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_recovery_session")

    await expect(manager.recordCoordinatorOutcome(
      team.id,
      "completed",
      "All work is complete.",
      "coordinator_recovery_session",
    )).rejects.toThrow("Simulated crash")

    expect(await manager.get(team.id)).toMatchObject({
      status: "running",
      coordinatorOutcome: "completed",
      finalReport: "All work is complete.",
    })

    const recovered = await manager.recordCoordinatorOutcome(
      team.id,
      "completed",
      "All work is complete.",
      "coordinator_recovery_session",
    )
    expect(recovered.status).toBe("completed")
  })

  it("keeps a team running when the coordinator escalates unresolved work", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator escalation" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coordinator_review_session")

    const updated = await manager.recordCoordinatorOutcome(
      team.id,
      "needs_attention",
      "The Android compatibility evidence is missing.",
    )
    expect(updated.status).toBe("running")
    expect(updated.coordinatorOutcome).toBe("needs_attention")
    expect((await manager.listEvents(team.id)).some(
      (event) => event.type === "team.coordinator_needs_attention",
    )).toBe(true)
  })

  it("releases a Coordinator session after escalation without follow-up tasks", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator retry after escalation" })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coord_first_pass")

    await manager.recordCoordinatorOutcome(
      team.id,
      "needs_attention",
      "A human decision is required.",
    )
    const released = await manager.releaseCoordinatorSession(
      team.id,
      "coord_first_pass",
      "needs_attention_without_followups",
    )
    expect(released.coordinatorSessionID).toBeUndefined()

    await manager.attachCoordinatorSession(team.id, "coord_second_pass")
    await manager.releaseCoordinatorSession(team.id, "coord_first_pass", "stale_callback")
    expect((await manager.get(team.id)).coordinatorSessionID).toBe("coord_second_pass")
    expect((await manager.findCoordinatorTeamBySession("coord_second_pass"))?.id).toBe(team.id)
  })

  it("accepts Coordinator follow-ups once and schedules them for a developer", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator follow-up", iterationLimit: 3 })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const original = await manager.createTask(team.id, { title: "Initial work", description: "Complete the baseline." })
    await manager.startTask(team.id, original.id)
    await manager.submitTaskResult(team.id, original.id, "Baseline complete.")
    await manager.reviewTask(team.id, original.id, { reviewerID: "reviewer", approved: true })
    await manager.attachCoordinatorSession(team.id, "coord_followup_session")

    const created = await manager.acceptCoordinatorFollowUps(
      team.id,
      "coord_followup_session",
      [{
        title: "Add missing compatibility evidence",
        description: "Run the supported compatibility checks.",
        acceptanceCriteria: ["Record the command and outcome."],
      }],
      "Coordinator found missing compatibility evidence.",
    )
    expect(created).toHaveLength(1)
    expect(created[0]?.assigneeID).toBe("developer")
    expect(created[0]?.origin).toBe("coordinator")
    expect((await manager.get(team.id)).coordinatorSessionID).toBeUndefined()
    expect((await manager.nextCoordinatorTask(team.id))?.id).toBe(created[0]?.id)

    await expect(manager.acceptCoordinatorFollowUps(
      team.id,
      "coord_followup_session",
      [{
        title: "Duplicate proposal",
        description: "Must not be accepted twice.",
        acceptanceCriteria: [],
      }],
      "Duplicate",
    )).rejects.toThrow("no longer authorized")
  })

  it("requires all existing tasks to be completed before accepting follow-ups", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "No unfinished follow-ups" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const task = await manager.createTask(team.id, { title: "Unfinished", description: "Still pending." })
    await manager.attachCoordinatorSession(team.id, "coord_pending_session")

    await expect(manager.acceptCoordinatorFollowUps(
      team.id,
      "coord_pending_session",
      [{
        title: "Another task",
        description: "Do more work.",
        acceptanceCriteria: [],
      }],
      "Unfinished work remains.",
    )).rejects.toThrow("all existing tasks to be completed")
    expect((await manager.getTask(team.id, task.id)).status).toBe("pending")
  })

  it("retries Coordinator-generated execution failures within the iteration limit", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Coordinator retry", iterationLimit: 2 })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    await manager.attachCoordinatorSession(team.id, "coord_retry_session")
    const created = await manager.acceptCoordinatorFollowUps(
      team.id,
      "coord_retry_session",
      [{
        title: "Verify compatibility",
        description: "Run the required compatibility check.",
        acceptanceCriteria: ["Record the result."],
      }],
      "Compatibility evidence is missing.",
    )
    const task = created[0]!
    await manager.startTask(team.id, task.id)
    await manager.failTask(team.id, task.id, "First execution failed")
    expect((await manager.nextCoordinatorTask(team.id))?.id).toBe(task.id)

    await manager.startTask(team.id, task.id)
    await manager.failTask(team.id, task.id, "Second execution failed")
    expect(await manager.nextCoordinatorTask(team.id)).toBeUndefined()
    expect((await manager.blockTask(team.id, task.id, "Iteration limit reached")).status).toBe("blocked")
  })

  it("blocks tasks that cannot progress and fails a fully deadlocked running team", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Deadlock diagnostics" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const unassigned = await manager.createTask(team.id, {
      title: "Unassigned root", description: "No owner can execute this.",
    })
    const dependent = await manager.createTask(team.id, {
      title: "Dependent task", description: "Waits for an impossible prerequisite.",
      assigneeID: "developer", dependsOn: [unassigned.id],
    })
    await manager.startTeam(team.id)

    const report = await manager.diagnoseTeam(team.id)
    expect(report.blockedTaskIDs).toContain(unassigned.id)
    expect(report.blockedTaskIDs).toContain(dependent.id)
    expect((await manager.getTask(team.id, unassigned.id)).status).toBe("blocked")
    expect((await manager.getTask(team.id, dependent.id)).status).toBe("blocked")
    expect((await manager.get(team.id)).status).toBe("failed")
    expect((await manager.listEvents(team.id)).some((event) => event.type === "team.deadlocked")).toBe(true)
  })

  it("keeps a team running when a valid ready task can still progress", async () => {
    const manager = createManager()
    const team = await manager.create({ name: "Recoverable diagnostics" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const task = await manager.createTask(team.id, {
      title: "Runnable task", description: "Can be scheduled.", assigneeID: "developer",
    })
    await manager.startTeam(team.id)

    const report = await manager.diagnoseTeam(team.id)
    expect(report.retryableTaskIDs).toContain(task.id)
    expect(report.canProgress).toBe(true)
    expect((await manager.get(team.id)).status).toBe("running")
    expect((await manager.getTask(team.id, task.id)).status).toBe("pending")
  })


  it("resumes a partially persisted Coordinator follow-up batch without duplicates", async () => {
    const values = new Map<string, unknown>()
    let failAfterTaskWrites: number | undefined
    const storage = {
      get: async (key: string) => values.get(key),
      set: async (key: string, value: unknown) => {
        if (key.startsWith("super-tools:v1:task:") && failAfterTaskWrites !== undefined) {
          if (failAfterTaskWrites === 0) {
            failAfterTaskWrites = undefined
            throw new Error("Simulated storage failure during follow-up batch")
          }
          failAfterTaskWrites--
        }
        values.set(key, value)
      },
      remove: async (key: string) => { values.delete(key) },
      scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
        entries: [...values.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .slice(0, limit ?? 500)
          .map(([key, value]) => ({ key, value })),
      }),
    } as unknown as Plugin.Context["storage"]
    const manager = new TeamManager(new StateStore(storage))
    const team = await manager.create({ name: "Interrupted Coordinator batch" })
    await manager.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await manager.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await manager.setStatus(team.id, "running")
    const original = await manager.createTask(team.id, {
      title: "Initial task", description: "Complete before coordination.",
    })
    await manager.startTask(team.id, original.id)
    await manager.submitTaskResult(team.id, original.id, "Initial work complete.")
    await manager.reviewTask(team.id, original.id, { reviewerID: "reviewer", approved: true })
    await manager.attachCoordinatorSession(team.id, "coordinator_batch_session")

    const followUps = [
      {
        title: "First follow-up",
        description: "Collect the first missing piece of evidence.",
        acceptanceCriteria: ["First evidence is recorded."],
      },
      {
        title: "Second follow-up",
        description: "Collect the second missing piece of evidence.",
        acceptanceCriteria: ["Second evidence is recorded."],
      },
    ]
    failAfterTaskWrites = 1

    await expect(manager.acceptCoordinatorFollowUps(
      team.id, "coordinator_batch_session", followUps, "Two evidence gaps remain.",
    )).rejects.toThrow("Simulated storage failure")

    const partial = await manager.listTasks(team.id)
    const persistedPrefix = partial.filter((task) => task.origin === "coordinator")
    expect(persistedPrefix).toHaveLength(1)
    expect(persistedPrefix[0]).toMatchObject({
      title: "First follow-up",
      coordinatorSessionID: "coordinator_batch_session",
      coordinatorFollowUpIndex: 0,
    })
    expect((await manager.get(team.id)).coordinatorSessionID).toBe("coordinator_batch_session")

    const recovered = await manager.acceptCoordinatorFollowUps(
      team.id, "coordinator_batch_session", followUps, "Two evidence gaps remain.",
    )
    expect(recovered).toHaveLength(2)
    expect(recovered.map((task) => task.title)).toEqual(["First follow-up", "Second follow-up"])
    expect(recovered.map((task) => task.coordinatorFollowUpIndex)).toEqual([0, 1])
    expect(new Set(recovered.map((task) => task.id)).size).toBe(2)
    expect((await manager.listTasks(team.id)).filter((task) => task.origin === "coordinator"))
      .toHaveLength(2)
    expect((await manager.get(team.id)).coordinatorSessionID).toBeUndefined()
  })

})
