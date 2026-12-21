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
    queue!.push({
      type: "session.execution.succeeded",
      created: 4,
      data: { sessionID: "developer_session" },
    })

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
      expect((await teams.listEvents(team.id)).map((event) => event.type)).toContain("task.result_submitted")
    } finally {
      stop()
    }
  })
})
