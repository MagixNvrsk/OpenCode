import type { ParticipantRuntime } from "./participant-runtime.js"
import type { TeamManager } from "./manager.js"

/**
 * Dispatch the stage after a durable Reviewer decision.
 *
 * This is intentionally safe to replay during startup: rejected tasks are
 * started only while still ready, and the Coordinator is started only after
 * every task is completed and no Coordinator session already owns the team.
 */
export async function resumeAfterReviewerOutcome(
  teams: TeamManager,
  participants: ParticipantRuntime,
  teamID: string,
  taskID: string,
): Promise<"revision_started" | "coordinator_started" | "waiting" | "ignored" | "blocked"> {
  const team = await teams.get(teamID)
  if (team.status !== "running") return "ignored"
  const task = await teams.getTask(teamID, taskID)
  if (!task.review) return "ignored"

  if (task.status === "ready" && !task.review.approved) {
    if (task.attempts >= team.iterationLimit) {
      await teams.blockTask(
        teamID,
        taskID,
        `Iteration limit reached after reviewer rejection: ${task.review.feedback}`,
      )
      return "blocked"
    }
    const developer = team.participants.find((item) => item.id === task.assigneeID)
    await participants.executeTask({
      teamID,
      taskID,
      ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
    })
    return "revision_started"
  }

  if (task.status !== "completed" || !task.review.approved) return "waiting"
  const tasks = await teams.listTasks(teamID)
  if (tasks.length === 0 || !tasks.every((item) => item.status === "completed")) return "waiting"
  const latestTeam = await teams.get(teamID)
  if (latestTeam.coordinatorSessionID) return "ignored"
  const developer = latestTeam.participants.find((item) => item.role === "developer")
  await participants.executeCoordinator({
    teamID,
    ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
  })
  return "coordinator_started"
}
