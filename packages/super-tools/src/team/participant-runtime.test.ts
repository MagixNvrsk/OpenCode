import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { StateStore } from "../storage/state.js"
import { TeamManager } from "./manager.js"
import { ParticipantRuntime } from "./participant-runtime.js"

function createSharedStorage(beforeGet?: (key: string) => Promise<void>) {
  const values = new Map<string, unknown>()
  const storage = {
    get: async (key: string) => {
      await beforeGet?.(key)
      return values.get(key)
    },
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

  return storage
}

function createManager(storage = createSharedStorage()) {
  return new TeamManager(new StateStore(storage))
}

describe("ParticipantRuntime", () => {
  it("schedules independent ready tasks in parallel and waits for dependencies", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Dependency scheduler" })
    await teams.addParticipant(team.id, {
      id: "developer_a", name: "Developer A", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "developer_b", name: "Developer B", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const first = await teams.createTask(team.id, {
      title: "First", description: "Independent task.", assigneeID: "developer_a",
    })
    const second = await teams.createTask(team.id, {
      title: "Second", description: "Independent task.", assigneeID: "developer_b",
    })
    const dependent = await teams.createTask(team.id, {
      title: "Dependent", description: "Wait for first.", assigneeID: "developer_a", dependsOn: [first.id],
    })
    await teams.startTeam(team.id)
    const prompts: Array<{ sessionID: string; id?: string }> = []
    let nextSession = 0
    const context = {
      session: {
        create: async () => ({ id: `session_${++nextSession}` }),
        update: async () => {},
        prompt: async (input: { sessionID: string; id?: string }) => { prompts.push(input) },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const started = await runtime.startReadyTasks({ teamID: team.id })
    expect(new Set(started)).toEqual(new Set([first.id, second.id]))
    expect(prompts).toHaveLength(2)
    expect(prompts.every((prompt) => prompt.id?.startsWith("msg_"))).toBe(true)
    expect((await teams.getTask(team.id, first.id)).dispatchMessageID).toBe(prompts[0].id)
    expect((await teams.getTask(team.id, second.id)).dispatchMessageID).toBe(prompts[1].id)
    expect((await teams.getTask(team.id, dependent.id)).status).toBe("pending")
    expect((await teams.listTasks(team.id)).filter((task) => task.status === "running")).toHaveLength(2)
  })

  it("creates a stable participant Git Worktree and opens the session inside it", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Worktree isolation", worktreeIsolation: true })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const createdDirectories: string[] = []
    const sessionLocations: string[] = []
    const context = {
      location: { project: { id: "project_123", canonical: "C:/projects/opencode" } },
      worktree: {
        list: async () => [],
        create: async (input: { directory: string }) => {
          createdDirectories.push(input.directory)
          return { directory: input.directory }
        },
        remove: async () => {},
      },
      session: {
        create: async (input: { location?: { directory: string } }) => {
          sessionLocations.push(input.location?.directory ?? "")
          return { id: "isolated_developer_session" }
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const sessionID = await runtime.openSession({ teamID: team.id, participantID: "developer" })
    const participant = (await teams.get(team.id)).participants[0]
    expect(sessionID).toBe("isolated_developer_session")
    expect(createdDirectories).toHaveLength(1)
    expect(sessionLocations).toEqual(createdDirectories)
    expect(participant?.worktreeDirectory).toBe(createdDirectories[0])
  })

  it("removes participant worktrees only after execution stops and preserves dirty worktrees by default", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Worktree cleanup", worktreeIsolation: true })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachParticipantWorktree(team.id, "developer", "C:/worktrees/developer")
    const removals: Array<{ projectID: string; directory: string; force: boolean }> = []
    const context = {
      location: { project: { id: "project_123", canonical: "C:/projects/opencode" } },
      worktree: {
        list: async () => [{ directory: "C:/worktrees/developer" }],
        remove: async (input: { projectID: string; directory: string; force: boolean }) => { removals.push(input) },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.cleanupTeamWorktrees(team.id)
    expect(removals).toEqual([{ projectID: "project_123", directory: "C:/worktrees/developer", force: false }])
    expect((await teams.get(team.id)).participants[0]?.worktreeDirectory).toBeUndefined()
  })

  it("clears a stale worktree reference when a previous removal already succeeded", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Worktree cleanup recovery", worktreeIsolation: true })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachParticipantWorktree(team.id, "developer", "C:/worktrees/already-removed")
    let removeCalls = 0
    const context = {
      location: { project: { id: "project_123", canonical: "C:/projects/opencode" } },
      worktree: {
        list: async () => [],
        remove: async () => { removeCalls++ },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.cleanupTeamWorktrees(team.id)).resolves.toEqual([])
    expect(removeCalls).toBe(0)
    expect((await teams.get(team.id)).participants[0]?.worktreeDirectory).toBeUndefined()
  })

  it("passes explicit force through cleanup and removes each registered worktree once", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Forced worktree cleanup", worktreeIsolation: true })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachParticipantWorktree(team.id, "developer", "C:/worktrees/forced")
    const removals: Array<{ projectID: string; directory: string; force: boolean }> = []
    const context = {
      location: { project: { id: "project_123", canonical: "C:/projects/opencode" } },
      worktree: {
        list: async () => [{ directory: "C:/worktrees/forced" }],
        remove: async (input: { projectID: string; directory: string; force: boolean }) => { removals.push(input) },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.cleanupTeamWorktrees(team.id, true)
    expect(removals).toEqual([{ projectID: "project_123", directory: "C:/worktrees/forced", force: true }])
    expect((await teams.get(team.id)).participants.every((item) => !item.worktreeDirectory)).toBe(true)
  })

  it("prevents two participants from sharing one worktree directory", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Unique participant worktrees", worktreeIsolation: true })
    for (const id of ["developer_a", "developer_b"]) {
      await teams.addParticipant(team.id, {
        id, name: id, role: "developer", soulPath: "agents/developer/soul.md",
      })
    }
    await teams.attachParticipantWorktree(team.id, "developer_a", "C:/worktrees/unique")

    await expect(teams.attachParticipantWorktree(team.id, "developer_b", "C:/worktrees/unique"))
      .rejects.toThrow("Worktree directory is already assigned to another participant")
    expect((await teams.get(team.id)).participants[1]?.worktreeDirectory).toBeUndefined()
  })

  it("refuses worktree cleanup while a team is running", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Active worktree cleanup", worktreeIsolation: true })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachParticipantWorktree(team.id, "developer", "C:/worktrees/active")
    await teams.createTask(team.id, { title: "Keep team active", description: "Exercise cleanup guard." })
    await teams.startTeam(team.id)
    let listCalls = 0
    const context = {
      location: { project: { id: "project_123", canonical: "C:/projects/opencode" } },
      worktree: {
        list: async () => { listCalls++; return [{ directory: "C:/worktrees/active" }] },
        remove: async () => {},
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.cleanupTeamWorktrees(team.id)).rejects.toThrow("Cannot clean worktrees while the team is running")
    expect(listCalls).toBe(0)
    expect((await teams.get(team.id)).participants[0]?.worktreeDirectory).toBe("C:/worktrees/active")
  })

  it("schedules a dependent task after its prerequisite is approved", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Dependency release" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    const first = await teams.createTask(team.id, {
      title: "Prerequisite", description: "Complete this first.", assigneeID: "developer",
    })
    const second = await teams.createTask(team.id, {
      title: "Dependent", description: "Run after prerequisite.", assigneeID: "developer", dependsOn: [first.id],
    })
    await teams.startTeam(team.id)
    await teams.startTask(team.id, first.id)
    await teams.submitTaskResult(team.id, first.id, "Prerequisite result")
    await teams.reviewTask(team.id, first.id, { reviewerID: "reviewer", approved: true })

    let nextSession = 0
    const prompts: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `session_${++nextSession}` }),
        update: async () => {},
        prompt: async ({ sessionID }: { sessionID: string }) => { prompts.push(sessionID) },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)
    const started = await runtime.startReadyTasks({ teamID: team.id })

    expect(started).toEqual([second.id])
    expect((await teams.getTask(team.id, second.id)).status).toBe("running")
    expect(prompts).toHaveLength(1)
  })

  it("coalesces concurrent session creation for the same participant", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent participant session" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })

    let createCalls = 0
    let releaseCreate!: () => void
    let markCreateStarted!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const createStarted = new Promise<void>((resolve) => { markCreateStarted = resolve })
    const context = {
      session: {
        create: async () => {
          createCalls++
          markCreateStarted()
          await createGate
          return { id: "shared_developer_session" }
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const first = runtime.openSession({ teamID: team.id, participantID: "developer" })
    await createStarted
    const second = runtime.openSession({ teamID: team.id, participantID: "developer" })
    releaseCreate()
    const [firstSession, secondSession] = await Promise.all([first, second])

    expect(firstSession).toBe("shared_developer_session")
    expect(secondSession).toBe(firstSession)
    expect(createCalls).toBe(1)
    expect((await teams.get(team.id)).participants.find((item) => item.id === "developer")?.sessionID)
      .toBe("shared_developer_session")
  })

  it("reuses a reserved session ID when create succeeds but its response is lost", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Ambiguous session creation" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })

    const created = new Map<string, { id: string }>()
    const requestedIDs: string[] = []
    let loseFirstResponse = true
    const context = {
      session: {
        create: async (input: { id?: string }) => {
          const id = input.id!
          requestedIDs.push(id)
          const existing = created.get(id)
          if (existing) return existing
          const session = { id }
          created.set(id, session)
          if (loseFirstResponse) {
            loseFirstResponse = false
            throw new Error("Connection lost after session creation was committed")
          }
          return session
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          const session = created.get(sessionID)
          if (!session) throw new Error("Session not found")
          return session
        },
      },
    } as unknown as Plugin.Context

    const firstRuntime = new ParticipantRuntime(context, teams)
    await expect(firstRuntime.openSession({ teamID: team.id, participantID: "developer" }))
      .rejects.toThrow("Connection lost after session creation was committed")

    const pending = (await teams.get(team.id)).participants.find((item) => item.id === "developer")
    expect(pending?.sessionID).toBeUndefined()
    expect(pending?.pendingSessionID).toMatch(/^ses_/)
    expect(created.size).toBe(1)

    // A new runtime models a process restart. The persisted reservation is reused.
    const restartedRuntime = new ParticipantRuntime(context, teams)
    const recoveredID = await restartedRuntime.openSession({ teamID: team.id, participantID: "developer" })

    expect(requestedIDs).toHaveLength(2)
    expect(requestedIDs[1]).toBe(requestedIDs[0])
    expect(recoveredID).toBe(requestedIDs[0])
    expect(created.size).toBe(1)
    const recovered = (await teams.get(team.id)).participants.find((item) => item.id === "developer")
    expect(recovered?.sessionID).toBe(recoveredID)
    expect(recovered?.pendingSessionID).toBeUndefined()
  })

  it("replaces a persisted participant session that no longer exists", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Missing participant session" })
    await teams.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
      sessionID: "deleted_developer_session",
    })

    const lookups: string[] = []
    let createCalls = 0
    const context = {
      session: {
        get: async ({ sessionID }: { sessionID: string }) => {
          lookups.push(sessionID)
          throw new Error("Session not found")
        },
        create: async () => {
          createCalls++
          return { id: "replacement_developer_session" }
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const sessionID = await runtime.openSession({ teamID: team.id, participantID: "developer" })

    expect(sessionID).toBe("replacement_developer_session")
    expect(lookups).toEqual(["deleted_developer_session"])
    expect(createCalls).toBe(1)
    expect((await teams.get(team.id)).participants.find((item) => item.id === "developer")?.sessionID)
      .toBe("replacement_developer_session")
    expect((await teams.listEvents(team.id)).map((event) => event.type))
      .toContain("participant.session_invalidated")
  })

  it("does not discard a participant session after a transient lookup failure", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Transient participant lookup" })
    await teams.addParticipant(team.id, {
      id: "developer",
      name: "Developer",
      role: "developer",
      soulPath: "agents/developer/soul.md",
      sessionID: "temporarily_unavailable_session",
    })

    let createCalls = 0
    const context = {
      session: {
        get: async () => { throw new Error("Temporary storage unavailable") },
        create: async () => {
          createCalls++
          return { id: "unexpected_replacement_session" }
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.openSession({ teamID: team.id, participantID: "developer" }))
      .rejects.toThrow("Temporary storage unavailable")

    expect(createCalls).toBe(0)
    expect((await teams.get(team.id)).participants.find((item) => item.id === "developer")?.sessionID)
      .toBe("temporarily_unavailable_session")
    expect((await teams.listEvents(team.id)).map((event) => event.type))
      .not.toContain("participant.session_invalidated")
  })

  it("coalesces concurrent Developer task starts into one session and prompt", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent Developer task start" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Single execution", description: "Must only be dispatched once.", assigneeID: "developer",
    })

    let createCalls = 0
    let promptCalls = 0
    let releaseCreate!: () => void
    let markCreateStarted!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const createStarted = new Promise<void>((resolve) => { markCreateStarted = resolve })
    const context = {
      session: {
        create: async () => {
          createCalls++
          markCreateStarted()
          await createGate
          return { id: "developer_session" }
        },
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const first = runtime.executeTask({
      teamID: team.id, taskID: task.id, instructions: "Follow the role.",
    })
    await createStarted
    const second = runtime.executeTask({
      teamID: team.id, taskID: task.id, instructions: "Follow the role.",
    })
    releaseCreate()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(firstResult).toEqual({ sessionID: "developer_session", taskID: task.id })
    expect(secondResult).toEqual(firstResult)
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(1)
    expect((await teams.getTask(team.id, task.id)).status).toBe("running")
  })

  it("reuses a reserved Reviewer session ID after an ambiguous create response", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer ambiguous creation" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Reviewable task", description: "Review this result.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")

    const created = new Map<string, { id: string }>()
    const requestedIDs: string[] = []
    let loseFirstResponse = true
    let promptCalls = 0
    const context = {
      session: {
        create: async (input: { id?: string }) => {
          const id = input.id!
          requestedIDs.push(id)
          const existing = created.get(id)
          if (existing) return existing
          const session = { id }
          created.set(id, session)
          if (loseFirstResponse) {
            loseFirstResponse = false
            throw new Error("Connection lost after Reviewer session creation")
          }
          return session
        },
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context

    await expect(new ParticipantRuntime(context, teams).executeReview({
      teamID: team.id, taskID: task.id,
    })).rejects.toThrow("Connection lost after Reviewer session creation")

    const pending = await teams.getTask(team.id, task.id)
    expect(pending.reviewerSessionID).toBeUndefined()
    expect(pending.pendingReviewerSessionID).toMatch(/^ses_/)
    expect(pending.reviewerMessageID).toMatch(/^msg_/)

    const recovered = await new ParticipantRuntime(context, teams).executeReview({
      teamID: team.id, taskID: task.id,
    })
    expect(requestedIDs).toHaveLength(2)
    expect(requestedIDs[1]).toBe(requestedIDs[0])
    expect(recovered.sessionID).toBe(requestedIDs[0])
    expect(created.size).toBe(1)
    expect(promptCalls).toBe(1)
    expect((await teams.getTask(team.id, task.id)).pendingReviewerSessionID).toBeUndefined()
  })

  it("coalesces concurrent Reviewer starts into one session and prompt", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent Reviewer start" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Reviewable task", description: "Review this result.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")

    let createCalls = 0
    let promptCalls = 0
    let releaseCreate!: () => void
    let markCreateStarted!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const createStarted = new Promise<void>((resolve) => { markCreateStarted = resolve })
    const context = {
      session: {
        create: async () => {
          createCalls++
          markCreateStarted()
          await createGate
          return { id: "reviewer_session" }
        },
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const first = runtime.executeReview({ teamID: team.id, taskID: task.id })
    await createStarted
    const second = runtime.executeReview({ teamID: team.id, taskID: task.id })
    releaseCreate()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(firstResult).toEqual({ sessionID: "reviewer_session", taskID: task.id })
    expect(secondResult).toEqual(firstResult)
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(1)
    expect(await teams.getTask(team.id, task.id)).toMatchObject({
      reviewerID: "reviewer",
      reviewerSessionID: "reviewer_session",
    })
  })

  it("reuses a reserved Coordinator session ID after an ambiguous create response", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Coordinator ambiguous creation" })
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
      title: "Approved task", description: "Ready for final synthesis.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Verified implementation.")
    await teams.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })

    const created = new Map<string, { id: string }>()
    const requestedIDs: string[] = []
    let loseFirstResponse = true
    let promptCalls = 0
    const context = {
      session: {
        create: async (input: { id?: string }) => {
          const id = input.id!
          requestedIDs.push(id)
          const existing = created.get(id)
          if (existing) return existing
          const session = { id }
          created.set(id, session)
          if (loseFirstResponse) {
            loseFirstResponse = false
            throw new Error("Connection lost after Coordinator session creation")
          }
          return session
        },
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context

    await expect(new ParticipantRuntime(context, teams).executeCoordinator({
      teamID: team.id,
    })).rejects.toThrow("Connection lost after Coordinator session creation")

    const pending = await teams.get(team.id)
    expect(pending.coordinatorSessionID).toBeUndefined()
    expect(pending.pendingCoordinatorSessionID).toMatch(/^ses_/)
    expect(pending.coordinatorMessageID).toMatch(/^msg_/)

    const recovered = await new ParticipantRuntime(context, teams).executeCoordinator({
      teamID: team.id,
    })
    expect(requestedIDs).toHaveLength(2)
    expect(requestedIDs[1]).toBe(requestedIDs[0])
    expect(recovered.sessionID).toBe(requestedIDs[0])
    expect(created.size).toBe(1)
    expect(promptCalls).toBe(1)
    expect((await teams.get(team.id)).pendingCoordinatorSessionID).toBeUndefined()
  })

  it("coalesces concurrent Coordinator starts into one session and prompt", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent Coordinator start" })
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
      title: "Approved task", description: "Ready for final synthesis.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Verified implementation.")
    await teams.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })

    let createCalls = 0
    let promptCalls = 0
    let releaseCreate!: () => void
    let markCreateStarted!: () => void
    const createGate = new Promise<void>((resolve) => { releaseCreate = resolve })
    const createStarted = new Promise<void>((resolve) => { markCreateStarted = resolve })
    const context = {
      session: {
        create: async () => {
          createCalls++
          markCreateStarted()
          await createGate
          return { id: "coordinator_session" }
        },
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const first = runtime.executeCoordinator({ teamID: team.id })
    await createStarted
    const second = runtime.executeCoordinator({ teamID: team.id })
    releaseCreate()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(firstResult).toEqual({ sessionID: "coordinator_session" })
    expect(secondResult).toEqual(firstResult)
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(1)
    expect((await teams.get(team.id)).coordinatorSessionID).toBe("coordinator_session")
  })

  it("coalesces concurrent cancellation requests into one interrupt pass", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Concurrent cancellation" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "developer_session")
    const task = await teams.createTask(team.id, {
      title: "Active task", description: "Cancel exactly once.", assigneeID: "developer",
    })
    await teams.startTeam(team.id)
    await teams.startTask(team.id, task.id)

    let interruptCalls = 0
    let releaseInterrupt!: () => void
    let markInterruptStarted!: () => void
    const interruptGate = new Promise<void>((resolve) => { releaseInterrupt = resolve })
    const interruptStarted = new Promise<void>((resolve) => { markInterruptStarted = resolve })
    const context = {
      session: {
        interrupt: async () => {
          interruptCalls++
          markInterruptStarted()
          await interruptGate
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const first = runtime.cancelTeam(team.id)
    await interruptStarted
    expect(interruptCalls).toBe(1)

    const second = runtime.cancelTeam(team.id)
    releaseInterrupt()
    const [firstResult, secondResult] = await Promise.all([first, second])

    expect(secondResult).toEqual(firstResult)
    expect(firstResult).toEqual({ interruptedSessions: 1, failedTasks: 1 })
    expect(interruptCalls).toBe(1)
    expect((await teams.getTask(team.id, task.id)).status).toBe("failed")
    expect((await teams.get(team.id)).status).toBe("cancelled")
  })

  it("serializes a task start with cancellation and interrupts the task that won the race", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Start versus cancellation" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.attachSession(team.id, "developer", "developer_session")
    const task = await teams.createTask(team.id, {
      title: "Racing task", description: "Start while cancellation is requested.", assigneeID: "developer",
    })
    await teams.startTeam(team.id)

    const originalGetTask = teams.getTask.bind(teams)
    let releaseStart!: () => void
    let markStartEntered!: () => void
    let blocked = false
    const startGate = new Promise<void>((resolve) => { releaseStart = resolve })
    const startEntered = new Promise<void>((resolve) => { markStartEntered = resolve })
    teams.getTask = async (teamID: string, taskID: string) => {
      if (taskID === task.id && !blocked) {
        blocked = true
        markStartEntered()
        await startGate
      }
      return originalGetTask(teamID, taskID)
    }

    const interrupted: string[] = []
    const context = {
      session: {
        interrupt: async ({ sessionID }: { sessionID: string }) => { interrupted.push(sessionID) },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const starting = teams.startTask(team.id, task.id)
    await startEntered
    const cancelling = runtime.cancelTeam(team.id)
    releaseStart()

    await starting
    const result = await cancelling

    expect(result).toEqual({ interruptedSessions: 1, failedTasks: 1 })
    expect(interrupted).toEqual(["developer_session"])
    expect((await teams.getTask(team.id, task.id)).status).toBe("failed")
    expect((await teams.get(team.id)).status).toBe("cancelled")
  })

  it("does not dispatch a participant prompt after cancellation", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "No late prompt" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    let promptCalls = 0
    const context = {
      session: {
        interrupt: async () => {},
        update: async () => {},
        prompt: async () => { promptCalls++ },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.cancelTeam(team.id)
    await expect(runtime.sendTask({
      teamID: team.id,
      participantID: "developer",
      sessionID: "late_session",
      instructions: "Follow the role.",
      task: "Do not run after cancellation.",
    })).rejects.toThrow("Cannot dispatch prompts while team is cancelled")
    expect(promptCalls).toBe(0)
  })

  it("revokes team work before interrupting Developer, Reviewer, and Coordinator sessions", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Cancellation propagation" })
    await teams.addParticipant(team.id, {
      id: "developer_a",
      name: "Developer A",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "developer_b",
      name: "Developer B",
      role: "developer",
      soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer",
      name: "Reviewer",
      role: "reviewer",
      soulPath: "agents/reviewer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "coordinator",
      name: "Coordinator",
      role: "coordinator",
      soulPath: "agents/coordinator/soul.md",
    })
    await teams.attachSession(team.id, "developer_a", "developer_session_a")
    await teams.attachSession(team.id, "developer_b", "developer_session_b")
    await teams.setStatus(team.id, "running")

    const running = await teams.createTask(team.id, {
      title: "Active implementation",
      description: "Still running.",
      assigneeID: "developer_a",
    })
    await teams.startTask(team.id, running.id)

    const reviewing = await teams.createTask(team.id, {
      title: "Submitted implementation",
      description: "Waiting for review.",
      assigneeID: "developer_b",
    })
    await teams.startTask(team.id, reviewing.id)
    await teams.submitTaskResult(team.id, reviewing.id, "Implementation evidence")
    await teams.attachReviewSession(team.id, reviewing.id, "reviewer", "reviewer_session")
    await teams.attachCoordinatorSession(team.id, "coordinator_session")

    const interrupted: string[] = []
    const context = {
      session: {
        interrupt: async ({ sessionID }: { sessionID: string }) => {
          expect((await teams.get(team.id)).status).toBe("cancelled")
          interrupted.push(sessionID)
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    const result = await runtime.cancelTeam(team.id)

    expect(new Set(interrupted)).toEqual(new Set([
      "developer_session_a",
      "reviewer_session",
      "coordinator_session",
    ]))
    expect(result).toEqual({ interruptedSessions: 3, failedTasks: 1 })
    expect((await teams.getTask(team.id, running.id)).status).toBe("failed")
    expect((await teams.getTask(team.id, reviewing.id)).status).toBe("review")
    expect((await teams.get(team.id)).status).toBe("cancelled")
  })

  it("creates Reviewer sessions with an explicit read-only OpenCode permission policy", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer permission boundary" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Permission review", description: "Inspect implementation evidence.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")

    let createInput: { permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }> } | undefined
    const context = {
      session: {
        create: async (input: typeof createInput) => {
          createInput = input
          return { id: "reviewer_read_only_session" }
        },
        update: async () => {},
        prompt: async () => {},
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.executeReview({ teamID: team.id, taskID: task.id })

    const permissions = createInput?.permissions
    expect(permissions).toBeDefined()
    expect(permissions?.[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
    expect(permissions?.slice(1)).toEqual([
      { action: "read", resource: "*", effect: "allow" },
      { action: "glob", resource: "*", effect: "allow" },
      { action: "grep", resource: "*", effect: "allow" },
    ])

    // OpenCode evaluates the last matching session rule; the catch-all deny
    // therefore blocks every capability not explicitly listed above.
    const effect = (action: string) =>
      permissions?.findLast((rule) => rule.action === "*" || rule.action === action)?.effect ?? "ask"
    expect(effect("read")).toBe("allow")
    expect(effect("glob")).toBe("allow")
    expect(effect("grep")).toBe("allow")
    expect(effect("skill")).toBe("deny")
    expect(effect("external_directory")).toBe("deny")
    expect(effect("edit")).toBe("deny")
    expect(effect("write")).toBe("deny")
    expect(effect("patch")).toBe("deny")
    expect(effect("bash")).toBe("deny")
    expect(effect("subagent")).toBe("deny")
    expect(effect("webfetch")).toBe("deny")
  })

  it("reapplies read-only permissions before reusing a persisted Reviewer session", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Legacy Reviewer permissions" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Existing review", description: "Reuse a session created before permission enforcement.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
    await teams.attachReviewSession(team.id, task.id, "reviewer", "legacy_reviewer_session", "legacy_reviewer_message")

    let createCalls = 0
    let updateInput: { sessionID: string; permissions?: Array<{ action: string; resource: string; effect: "allow" | "deny" | "ask" }> } | undefined
    const context = {
      session: {
        create: async () => { createCalls++; return { id: "unexpected_new_session" } },
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
        update: async (input: typeof updateInput) => { updateInput = input },
        prompt: async () => {},
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.executeReview({ teamID: team.id, taskID: task.id })

    expect(createCalls).toBe(0)
    expect(updateInput?.sessionID).toBe("legacy_reviewer_session")
    expect(updateInput?.permissions?.[0]).toEqual({ action: "*", resource: "*", effect: "deny" })
    expect(updateInput?.permissions?.slice(1)).toEqual([
      { action: "read", resource: "*", effect: "allow" },
      { action: "glob", resource: "*", effect: "allow" },
      { action: "grep", resource: "*", effect: "allow" },
    ])
  })

  it("reuses the same Reviewer session and message ID after an ambiguous prompt failure", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer ambiguous delivery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Reviewable task", description: "Review this result.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
    let createCalls = 0
    let promptCalls = 0
    const promptIDs: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `reviewer_session_${++createCalls}` }),
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
        update: async () => {},
        prompt: async ({ id }: { id?: string }) => {
          promptCalls++
          promptIDs.push(id ?? "")
          if (promptCalls === 1) throw new Error("Connection lost after prompt acceptance")
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.executeReview({ teamID: team.id, taskID: task.id }))
      .rejects.toThrow("Connection lost")
    const persisted = await teams.getTask(team.id, task.id)
    expect(persisted.reviewerSessionID).toBe("reviewer_session_1")
    expect(persisted.reviewerMessageID).toMatch(/^msg_/)

    await runtime.executeReview({ teamID: team.id, taskID: task.id })
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(2)
    expect(promptIDs[1]).toBe(promptIDs[0])
    expect((await teams.getTask(team.id, task.id)).reviewerSessionID).toBe("reviewer_session_1")
  })

  it("rotates Reviewer session and message ID only after the old session is confirmed missing", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Reviewer confirmed failure" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.addParticipant(team.id, {
      id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Reviewable task", description: "Review this result.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
    let createCalls = 0
    let promptCalls = 0
    const promptIDs: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `reviewer_session_${++createCalls}` }),
        get: async () => { throw new Error("Session not found") },
        update: async () => {},
        prompt: async ({ id }: { id?: string }) => { promptCalls++; promptIDs.push(id ?? "") },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.executeReview({ teamID: team.id, taskID: task.id })).resolves.toMatchObject({
      sessionID: "reviewer_session_1",
    })
    const firstID = (await teams.getTask(team.id, task.id)).reviewerMessageID
    await runtime.executeReview({ teamID: team.id, taskID: task.id })
    const second = await teams.getTask(team.id, task.id)
    expect(createCalls).toBe(2)
    expect(promptCalls).toBe(2)
    expect(second.reviewerSessionID).toBe("reviewer_session_2")
    expect(second.reviewerSessionGeneration).toBe(1)
    expect(second.reviewerMessageID).not.toBe(firstID)
    expect(promptIDs[1]).toBe(second.reviewerMessageID ?? "")
  })

  it("reuses the same Coordinator session and message ID after an ambiguous prompt failure", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Coordinator ambiguous delivery" })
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
      title: "Approved task", description: "Ready for synthesis.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Verified implementation.")
    await teams.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })
    let createCalls = 0
    let promptCalls = 0
    const promptIDs: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `coordinator_session_${++createCalls}` }),
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
        update: async () => {},
        prompt: async ({ id }: { id?: string }) => {
          promptCalls++
          promptIDs.push(id ?? "")
          if (promptCalls === 1) throw new Error("Connection lost after prompt acceptance")
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.executeCoordinator({ teamID: team.id })).rejects.toThrow("Connection lost")
    const persisted = await teams.get(team.id)
    expect(persisted.coordinatorSessionID).toBe("coordinator_session_1")
    expect(persisted.coordinatorMessageID).toMatch(/^msg_/)

    await runtime.executeCoordinator({ teamID: team.id })
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(2)
    expect(promptIDs[1]).toBe(promptIDs[0])
    expect((await teams.get(team.id)).coordinatorSessionID).toBe("coordinator_session_1")
  })

  it("rotates Coordinator session and message ID only after the old session is confirmed missing", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Coordinator confirmed failure" })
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
      title: "Approved task", description: "Ready for synthesis.", assigneeID: "developer",
    })
    await teams.startTask(team.id, task.id)
    await teams.submitTaskResult(team.id, task.id, "Verified implementation.")
    await teams.reviewTask(team.id, task.id, { reviewerID: "reviewer", approved: true })
    let createCalls = 0
    let promptCalls = 0
    const promptIDs: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `coordinator_session_${++createCalls}` }),
        get: async () => { throw new Error("Session not found") },
        update: async () => {},
        prompt: async ({ id }: { id?: string }) => { promptCalls++; promptIDs.push(id ?? "") },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await runtime.executeCoordinator({ teamID: team.id })
    const firstID = (await teams.get(team.id)).coordinatorMessageID
    await runtime.executeCoordinator({ teamID: team.id })
    const second = await teams.get(team.id)
    expect(createCalls).toBe(2)
    expect(promptCalls).toBe(2)
    expect(second.coordinatorSessionID).toBe("coordinator_session_2")
    expect(second.coordinatorSessionGeneration).toBe(1)
    expect(second.coordinatorMessageID).not.toBe(firstID)
    expect(promptIDs[1]).toBe(second.coordinatorMessageID ?? "")
  })


  it("reuses the same Developer session and message ID after an ambiguous prompt failure", async () => {
    const teams = createManager()
    const team = await teams.create({ name: "Developer ambiguous delivery" })
    await teams.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    await teams.setStatus(team.id, "running")
    const task = await teams.createTask(team.id, {
      title: "Retryable task", description: "Dispatch this assignment exactly once by message ID.",
      assigneeID: "developer",
    })

    let createCalls = 0
    let promptCalls = 0
    const promptIDs: string[] = []
    const context = {
      session: {
        create: async () => ({ id: `developer_session_${++createCalls}` }),
        get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID }),
        update: async () => {},
        prompt: async ({ id }: { id?: string }) => {
          promptCalls++
          promptIDs.push(id ?? "")
          if (promptCalls === 1) throw new Error("Connection lost after prompt acceptance")
        },
      },
    } as unknown as Plugin.Context
    const runtime = new ParticipantRuntime(context, teams)

    await expect(runtime.executeTask({
      teamID: team.id, taskID: task.id,
    })).rejects.toThrow("Connection lost")

    const interrupted = await teams.getTask(team.id, task.id)
    expect(interrupted.status).toBe("failed")
    expect(interrupted.dispatchMessageID).toMatch(/^msg_/)
    expect(interrupted.attempts).toBe(1)

    await runtime.executeTask({ teamID: team.id, taskID: task.id })

    const recovered = await teams.getTask(team.id, task.id)
    expect(createCalls).toBe(1)
    expect(promptCalls).toBe(2)
    expect(promptIDs[1]).toBe(promptIDs[0])
    expect(recovered.status).toBe("running")
    expect(recovered.dispatchMessageID).toBe(promptIDs[0])
    expect(recovered.attempts).toBe(2)
  })


  it("uses the same deterministic reservation across independent managers sharing storage", async () => {
    let armed = false
    let arrivals = 0
    let phases = 0
    let releaseReads!: () => void
    let readsReleased = new Promise<void>((resolve) => { releaseReads = resolve })
    const storage = createSharedStorage(async (key) => {
      if (!armed || !key.startsWith("super-tools:v1:team:")) return
      const gate = readsReleased
      arrivals++
      if (arrivals === 2) {
        arrivals = 0
        phases++
        const release = releaseReads
        readsReleased = new Promise<void>((resolve) => { releaseReads = resolve })
        release()
        if (phases === 2) armed = false
      }
      await gate
    })
    const teamsA = createManager(storage)
    const team = await teamsA.create({ name: "Cross-manager reservation" })
    await teamsA.addParticipant(team.id, {
      id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md",
    })
    const teamsB = createManager(storage)
    const sessions = new Map<string, { id: string }>()
    let createCalls = 0
    const requestedIDs: string[] = []
    const context = {
      session: {
        create: async ({ id }: { id?: string }) => {
          if (!id) throw new Error("Expected deterministic session ID")
          createCalls++
          requestedIDs.push(id)
          const existing = sessions.get(id)
          if (existing) return existing
          const session = { id }
          sessions.set(id, session)
          return session
        },
        get: async ({ sessionID }: { sessionID: string }) => {
          const session = sessions.get(sessionID)
          if (!session) throw new Error("Session not found")
          return session
        },
      },
    } as unknown as Plugin.Context
    const runtimeA = new ParticipantRuntime(context, teamsA)
    const runtimeB = new ParticipantRuntime(context, teamsB)
    armed = true

    const [sessionA, sessionB] = await Promise.all([
      runtimeA.openSession({ teamID: team.id, participantID: "developer" }),
      runtimeB.openSession({ teamID: team.id, participantID: "developer" }),
    ])

    expect(sessionA).toBe(sessionB)
    expect(sessions.size).toBe(1)
    expect(createCalls).toBe(2)
    expect(new Set(requestedIDs)).toEqual(new Set([sessionA]))
    expect((await teamsA.get(team.id)).participants[0].sessionID).toBe(sessionA)
  })

})
