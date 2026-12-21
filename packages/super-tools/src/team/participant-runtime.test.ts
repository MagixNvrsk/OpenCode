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

describe("ParticipantRuntime", () => {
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
})
