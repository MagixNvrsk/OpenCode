import { Plugin } from "@opencode/plugin"
import { registerSuperToolsRpc } from "./rpc.js"
import { StateStore } from "./storage/state.js"
import { ParticipantRuntime } from "./team/participant-runtime.js"
import { TeamManager } from "./team/manager.js"
import { monitorParticipantSessions } from "./team/session-monitor.js"
import { isSessionExecutionActive } from "./team/session-activity.js"

export { registerSuperToolsRpc } from "./rpc.js"
export { TeamManager } from "./team/manager.js"
export { ParticipantRuntime } from "./team/participant-runtime.js"
export { StateStore } from "./storage/state.js"
export { monitorParticipantSessions } from "./team/session-monitor.js"
export { parseReviewerDecision } from "./team/reviewer-decision.js"
export { parseCoordinatorDecision } from "./team/coordinator-decision.js"
export type {
  AuditEvent,
  ParticipantDefinition,
  TaskRecord,
  TeamRecord,
  TeamStatus,
  TaskStatus,
  ParticipantRole,
} from "./storage/state.js"

/**
 * OpenCode Super Tools plugin entry point.
 * The UI can be added as a separate client without changing orchestration services.
 */
const SuperTools = Plugin.define({
  id: "super-tools",
  async setup(context) {
    const store = new StateStore(context.storage)
    const teams = new TeamManager(store)
    const participants = new ParticipantRuntime(context, teams)
    await registerSuperToolsRpc(context, teams, participants)
    await teams.recoverAfterRestart()
    const stopMonitor = monitorParticipantSessions(context, teams, participants)

    // Reconcile review tasks only after checking the persisted Reviewer session.
    // OpenCode records busy/idle timestamps on Session.Info; an active session
    // will deliver its completion event to the monitor installed below.
    for (const team of await teams.list()) {
      if (team.status !== "running") continue
      for (const task of await teams.listTasks(team.id)) {
        if (task.status !== "review") continue

        let active = false
        let previousSessionExists = false
        if (task.reviewerSessionID) {
          try {
            const session = await context.session.get({ sessionID: task.reviewerSessionID })
            previousSessionExists = true
            active = isSessionExecutionActive(session.time)
          } catch {
            // A deleted or inaccessible reviewer session must be recreated.
          }
        }

        if (active) {
          await teams.recordEvent(team.id, "task.review_recovery_skipped_active", {
            taskID: task.id,
            reviewerSessionID: task.reviewerSessionID,
          }, task.id)
          continue
        }

        const developer = team.participants.find((item) => item.id === task.assigneeID)
        await teams.recordEvent(team.id, "task.review_recovery_started", {
          taskID: task.id,
          previousReviewerSessionID: task.reviewerSessionID ?? null,
          reason: previousSessionExists ? "previous_execution_finished" : "reviewer_session_missing",
        }, task.id)
        try {
          await participants.executeReview({
            teamID: team.id,
            taskID: task.id,
            ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
          })
        } catch (error) {
          await teams.recordEvent(team.id, "task.review_recovery_failed", {
            taskID: task.id,
            error: error instanceof Error ? error.message : String(error),
          }, task.id)
        }
      }
    }

    return stopMonitor
  },
})

export default SuperTools
