import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { StateStore } from "../storage/state.js"
import { TeamManager } from "./manager.js"
import { monitorParticipantSessions } from "./session-monitor.js"
import type { ParticipantRuntime } from "./participant-runtime.js"

type TestEvent = {
  type: string
  created: number
  data: Record<string, unknown>
}

function createEventQueue(signal: AbortSignal) {
  const queued: TestEvent[] = []
  let waiting: ((result: IteratorResult<TestEvent>) => void) | undefined
  let closed = false

  const close = () => {
    closed = true
    waiting?.({ done: true, value: undefined })
    waiting = undefined
  }
  signal.addEventListener("abort", close, { once: true })

  return {
    push(event: TestEvent) {
      if (closed) return
      if (waiting) {
        const resolve = waiting
        waiting = undefined
        resolve({ done: false, value: event })
      } else {
        queued.push(event)
      }
    },
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<TestEvent>> {
          if (queued.length) {
            return Promise.resolve({ done: false, value: queued.shift()! })
          }
          if (closed) return Promise.resolve({ done: true, value: undefined })
          return new Promise((resolve) => {
            waiting = resolve
          })
        },
      }
    },
  }
}

function createManager() {
  const values = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => values.get(key),
    set: async (key: string, value: unknown) => { values.set(key, value) },
    remove: async (key: string) => { values.delete(key) },
    scan: async ({ prefix, limit }: { prefix: string; limit?: number }) => ({
      entries: [...values.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .slice(0, limit ?? 500)
        .map(([key, value]) => ({ key, value })),
    }),
  } as unknown as Plugin.Context["storage"]
  return new TeamManager(new StateStore(storage))
}

