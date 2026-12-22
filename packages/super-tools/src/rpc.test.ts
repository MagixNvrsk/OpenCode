import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { registerSuperToolsRpc } from "./rpc.js"
import { StateStore } from "./storage/state.js"
import { TeamManager } from "./team/manager.js"

function createHarness(sessionLookup: (sessionID: string) => Promise<{ time?: { busy?: number; idle?: number } }>) {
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
  const store = new StateStore(storage)
  const teams = new TeamManager(store)
  let methods: Record<string, (input: unknown) => Promise<unknown>> = {}
  const context = {
    rpc: {
      register: async (_definition: unknown, handlers: Record<string, (input: unknown) => Promise<unknown>>) => {
        methods = handlers
      },
    },
    session: { get: async ({ sessionID }: { sessionID: string }) => sessionLookup(sessionID) },
    worktree: {
      list: async () => [{ directory: "/repo/worktrees/developer" }],
    },
    location: { project: { id: "project_test" } },
  } as unknown as Plugin.Context

  return {
    teams,
    store,
    inspect: async (teamID: string) => {
      await registerSuperToolsRpc(context, teams, {} as never)
      return methods["team.inspect"]!({ teamID })
    },
  }
}

describe("team.inspect RPC integration", () => {
  it("returns the complete team, task, scheduling, audit, session, and worktree snapshot", async () => {
    const now = Date.now()
    const harness = createHarness(async (sessionID) => {
      if (sessionID === "developer_session") return { time: { busy: now, idle: now - 1 } }
      if (sessionID === "reviewer_session") throw new Error("Session not found (404)")
      if (sessionID === "coordinator_session") throw new Error("connection refused")
      return { time: { idle: now } }
    })
    const team = await harness.teams.create({
      name: "Inspection integration",
      worktreeIsolation: true,
      executionTimeoutMs: 60_000,
      heartbeatTimeoutMs: 10_000,
    })
    await harness.teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer",
      soulPath: "agents/developer/soul.md", sessionID: "developer_session",
      worktreeDirectory: "/repo/worktrees/developer",
    })
    await harness.teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer",
    soulPath: "agents/reviewer/soul.md",
    })
    await harness.teams.addParticipant(team.id, {
      id: "coordinator", name: "Coordinator", role: "coordinator",
      soulPath: "agents/coordinator/soul.md",
    })
    const active = await harness.teams.createTask(team.id, {
      title: "Active implementation", description: "Inspect Developer execution.", assigneeID: "developer",
    })
    const review = await harness.teams.createTask(team.id, {
      title: "Review implementation", description: "Inspect Reviewer session.",
    })
    await harness.teams.startTeam(team.id)
    await harness.teams.startTask(team.id, active.id)
    await harness.teams.startTask(team.id, review.id)
    await harness.teams.submitTaskResult(team.id, review.id, "Implementation evidence")
    await harness.teams.attachReviewSession(team.id, review.id, "reviewer", "reviewer_session")
    await harness.teams.attachCoordinatorSession(team.id, "coordinator_session")
    await harness.teams.recordEvent(team.id, "team.execution_failed", { reason: "worker process exited" })
    await harness.teams.attachParticipantWorktree(team.id, "developer", "/repo/worktrees/developer")

    const result = await harness.inspect(team.id) as {
      team: { id: string; status: string }
      tasks: Array<{ id: string; status: string }>
      checkedAt: number
      stopReasons: Array<{ type: string; detail?: string }>
      scheduling: { teamID: string; diagnostics: unknown[] }
      sessions: Array<{
        sessionID: string; owner: string; state: string; executionStage?: string
        executionHealth?: string; detail?: string
      }>
      worktrees: Array<{ participant: string; state: string; directory?: string }>
    }

    expect(result.team).toMatchObject({ id: team.id, status: "running" })
    expect(result.tasks.map((task) => task.id)).toEqual(expect.arrayContaining([active.id, review.id]))
    expect(result.checkedAt).toBeGreaterThan(0)
    expect(result.stopReasons).toContainEqual(expect.objectContaining({
      type: "team.execution_failed", detail: "worker process exited",
    }))
    expect(result.scheduling.teamID).toBe(team.id)
    expect(result.scheduling.diagnostics).toEqual(expect.any(Array))
    expect(result.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sessionID: "developer_session", owner: "Developer", state: "active",
        executionStage: "developer", executionHealth: "healthy",
      }),
      expect.objectContaining({
        sessionID: "reviewer_session", owner: "Review implementation", state: "missing",
        executionStage: "reviewer",
      }),
      expect.objectContaining({
        sessionID: "coordinator_session", owner: "Coordinator", state: "unavailable",
        detail: "connection refused",
      }),
    ]))
    expect(result.worktrees).toContainEqual(expect.objectContaining({
      participant: "Developer", state: "present", directory: "/repo/worktrees/developer",
    }))
    expect(result.worktrees).toContainEqual(expect.objectContaining({
      participant: "Reviewer", state: "not_applicable",
    }))
    expect(result.worktrees).toContainEqual(expect.objectContaining({
      participant: "Coordinator", state: "not_applicable",
    }))
  })

  it("reports pending session reservations and disabled worktree isolation", async () => {
    const harness = createHarness(async () => ({ time: { idle: Date.now() } }))
    const team = await harness.teams.create({ name: "Pending reservations" })
    await harness.teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    const current = await harness.teams.get(team.id)
    const updated = {
      ...current,
      participants: current.participants.map((participant) => ({
        ...participant, pendingSessionID: "pending_developer_session",
      })),
      pendingCoordinatorSessionID: "pending_coordinator_session",
    }
    // Persist reservation-shaped state exactly as it exists during interrupted session creation.
    await harness.store.saveTeam(updated)

    const result = await harness.inspect(team.id) as {
      sessions: Array<{ sessionID: string; reservation?: string }>
      worktrees: Array<{ participant: string; state: string }>
    }
    expect(result.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({ sessionID: "pending_developer_session", reservation: "pending" }),
      expect.objectContaining({ sessionID: "pending_coordinator_session", reservation: "pending" }),
    ]))
    expect(result.worktrees).toEqual([
      expect.objectContaining({ participant: "Developer", state: "disabled" }),
    ])
  })
  it("reports stale heartbeat and execution timeout in the full inspection response", async () => {
    const harness = createHarness(async () => ({
      time: { busy: Date.now(), idle: Date.now() - 1 },
    }))
    const team = await harness.teams.create({
      name: "Execution health inspection",
      heartbeatTimeoutMs: 1_000,
      executionTimeoutMs: 3_000,
    })
    await harness.teams.addParticipant(team.id, {
      id: "stale-worker", name: "Stale worker", role: "developer",
      soulPath: "agents/developer/soul.md", sessionID: "stale_session",
    })
    await harness.teams.addParticipant(team.id, {
      id: "timed-out-worker", name: "Timed out worker", role: "developer",
      soulPath: "agents/developer/soul.md", sessionID: "timeout_session",
    })
    const staleTask = await harness.teams.createTask(team.id, {
      title: "Stale heartbeat", description: "Heartbeat is old but execution is within its timeout.",
      assigneeID: "stale-worker",
    })
    const timeoutTask = await harness.teams.createTask(team.id, {
      title: "Execution timeout", description: "Execution exceeded its timeout despite a recent heartbeat.",
      assigneeID: "timed-out-worker",
    })
    await harness.teams.startTeam(team.id)
    await harness.teams.startTask(team.id, staleTask.id)
    await harness.teams.startTask(team.id, timeoutTask.id)

    const checkedAt = Date.now()
    const currentStaleTask = await harness.store.getTask(team.id, staleTask.id)
    const currentTimeoutTask = await harness.store.getTask(team.id, timeoutTask.id)
    expect(currentStaleTask).toBeDefined()
    expect(currentTimeoutTask).toBeDefined()
    await harness.store.saveTask({
      ...currentStaleTask!, startedAt: checkedAt - 1_500,
      heartbeatAt: checkedAt - 1_200, updatedAt: checkedAt,
    })
    await harness.store.saveTask({
      ...currentTimeoutTask!, startedAt: checkedAt - 4_000,
      heartbeatAt: checkedAt - 100, updatedAt: checkedAt,
    })

    const result = await harness.inspect(team.id) as {
      sessions: Array<{ sessionID: string; executionHealth?: string; state: string }>
    }
    expect(result.sessions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sessionID: "stale_session", state: "active", executionHealth: "heartbeat_stale",
      }),
      expect.objectContaining({
        sessionID: "timeout_session", state: "active", executionHealth: "timed_out",
      }),
    ]))
  })

})
