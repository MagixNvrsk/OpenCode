import { describe, expect, it } from "bun:test"
import type { Plugin } from "@opencode/plugin"
import { StateStore } from "../storage/state.js"
import { TeamManager } from "./manager.js"
import { resumeAfterReviewerOutcome } from "./reviewer-recovery.js"
import type { ParticipantRuntime } from "./participant-runtime.js"

function createManager(values = new Map<string, unknown>()) {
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

async function createReviewingTask(teams: TeamManager, name: string) {
  const team = await teams.create({ name, iterationLimit: 3 })
  await teams.addParticipant(team.id, {
    id: "developer", name: "Developer", role: "developer",
    soulPath: "agents/developer/soul.md", sessionID: "developer_session",
  })
  await teams.addParticipant(team.id, {
    id: "reviewer", name: "Reviewer", role: "reviewer",
    soulPath: "agents/reviewer/soul.md",
  })
  await teams.addParticipant(team.id, {
    id: "coordinator", name: "Coordinator", role: "coordinator",
    soulPath: "agents/coordinator/soul.md",
  })
  await teams.setStatus(team.id, "running")
  const task = await teams.createTask(team.id, {
    title: "Reviewed implementation", description: "Persist the reviewer decision.",
    assigneeID: "developer",
  })
  await teams.startTask(team.id, task.id)
  await teams.submitTaskResult(team.id, task.id, "Implementation evidence.")
  await teams.attachReviewSession(team.id, task.id, "reviewer", "reviewer_session")
  return { team, task }
}

describe("Reviewer outcome restart recovery", () => {
  it("restarts Developer revision after a rejection was saved but dispatch never began", async () => {
    const values = new Map<string, unknown>()
    const beforeRestart = createManager(values)
    const { team, task } = await createReviewingTask(beforeRestart, "Reviewer rejection crash")
    await beforeRestart.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: false, feedback: "Add regression coverage.",
      expectedSessionID: "reviewer_session",
    })

    // Simulate a process crash immediately after reviewTask persisted the decision.
    const afterRestart = createManager(values)
    const calls: string[] = []
    const participants = {
      executeTask: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        calls.push(taskID)
        await afterRestart.startTask(teamID, taskID)
        return { sessionID: "revision_session", taskID }
      },
      executeCoordinator: async () => { throw new Error("Coordinator must not start after rejection") },
    } as unknown as ParticipantRuntime

    expect(await resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .toBe("revision_started")
    // startTask consumes the durable review marker when the revision is dispatched;
    // a replay after that point must be ignored rather than dispatched twice.
    expect(await resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .toBe("ignored")
    expect(calls).toEqual([task.id])
    // Starting the revision intentionally clears the consumed review marker.
    // The rejection itself remains durable in the audit log.
    expect(await afterRestart.getTask(team.id, task.id)).toMatchObject({
      status: "running",
      review: undefined,
      reviewerID: undefined,
      reviewerSessionID: undefined,
    })
    expect(await afterRestart.listEvents(team.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "task.review_rejected",
          payload: expect.objectContaining({
            taskID: task.id,
            feedback: "Add regression coverage.",
          }),
        }),
      ]),
    )
  })

  it("starts Coordinator after an approval was saved but dispatch never began", async () => {
    const values = new Map<string, unknown>()
    const beforeRestart = createManager(values)
    const { team, task } = await createReviewingTask(beforeRestart, "Reviewer approval crash")
    await beforeRestart.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: true, feedback: "Acceptance criteria met.",
      expectedSessionID: "reviewer_session",
    })

    const afterRestart = createManager(values)
    let coordinatorCalls = 0
    const participants = {
      executeTask: async () => { throw new Error("Developer must not restart after approval") },
      executeCoordinator: async ({ teamID }: { teamID: string }) => {
        coordinatorCalls++
        await afterRestart.attachCoordinatorSession(teamID, "coordinator_session")
        return { sessionID: "coordinator_session" }
      },
    } as unknown as ParticipantRuntime

    expect(await resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .toBe("coordinator_started")
    expect(await resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .toBe("ignored")
    expect(coordinatorCalls).toBe(1)
    expect((await afterRestart.get(team.id)).coordinatorSessionID).toBe("coordinator_session")
  })

  it("waits for other tasks before dispatching Coordinator", async () => {
    const teams = createManager()
    const { team, task } = await createReviewingTask(teams, "Reviewer partial approval")
    const pending = await teams.createTask(team.id, {
      title: "Second task", description: "Still pending.", assigneeID: "developer",
    })
    await teams.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: true, feedback: "Approved.",
    })
    let coordinatorCalls = 0
    const participants = {
      executeTask: async () => { throw new Error("No Developer revision expected") },
      executeCoordinator: async () => { coordinatorCalls++ },
    } as unknown as ParticipantRuntime

    expect(await resumeAfterReviewerOutcome(teams, participants, team.id, task.id)).toBe("waiting")
    expect(coordinatorCalls).toBe(0)
    expect((await teams.getTask(team.id, pending.id)).status).toBe("pending")
  })

  it("keeps a rejected outcome recoverable when Developer dispatch fails before starting", async () => {
    const values = new Map<string, unknown>()
    const beforeRestart = createManager(values)
    const { team, task } = await createReviewingTask(beforeRestart, "Reviewer dispatch retry")
    await beforeRestart.reviewTask(team.id, task.id, {
      reviewerID: "reviewer", approved: false, feedback: "Fix the edge case.",
      expectedSessionID: "reviewer_session",
    })

    const afterRestart = createManager(values)
    let calls = 0
    const participants = {
      executeTask: async ({ teamID, taskID }: { teamID: string; taskID: string }) => {
        calls++
        if (calls === 1) throw new Error("Temporary dispatch failure")
        await afterRestart.startTask(teamID, taskID)
        return { sessionID: "revision_session", taskID }
      },
      executeCoordinator: async () => { throw new Error("Coordinator must not start after rejection") },
    } as unknown as ParticipantRuntime

    await expect(resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .rejects.toThrow("Temporary dispatch failure")

    // No state transition happened before dispatch succeeded, so startup/retry
    // can safely replay the durable rejection.
    expect(await afterRestart.getTask(team.id, task.id)).toMatchObject({
      status: "ready",
      review: { approved: false, feedback: "Fix the edge case." },
    })
    expect(await resumeAfterReviewerOutcome(afterRestart, participants, team.id, task.id))
      .toBe("revision_started")
    expect(calls).toBe(2)
    expect(await afterRestart.getTask(team.id, task.id)).toMatchObject({
      status: "running",
      review: undefined,
    })
  })

})
