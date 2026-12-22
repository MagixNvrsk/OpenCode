import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { StateStore } from "../storage/state.js"
import { TeamManager } from "./manager.js"

function createManager(
  values = new Map<string, unknown>(),
  beforeSet?: (key: string, value: unknown) => void | Promise<void>,
  beforeScan?: (prefix: string) => void | Promise<void>,
) {
  const storage = {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => { await beforeSet?.(key, value); values.set(key, value) },
    remove: async (key: string) => { values.delete(key) },
    scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => {
      await beforeScan?.(prefix)
      return {
        entries: [...values.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .slice(0, limit ?? 500)
          .map(([key, value]) => ({ key, value })),
      }
    },
  } as unknown as Plugin.Context["storage"]
  return new TeamManager(new StateStore(storage))
}

describe("full team lifecycle", () => {
  it("runs Developer → Reviewer → Coordinator and persists the complete audit trail", async () => {
    const teams = createManager()
    const team = await teams.create({
      name: "Complete lifecycle",
      iterationLimit: 3,
      executionTimeoutMs: 60_000,
      heartbeatTimeoutMs: 10_000,
    })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "coordinator", name: "Coordinator", role: "coordinator", soulPath: "agents/coordinator/soul.md",
    })
    const task = await teams.createTask(team.id, {
      title: "Implement lifecycle",
      description: "Complete each stage with persisted ownership.",
      assigneeID: "developer",
      acceptanceCriteria: ["All stages complete."],
    })

    await teams.startTeam(team.id)
    await teams.startTask(team.id, task.id)
    expect(await teams.recordTaskHeartbeat(team.id, task.id, "developer", "missing_session")).toBe(false)
    await teams.submitTaskResult(team.id, task.id, "Implementation and checks are complete.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "review_session")
    expect(await teams.recordTaskHeartbeat(team.id, task.id, "reviewer", "review_session")).toBe(true)
    const approved = await teams.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: true,
      feedback: "Acceptance criteria met.",
      expectedSessionID: "review_session",
    })
    expect(approved.status).toBe("completed")

    await teams.attachCoordinatorSession(team.id, "coordinator_session")
    expect(await teams.recordCoordinatorHeartbeat(team.id, "coordinator_session")).toBe(true)
    const completed = await teams.recordCoordinatorOutcome(
      team.id,
      "completed",
      "All work is complete and supported by evidence.",
      "coordinator_session",
    )
    expect(completed.status).toBe("completed")
    expect(completed.coordinatorHeartbeatAt).toBeDefined()
    const eventTypes = (await teams.listEvents(team.id)).map((event) => event.type)
    expect(eventTypes).toContain("task.started")
    expect(eventTypes).toContain("task.result_submitted")
    expect(eventTypes).toContain("task.review_approved")
    expect(eventTypes).toContain("team.coordinator_completed")
    expect(eventTypes.indexOf("task.started")).toBeLessThan(eventTypes.indexOf("task.result_submitted"))
    expect(eventTypes.indexOf("task.result_submitted")).toBeLessThan(eventTypes.indexOf("task.review_approved"))
  })

  it("supports rejection, bounded retry, and cancellation without accepting late results", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Retry and cancel", iterationLimit: 2 })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const task = await teams.createTask(team.id, {
      title: "Retryable task", description: "One rejected attempt, one retry.", assigneeID: "developer",
    })
    await teams.startTeam(team.id)
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "First attempt.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "review_one")
    const rejected = await teams.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: false, feedback: "Add a missing assertion.",
      expectedSessionID: "review_one",
    })
    expect(rejected.status).toBe("ready")
    await teams.startTask(team.id, task.id)
    expect((await teams.getTask(team.id, task.id)).attempts).toBe(2)
    await teams.setStatus(team.id, "cancelled")
    await teams.failTask(team.id, task.id, "Cancelled")
    await expect(teams.submitTaskResult(team.id, task.id, "Late result"))
      .rejects.toThrow("Cannot submit task results while team is cancelled")
    expect((await teams.getTask(team.id, task.id)).status).toBe("failed")
  })

  it("reconciles persisted running work after a host restart and is safe to run again", async () => {
    const durableValues = new Map<string, unknown>()
    const beforeRestart = createManager(durableValues)
    const team = await beforeRestart.create({ name: "Restart recovery" })
    await beforeRestart.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
      sessionID: "developer_session",
    })
    const task = await beforeRestart.createTask(team.id, {
      title: "Interrupted work", description: "Survive a plugin host restart.", assigneeID: "developer",
    })
    await beforeRestart.startTask(team.id, task.id)

    // A new manager instance simulates a new plugin process over the same durable storage.
    const afterRestart = createManager(durableValues)
    const recovery = await afterRestart.recoverAfterRestart(async () => false)
    expect(recovery).toMatchObject({ interruptedTasks: 1, preservedTasks: 0 })
    expect((await afterRestart.get(team.id)).status).toBe("running")
    expect((await afterRestart.getTask(team.id, task.id)).status).toBe("failed")
    expect((await afterRestart.getTask(team.id, task.id)).error).toContain("OpenCode restarted")

    const secondPass = await afterRestart.recoverAfterRestart(async () => false)
    expect(secondPass).toMatchObject({ interruptedTasks: 0, preservedTasks: 0 })
    expect((await afterRestart.listEvents(team.id)).filter((event) =>
      event.type === "task.execution_failed" && event.taskID === task.id,
    )).toHaveLength(1)
  })

  it("preserves live sessions and reviewer work during restart reconciliation", async () => {
    const durableValues = new Map<string, unknown>()
    const beforeRestart = createManager(durableValues)
    const team = await beforeRestart.create({ name: "Preserve live work" })
    await beforeRestart.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
      sessionID: "live_developer_session",
    })
    await beforeRestart.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const active = await beforeRestart.createTask(team.id, {
      title: "Still running", description: "The host confirms this session is active.", assigneeID: "developer",
    })
    await beforeRestart.startTask(team.id, active.id)
    const reviewing = await beforeRestart.createTask(team.id, {
      title: "Awaiting review", description: "Review state must be replayed from its session.",
    })
    await beforeRestart.startTask(team.id, reviewing.id)
    await beforeRestart.submitTaskResult(team.id, reviewing.id, "Implementation evidence")
    await beforeRestart.attachReviewSession(team.id, reviewing.id, "reviewer", "review_session")

    const afterRestart = createManager(durableValues)
    const recovery = await afterRestart.recoverAfterRestart(async (sessionID) => sessionID === "live_developer_session")
    expect(recovery).toMatchObject({ interruptedTasks: 0, preservedTasks: 1 })
    expect((await afterRestart.getTask(team.id, active.id)).status).toBe("running")
    expect((await afterRestart.getTask(team.id, reviewing.id))).toMatchObject({
      status: "review", reviewerSessionID: "review_session", result: "Implementation evidence",
    })
  })
  it("resumes a partially persisted Coordinator follow-up batch without duplicating tasks", async () => {
    const values = new Map<string, unknown>()
    let interrupted = false
    const teams = createManager(values, (key, value) => {
      const task = value as { title?: string; origin?: string }
      if (!interrupted && key.includes(":task_") && task.origin === "coordinator" && task.title === "Second follow-up") {
        interrupted = true
        throw new Error("simulated process interruption")
      }
    })
    const team = await teams.create({ name: "Partial Coordinator batch recovery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "coordinator", name: "Coordinator", role: "coordinator", soulPath: "agents/coordinator/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const original = await teams.createTask(team.id, {
      title: "Initial delivery", description: "Complete initial scope.", assigneeID: "developer",
    })
    await teams.startTask(team.id, original.id)
    await teams.submitTaskResult(team.id, original.id, "Initial work complete.")
    await teams.reviewTask(team.id, original.id, { reviewerID: "reviewer", approved: true })
    await teams.attachCoordinatorSession(team.id, "coordinator_session")
    await teams.recordCoordinatorOutcome(team.id, "needs_attention", "Three follow-ups remain.", "coordinator_session")
    await teams.recordCoordinatorOutcome(team.id, "needs_attention", "Three follow-ups remain.", "coordinator_session")
    expect((await teams.listEvents(team.id)).filter((event) => event.type === "team.coordinator_needs_attention"))
      .toHaveLength(1)

    const decision = [
      { title: "First follow-up", description: "Persist the first task.", acceptanceCriteria: ["First passes."] },
      { title: "Second follow-up", description: "Persist the second task.", acceptanceCriteria: ["Second passes."] },
      { title: "Third follow-up", description: "Persist the third task.", acceptanceCriteria: ["Third passes."] },
    ]
    await expect(teams.acceptCoordinatorFollowUps(
      team.id, "coordinator_session", decision, "Three follow-ups remain.",
    )).rejects.toThrow("simulated process interruption")

    const afterRestart = createManager(values)
    const persisted = await afterRestart.listTasks(team.id)
    expect(persisted.filter((task) => task.origin === "coordinator")).toHaveLength(1)
    expect((await afterRestart.get(team.id)).coordinatorSessionID).toBe("coordinator_session")

    const recovered = await afterRestart.acceptCoordinatorFollowUps(
      team.id, "coordinator_session", decision, "Three follow-ups remain.",
    )
    expect(recovered.map((task) => task.title)).toEqual([
      "First follow-up", "Second follow-up", "Third follow-up",
    ])
    expect(recovered.map((task) => task.coordinatorSessionID))
      .toEqual(["coordinator_session", "coordinator_session", "coordinator_session"])
    expect((await afterRestart.listTasks(team.id)).filter((task) => task.origin === "coordinator"))
      .toHaveLength(3)
    expect((await afterRestart.get(team.id)).coordinatorSessionID).toBeUndefined()

    // A later Coordinator pass must not mistake the previous completed batch
    // for work owned by the new session.
    for (const task of recovered) {
      await afterRestart.startTask(team.id, task.id)
      await afterRestart.submitTaskResult(team.id, task.id, `Completed ${task.title}`)
      await afterRestart.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })
    }
    await afterRestart.attachCoordinatorSession(team.id, "next_coordinator_session")
    await afterRestart.recordCoordinatorOutcome(
      team.id, "needs_attention", "One more follow-up remains.", "next_coordinator_session",
    )
    const nextBatch = await afterRestart.acceptCoordinatorFollowUps(
      team.id,
      "next_coordinator_session",
      [{ title: "Fourth follow-up", description: "A later Coordinator cycle.", acceptanceCriteria: ["Fourth passes."] }],
      "One more follow-up remains.",
    )
    expect(nextBatch.map((task) => task.title)).toEqual(["Fourth follow-up"])
    expect(nextBatch[0].coordinatorFollowUpIndex).toBe(0)
    expect((await afterRestart.listTasks(team.id)).filter((task) => task.origin === "coordinator"))
      .toHaveLength(4)
  })

  it("serializes concurrent Coordinator follow-up acceptance without duplicate tasks", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent Coordinator follow-ups" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const original = await teams.createTask(team.id, {
      title: "Initial task", description: "Complete before Coordinator follow-ups.", assigneeID: "developer",
    })
    await teams.startTask(team.id, original.id)
    await teams.submitTaskResult(team.id, original.id, "Initial implementation complete.")
    await teams.reviewTask(team.id, original.id, { reviewerID: "reviewer", approved: true })
    await teams.attachCoordinatorSession(team.id, "coordinator_session")
    const decision = [{
      title: "One follow-up",
      description: "Persist one bounded task.",
      acceptanceCriteria: ["The follow-up is present exactly once."],
    }]

    const [first, second] = await Promise.all([
      teams.acceptCoordinatorFollowUps(team.id, "coordinator_session", decision, "One item remains."),
      teams.acceptCoordinatorFollowUps(team.id, "coordinator_session", decision, "One item remains."),
    ])

    expect(first.map((task) => task.id)).toEqual(second.map((task) => task.id))
    expect((await teams.listTasks(team.id)).filter((task) =>
      task.origin === "coordinator" && task.coordinatorSessionID === "coordinator_session",
    )).toHaveLength(1)
    expect((await teams.listEvents(team.id)).filter((event) =>
      event.type === "team.coordinator_followups_accepted",
    )).toHaveLength(1)
  })

  it("serializes a task start with concurrent cancellation", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Start and cancel race" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const task = await teams.createTask(team.id, {
      title: "Race task", description: "A start racing with cancellation.", assigneeID: "developer",
    })
    const queued = await teams.createTask(team.id, {
      title: "Queued task", description: "Must not start after cancellation.", assigneeID: "developer",
    })
    await teams.startTeam(team.id)

    const starting = teams.startTask(team.id, task.id)
    const cancelling = teams.beginCancellation(team.id)
    const [started, cancellation] = await Promise.all([starting, cancelling])

    expect(started.status).toBe("running")
    expect(cancellation.team.status).toBe("cancelled")
    expect(cancellation.tasks.map((item) => item.id)).toContain(task.id)
    expect(cancellation.tasks.find((item) => item.id === task.id)?.status).toBe("running")
    expect(cancellation.tasks.find((item) => item.id === queued.id)?.status).toBe("pending")
    await expect(teams.startTask(team.id, queued.id)).rejects.toThrow("Cannot start tasks while team is cancelled")
    expect((await teams.get(team.id)).status).toBe("cancelled")
  })

  it("serializes the safe-point check in pause with concurrent task starts", async () => {
    const values = new Map<string, unknown>()
    let blockFirstTaskScan = false
    let signalScanStarted!: () => void
    let releaseScan!: () => void
    const scanStarted = new Promise<void>((resolve) => { signalScanStarted = resolve })
    const scanGate = new Promise<void>((resolve) => { releaseScan = resolve })
    const teams = createManager(values, undefined, async (prefix) => {
      if (blockFirstTaskScan && prefix.startsWith("super-tools:v1:task:")) {
        blockFirstTaskScan = false
        signalScanStarted()
        await scanGate
      }
    })
    const team = await teams.create({ name: "Pause and start race" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const task = await teams.createTask(team.id, {
      title: "Must not start after pause", description: "Race the safe-point check.", assigneeID: "developer",
    })
    await teams.startTeam(team.id)
    blockFirstTaskScan = true

    const pausing = teams.pauseTeam(team.id)
    await scanStarted
    let startSettled = false
    const starting = teams.startTask(team.id, task.id).finally(() => { startSettled = true })

    // The pause owns the team lock while its task snapshot is pending.
    await Promise.resolve()
    expect(startSettled).toBe(false)
    releaseScan()

    expect((await pausing).status).toBe("paused")
    await expect(starting).rejects.toThrow("Cannot start tasks while team is paused")
    expect((await teams.getTask(team.id, task.id)).status).toBe("pending")
    expect((await teams.get(team.id)).status).toBe("paused")
  })

  it("keeps cancellation authoritative when restart liveness probing finishes late", async () => {
    const values = new Map<string, unknown>()
    const beforeRestart = createManager(values)
    const team = await beforeRestart.create({ name: "Restart and cancel race" })
    await beforeRestart.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
      sessionID: "developer_session",
    })
    const task = await beforeRestart.createTask(team.id, {
      title: "Interrupted task", description: "Recovery overlaps cancellation.", assigneeID: "developer",
    })
    await beforeRestart.startTask(team.id, task.id)

    const afterRestart = createManager(values)
    let signalProbeStarted!: () => void
    let finishProbe!: (active: boolean) => void
    const probeStarted = new Promise<void>((resolve) => { signalProbeStarted = resolve })
    const probeResult = new Promise<boolean>((resolve) => { finishProbe = resolve })
    const recoveryPromise = afterRestart.recoverAfterRestart(async () => {
      signalProbeStarted()
      return probeResult
    })
    await probeStarted

    const cancellation = await afterRestart.beginCancellation(team.id)
    expect(cancellation.team.status).toBe("cancelled")
    finishProbe(false)
    const recovery = await recoveryPromise

    expect(recovery).toMatchObject({ interruptedTasks: 1, preservedTasks: 0 })
    expect((await afterRestart.get(team.id)).status).toBe("cancelled")
    expect((await afterRestart.getTask(team.id, task.id)).status).toBe("failed")
    expect((await afterRestart.listEvents(team.id)).filter((event) =>
      event.type === "task.execution_failed" && event.taskID === task.id,
    )).toHaveLength(1)
  })

})