describe("participant session monitor", () => {
  it("processes execution events in order and submits the completed Developer result for review", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Event ordering" })
    await teams.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer",
      name: "Reviewer",
      role: "reviewer",
      soulPath: "agents/reviewer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "developer_session")
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Implement event flow",
      description: "Return a result from the Developer session.",
      assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)

    const reviewCalls: string[] = []
    const participants = {
      executeReview: async ({ taskID }: { taskID: string }) => {
        reviewCalls.push(taskID)
        return { sessionID: "review_session", taskID }
      },
    } as unknown as ParticipantRuntime

    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 2, idle: 1 } }),
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">

    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()

    queue!.push({
      type: "session.execution.started",
      created: 1,
      data: { sessionID: "developer_session" },
    })
    queue!.push({
      type: "session.text.started",
      created: 2,
      data: { sessionID: "developer_session", assistantMessageID: "message_1", ordinal: 0 },
    })
    queue!.push({
      type: "session.text.ended",
      created: 3,
      data: {
        sessionID: "developer_session",
        assistantMessageID: "message_1",
        ordinal: 0,
        text: "Implementation evidence: feature completed and tests passed.",
      },
    })
    const completedEvent = {
      type: "session.execution.succeeded",
      created: 4,
      data: { sessionID: "developer_session" },
    }
    queue!.push(completedEvent)
    // Hosts may redeliver a terminal event around reconnect/restart boundaries.
    queue!.push({ ...completedEvent, created: 5 })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const current = await teams.getTask(team.id, task.id)
        if (current.status === "review" && reviewCalls.length === 1) break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }

      const submitted = await teams.getTask(team.id, task.id)
      expect(submitted.status).toBe("review")
      expect(submitted.result).toBe("Implementation evidence: feature completed and tests passed.")
      expect(reviewCalls).toEqual([task.id])
      const eventTypes = (await teams.listEvents(team.id)).map((event) => event.type)
      expect(eventTypes).toContain("task.result_submitted")
      expect(eventTypes.filter((type) => type === "task.result_submitted")).toHaveLength(1)
    } finally {
      stop()
    }
  })

  it("recovers an active Reviewer session after monitor restart and applies its transcript decision", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer restart recovery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Recover review", description: "Review a persisted implementation.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation is complete.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "reviewer_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    const permissionUpdates: string[] = []
    let markPermissionsApplied!: () => void
    const permissionsApplied = new Promise<void>((resolve) => { markPermissionsApplied = resolve })
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        update: async ({ sessionID }: { sessionID: string }) => { permissionUpdates.push(sessionID) },
        context: async () => [{
          info: { id: "reviewer_session", time: { created: 1 } },
          type: "assistant",
          time: { created: 20 },
          content: [{ type: "text", text: '{"decision":"approved","feedback":"Acceptance criteria met."}' }],
        }],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {
      enforceReviewerPermissions: async (sessionID: string) => {
        permissionUpdates.push(`runtime:${sessionID}`)
        markPermissionsApplied()
      },
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()
    await permissionsApplied
    expect(permissionUpdates).toEqual(["runtime:reviewer_session"])
    const reviewerCompleted = {
      type: "session.execution.succeeded",
      created: 30,
      data: { sessionID: "reviewer_session" },
    }
    queue!.push(reviewerCompleted)
    queue!.push({ ...reviewerCompleted, created: 31 })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.getTask(team.id, task.id)).status === "completed") break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      expect((await teams.getTask(team.id, task.id)).status).toBe("completed")
      const eventTypes = (await teams.listEvents(team.id)).map((event) => event.type)
      expect(eventTypes).toContain("task.review_approved")
      expect(eventTypes.filter((type) => type === "task.review_approved")).toHaveLength(1)
    } finally {
      stop()
    }
  })

  it("interrupts and replaces an active Reviewer session when its read-only permissions cannot be applied", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer permission failure recovery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Secure recovered review", description: "Do not resume an unprotected Reviewer session.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "unsafe_reviewer_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    const interrupts: string[] = []
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        interrupt: async ({ sessionID }: { sessionID: string }) => { interrupts.push(sessionID) },
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {
      enforceReviewerPermissions: async () => { throw new Error("Permission update unavailable") },
      executeReview: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        await teams.attachReviewSession(teamID, taskID, "reviewer", "protected_reviewer_session")
        return { sessionID: "protected_reviewer_session", taskID }
      },
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants, { watchdogIntervalMs: 2 })
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.getTask(team.id, task.id)).reviewerSessionID === "protected_reviewer_session") break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      expect(interrupts).toContain("unsafe_reviewer_session")
      expect((await teams.getTask(team.id, task.id)).reviewerSessionID).toBe("protected_reviewer_session")
      const events = await teams.listEvents(team.id)
      expect(events.map((event) => event.type)).toContain("task.reviewer_permission_enforcement_failed")
      expect(events.map((event) => event.type)).toContain("task.review_execution_recovered")
    } finally {
      stop()
    }
  })

  it("recovers an active Coordinator session after monitor restart and persists its completion", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Coordinator restart recovery" })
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
    const task = await teams.createTask(team.id, {
      title: "Finish before coordination", description: "A completed and approved task.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
    await teams.reviewTask(team.id, task.id, {
      reviewerID: "reviewer",
      approved: true,
      feedback: "Approved.",
    })
    await teams.attachCoordinatorSession(team.id, "coordinator_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        context: async () => [{
          info: { id: "coordinator_session", time: { created: 1 } },
          type: "assistant",
          time: { created: 20 },
          content: [{
            type: "text",
            text: JSON.stringify({
              outcome: "completed",
              summary: "All approved work is complete.",
              unresolvedItems: [],
              followUpTasks: [],
            }),
          }],
        }],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {} as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()
    const coordinatorCompleted = {
      type: "session.execution.succeeded",
      created: 30,
      data: { sessionID: "coordinator_session" },
    }
    queue!.push(coordinatorCompleted)
    queue!.push({ ...coordinatorCompleted, created: 31 })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.get(team.id)).status === "completed") break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const recovered = await teams.get(team.id)
      expect(recovered.status).toBe("completed")
      expect(recovered.coordinatorOutcome).toBe("completed")
      expect(recovered.finalReport).toContain("All approved work is complete.")
      const eventTypes = (await teams.listEvents(team.id)).map((event) => event.type)
      expect(eventTypes).toContain("team.coordinator_completed")
      expect(eventTypes.filter((type) => type === "team.coordinator_completed")).toHaveLength(1)
    } finally {
      stop()
    }
  })

  it("resumes Developer work when a recovered Reviewer transcript rejects the implementation", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Rejected Reviewer restart recovery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "developer_session")
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Apply recovered review feedback",
      description: "Revise the implementation after a persisted Reviewer rejection.",
      assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Initial implementation.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "reviewer_session")

    const taskCalls: Array<{ teamID: string; taskID: string; sourceSessionID?: string }> = []
    const participants = {
      enforceReviewerPermissions: async () => {},
      executeTask: async (input: { teamID: string; taskID: string; sourceSessionID?: string }) => {
        taskCalls.push(input)
        return { sessionID: "revision_session" }
      },
    } as unknown as ParticipantRuntime
    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        context: async () => [{
          info: { id: "reviewer_session", time: { created: 1 } },
          type: "assistant",
          time: { created: 20 },
          content: [{
            type: "text",
            text: '{"decision":"rejected","feedback":"Add regression coverage for the failure path."}',
          }],
        }],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()
    queue!.push({
      type: "session.execution.succeeded",
      created: 30,
      data: { sessionID: "reviewer_session" },
    })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (taskCalls.length === 1) break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const recovered = await teams.getTask(team.id, task.id)
      expect(recovered.status).toBe("ready")
      expect(recovered.review?.approved).toBe(false)
      expect(recovered.review?.feedback).toBe("Add regression coverage for the failure path.")
      expect(taskCalls).toEqual([{
        teamID: team.id,
        taskID: task.id,
        sourceSessionID: "developer_session",
      }])
      expect((await teams.listEvents(team.id)).map((event) => event.type)).toContain("task.review_rejected")
    } finally {
      stop()
    }
  })


  it("recovers a Coordinator transcript that creates and dispatches follow-up tasks", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Coordinator follow-up recovery" })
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

    const taskCalls: string[] = []
    const participants = {
      executeTask: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        await teams.startTask(teamID, taskID)
        taskCalls.push(taskID)
        return { sessionID: "followup_developer_session" }
      },
    } as unknown as ParticipantRuntime
    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        context: async () => [{
          info: { id: "coordinator_session", time: { created: 1 } },
          type: "assistant",
          time: { created: 20 },
          content: [{
            type: "text",
            text: JSON.stringify({
              outcome: "needs_attention",
              summary: "Initial delivery is complete; one gap remains.",
              unresolvedItems: ["Add a regression test for restart recovery."],
              followUpTasks: [{
                title: "Add restart regression test",
                description: "Cover recovery of unfinished Coordinator follow-up work.",
                acceptanceCriteria: ["The test verifies the recovered task reaches review."],
              }],
            }),
          }],
        }],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()
    queue!.push({
      type: "session.execution.succeeded",
      created: 30,
      data: { sessionID: "coordinator_session" },
    })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (taskCalls.length === 1) break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const tasks = await teams.listTasks(team.id)
      const followUps = tasks.filter((task) => task.origin === "coordinator")
      expect(followUps).toHaveLength(1)
      expect(followUps[0].title).toBe("Add restart regression test")
      expect(followUps[0].status).toBe("running")
      expect(taskCalls).toEqual([followUps[0].id])
      expect((await teams.get(team.id)).coordinatorOutcome).toBe("needs_attention")
      expect((await teams.listEvents(team.id)).map((event) => event.type))
        .toContain("team.coordinator_followups_accepted")
    } finally {
      stop()
    }
  })

  it("resumes an unfinished Coordinator follow-up task after monitor restart", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Unfinished follow-up restart recovery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const original = await teams.createTask(team.id, {
      title: "Initial delivery", description: "Complete initial scope.", assigneeID: "developer",
    })
    await teams.startTask(team.id, original.id)
    await teams.submitTaskResult(team.id, original.id, "Initial work complete.")
    await teams.reviewTask(team.id, original.id, { reviewerID: "reviewer", approved: true })
    await teams.attachCoordinatorSession(team.id, "coordinator_session")
    const [followUp] = await teams.acceptCoordinatorFollowUps(
      team.id,
      "coordinator_session",
      [{
        title: "Finish remaining regression coverage",
        description: "Complete the follow-up task after restart.",
        acceptanceCriteria: ["Regression test passes."],
      }],
      "One follow-up remains.",
    )
    await teams.attachSession(team.id, "developer", "followup_developer_session")
    const startedFollowUp = await teams.startTask(team.id, followUp.id)

    const reviewCalls: string[] = []
    const participants = {
      executeReview: async ({ taskID }: { taskID: string }) => {
        reviewCalls.push(taskID)
        return { sessionID: "followup_reviewer_session", taskID }
      },
    } as unknown as ParticipantRuntime
    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        context: async () => [{
          info: { id: "followup_developer_session", time: { created: 1 } },
          type: "assistant",
          time: { created: (startedFollowUp.startedAt ?? 0) + 1 },
          content: [{ type: "text", text: "Regression coverage implemented and passing." }],
        }],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()
    queue!.push({
      type: "session.execution.succeeded",
      created: 30,
      data: { sessionID: "followup_developer_session" },
    })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (reviewCalls.length === 1) break
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      const recovered = await teams.getTask(team.id, followUp.id)
      expect(recovered.status).toBe("review")
      expect(recovered.result).toBe("Regression coverage implemented and passing.")
      expect(reviewCalls).toEqual([followUp.id])
      expect((await teams.listEvents(team.id)).map((event) => event.type)).toContain("task.result_submitted")
    } finally {
      stop()
    }
  })

  it("interrupts a hard-timed-out Developer session and recovers the task", async () => {
    const teams = createManager()
    const team = await teams.create({
      name: "Hard timeout",
      executionTimeoutMs: 1_000,
      heartbeatTimeoutMs: 1_000,
    })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "timeout_developer_session")
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Bounded execution", description: "The watchdog must interrupt this session.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)

    let queue: ReturnType<typeof createEventQueue> | undefined
    let interruptCalls = 0
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        interrupt: async () => { interruptCalls++ },
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {
      startReadyTasks: async () => [],
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants, {
      watchdogIntervalMs: 2,
      now: () => Date.now() + 2_000,
    })

    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.getTask(team.id, task.id)).status === "failed") break
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      expect((await teams.getTask(team.id, task.id)).status).toBe("failed")
      expect(interruptCalls).toBe(1)
      expect((await teams.listEvents(team.id)).map((event) => event.type))
        .toContain("task.execution_recovered")
    } finally {
      stop()
    }
  })

  it("restarts a timed-out Reviewer session without accepting its stale callback", async () => {
    const teams = createManager()
    const team = await teams.create({
      name: "Reviewer timeout", executionTimeoutMs: 1_000, heartbeatTimeoutMs: 1_000,
    })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Review timeout", description: "Recreate the timed-out reviewer session.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation result.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "old_review_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    let interruptCalls = 0
    let reviewCalls = 0
    let fakeNow = Date.now() + 2_000
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        interrupt: async () => { interruptCalls++ },
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {
      executeReview: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        reviewCalls++
        await teams.attachReviewSession(teamID, taskID, "reviewer", "new_review_session")
        fakeNow = Date.now()
        return { sessionID: "new_review_session", taskID }
      },
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants, {
      watchdogIntervalMs: 2,
      now: () => fakeNow,
    })
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.getTask(team.id, task.id)).reviewerSessionID === "new_review_session") break
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      expect((await teams.getTask(team.id, task.id)).reviewerSessionID).toBe("new_review_session")
      expect(interruptCalls).toBe(1)
      expect(reviewCalls).toBe(1)
      expect((await teams.listEvents(team.id)).map((event) => event.type))
        .toContain("task.review_execution_recovered")
    } finally {
      stop()
    }
  })

  it("restarts a timed-out Coordinator session after releasing its old ownership", async () => {
    const teams = createManager()
    const team = await teams.create({
      name: "Coordinator timeout", executionTimeoutMs: 1_000, heartbeatTimeoutMs: 1_000,
    })
    await teams.setStatus(team.id, "running")
    await teams.attachCoordinatorSession(team.id, "old_coordinator_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    let interruptCalls = 0
    let coordinatorCalls = 0
    let fakeNow = Date.now() + 2_000
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        interrupt: async () => { interruptCalls++ },
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const participants = {
      executeCoordinator: async ({ teamID }: { teamID: string }) => {
        coordinatorCalls++
        await teams.attachCoordinatorSession(teamID, "new_coordinator_session")
        fakeNow = Date.now()
        return { sessionID: "new_coordinator_session" }
      },
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants, {
      watchdogIntervalMs: 2,
      now: () => fakeNow,
    })
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        if ((await teams.get(team.id)).coordinatorSessionID === "new_coordinator_session") break
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      expect((await teams.get(team.id)).coordinatorSessionID).toBe("new_coordinator_session")
      expect(interruptCalls).toBe(1)
      expect(coordinatorCalls).toBe(1)
      expect((await teams.listEvents(team.id)).map((event) => event.type))
        .toContain("team.coordinator_execution_recovered")
    } finally {
      stop()
    }
  })

  it("reports a stale heartbeat but does not interrupt a still-active long tool call", async () => {
    const teams = createManager()
    const team = await teams.create({
      name: "Stale heartbeat", executionTimeoutMs: 60_000, heartbeatTimeoutMs: 1_000,
    })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "long_tool_session")
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Long tool call", description: "No text event is emitted while the tool runs.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)

    let queue: ReturnType<typeof createEventQueue> | undefined
    let interruptCalls = 0
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        interrupt: async () => { interruptCalls++ },
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">
    const stop = monitorParticipantSessions(context, teams, {} as ParticipantRuntime, {
      watchdogIntervalMs: 2,
      now: () => Date.now() + 2_000,
    })
    try {
      for (let attempt = 0; attempt < 100; attempt++) {
        const events = await teams.listEvents(team.id)
        if (events.some((event) => event.type === "execution.heartbeat_stale")) break
        await new Promise((resolve) => setTimeout(resolve, 2))
      }
      expect((await teams.getTask(team.id, task.id)).status).toBe("running")
      expect(interruptCalls).toBe(0)
      expect((await teams.listEvents(team.id)).map((event) => event.type))
        .toContain("execution.heartbeat_stale")
    } finally {
      stop()
    }
  })


  it("restarts Developer, Reviewer, and Coordinator immediately after terminal execution failures", async () => {
    const teams = createManager()
    async function createTeam(name: string) {
      const team = await teams.create({ name })
      await teams.addParticipant(team.id, {
        id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
        sessionID: `${name}_developer_session`,
      })
      await teams.addParticipant(team.id, {
        id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
      })
      await teams.addParticipant(team.id, {
        id: "coordinator", name: "Coordinator", role: "coordinator", soulPath: "agents/coordinator/soul.md",
      })
      await teams.setStatus(team.id, "running")
      return team
    }

    const developerTeam = await createTeam("Developer crash")
    const developerTask = await teams.createTask(developerTeam.id, {
      title: "Retry Developer", description: "Retry after a terminal failure.", assigneeID: "developer",
    })
    await teams.startTask(developerTeam.id, developerTask.id)

    const reviewerTeam = await createTeam("Reviewer crash")
    const reviewerTask = await teams.createTask(reviewerTeam.id, {
      title: "Retry Reviewer", description: "Retry the review stage.", assigneeID: "developer",
    })
    await teams.startTask(reviewerTeam.id, reviewerTask.id)
    await teams.submitTaskResult(reviewerTeam.id, reviewerTask.id, "Implementation evidence.")
    await teams.attachReviewSession(reviewerTeam.id, reviewerTask.id, "reviewer", "reviewer_session")

    const coordinatorTeam = await createTeam("Coordinator crash")
    const coordinatorTask = await teams.createTask(coordinatorTeam.id, {
      title: "Retry Coordinator", description: "Finish before coordination.", assigneeID: "developer",
    })
    await teams.startTask(coordinatorTeam.id, coordinatorTask.id)
    await teams.submitTaskResult(coordinatorTeam.id, coordinatorTask.id, "Implementation evidence.")
    await teams.reviewTask(coordinatorTeam.id, coordinatorTask.id, {
      reviewerID: "reviewer", approved: true,
    })
    await teams.attachCoordinatorSession(coordinatorTeam.id, "coordinator_session")

    let queue: ReturnType<typeof createEventQueue> | undefined
    const context = {
      event: {
        subscribe: ({ signal }: { signal: AbortSignal }) => {
          queue = createEventQueue(signal)
          return queue
        },
      },
      session: {
        get: async () => ({ time: { busy: 10, idle: 5 } }),
        context: async () => [],
      },
    } as unknown as Pick<Plugin.Context, "event" | "session">

    const taskRetries: string[] = []
    const reviewRetries: string[] = []
    const coordinatorRetries: string[] = []
    const participants = {
      startReadyTasks: async ({ teamID }: { teamID: string }) => {
        taskRetries.push(teamID)
        return []
      },
      executeReview: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        reviewRetries.push(taskID)
        await teams.attachReviewSession(teamID, taskID, "reviewer", "reviewer_session_restarted")
        return { sessionID: "reviewer_session_restarted", taskID }
      },
      executeCoordinator: async ({ teamID }: { teamID: string }) => {
        coordinatorRetries.push(teamID)
        await teams.attachCoordinatorSession(teamID, "coordinator_session_restarted")
        return { sessionID: "coordinator_session_restarted" }
      },
    } as unknown as ParticipantRuntime
    const stop = monitorParticipantSessions(context, teams, participants)
    for (let attempt = 0; attempt < 20 && !queue; attempt++) await Promise.resolve()
    expect(queue).toBeDefined()

    try {
      queue!.push({
        type: "session.execution.started", created: 1,
        data: { sessionID: "Developer crash_developer_session" },
      })
      queue!.push({
        type: "session.execution.failed", created: 2,
        data: { sessionID: "Developer crash_developer_session", error: { message: "Developer process crashed" } },
      })
      for (let attempt = 0; attempt < 100 && taskRetries.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      expect(taskRetries).toEqual([developerTeam.id])
      expect((await teams.getTask(developerTeam.id, developerTask.id)).status).toBe("failed")

      queue!.push({
        type: "session.execution.started", created: 3,
        data: { sessionID: "reviewer_session" },
      })
      queue!.push({
        type: "session.execution.interrupted", created: 4,
        data: { sessionID: "reviewer_session" },
      })
      for (let attempt = 0; attempt < 100 && reviewRetries.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      expect(reviewRetries).toEqual([reviewerTask.id])
      expect((await teams.getTask(reviewerTeam.id, reviewerTask.id)).reviewerSessionID)
        .toBe("reviewer_session_restarted")

      queue!.push({
        type: "session.execution.started", created: 5,
        data: { sessionID: "coordinator_session" },
      })
      queue!.push({
        type: "session.execution.failed", created: 6,
        data: { sessionID: "coordinator_session", error: { message: "Coordinator process crashed" } },
      })
      for (let attempt = 0; attempt < 100 && coordinatorRetries.length === 0; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 1))
      }
      expect(coordinatorRetries).toEqual([coordinatorTeam.id])
      expect((await teams.get(coordinatorTeam.id)).coordinatorSessionID)
        .toBe("coordinator_session_restarted")
      const eventTypes = (await teams.listEvents(reviewerTeam.id)).map((event) => event.type)
      expect(eventTypes).toContain("task.review_execution_restarted")
      expect((await teams.listEvents(coordinatorTeam.id)).map((event) => event.type))
        .toContain("team.coordinator_execution_restarted")
    } finally {
      stop()
    }
  })
})
