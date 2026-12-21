import { Plugin } from "@opencode/plugin"
import { registerSuperToolsRpc } from "./rpc.js"
import { StateStore } from "./storage/state.js"
import { ParticipantRuntime } from "./team/participant-runtime.js"
import { TeamManager } from "./team/manager.js"
import { monitorParticipantSessions } from "./team/session-monitor.js"
import { isSessionExecutionActive } from "./team/session-activity.js"
import { extractSessionAssistantText } from "./team/session-transcript.js"
import { parseReviewerDecision } from "./team/reviewer-decision.js"
import { parseCoordinatorDecision } from "./team/coordinator-decision.js"

export { registerSuperToolsRpc } from "./rpc.js"
export { TeamManager } from "./team/manager.js"
export { diagnoseTeam } from "./team/diagnostics.js"
export type { TeamDiagnosticReport, TaskDiagnostic, TaskDiagnosticCode } from "./team/diagnostics.js"
export { ParticipantRuntime } from "./team/participant-runtime.js"
export { StateStore } from "./storage/state.js"
export { monitorParticipantSessions } from "./team/session-monitor.js"
export { classifyExecutionHealth } from "./team/execution-health.js"
export type { ExecutionHealth, ExecutionHealthInput } from "./team/execution-health.js"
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
    await teams.recoverAfterRestart(async (sessionID) => {
      try {
        const session = await context.session.get({ sessionID })
        return isSessionExecutionActive(session.time)
      } catch {
        return false
      }
    })
    const stopMonitor = monitorParticipantSessions(context, teams, participants)

    // Recover terminal Reviewer decisions from the persisted session transcript
    // before creating a replacement review session.
    for (const team of await teams.list()) {
      if (team.status !== "running") continue
      for (const task of await teams.listTasks(team.id)) {
        if (task.status !== "review") continue

        const reviewer = team.participants.find(
          (item) => item.id === task.reviewerID && item.role === "reviewer",
        )
        const previousSessionID = task.reviewerSessionID
        let active = false
        let previousSessionExists = false
        if (previousSessionID) {
          try {
            const session = await context.session.get({ sessionID: previousSessionID })
            previousSessionExists = true
            active = isSessionExecutionActive(session.time)
          } catch {
            // A deleted or inaccessible reviewer session must be recreated.
          }
        }

        if (active) {
          await teams.recordEvent(team.id, "task.review_recovery_skipped_active", {
            taskID: task.id,
            reviewerSessionID: previousSessionID,
          }, task.id)
          continue
        }

        // A terminal session may already contain a complete decision whose
        // execution event was missed while the plugin host was offline.
        if (previousSessionID && reviewer && previousSessionExists) {
          try {
            const messages = await context.session.context({ sessionID: previousSessionID })
            const transcript = extractSessionAssistantText(messages)
            if (transcript) {
              const decision = parseReviewerDecision(transcript)
              const current = await teams.getTask(team.id, task.id)
              if (
                current.status === "review" &&
                current.reviewerID === reviewer.id &&
                current.reviewerSessionID === previousSessionID
              ) {
                const reviewed = await teams.reviewTask(team.id, task.id, {
                  reviewerID: reviewer.id,
                  approved: decision.approved,
                  feedback: decision.feedback,
                  expectedSessionID: previousSessionID,
                })
                await teams.recordEvent(team.id, "task.review_recovered_from_transcript", {
                  taskID: task.id,
                  reviewerID: reviewer.id,
                  reviewerSessionID: previousSessionID,
                  approved: decision.approved,
                }, task.id)

                if (!decision.approved) {
                  const currentTeam = await teams.get(team.id)
                  if (reviewed.attempts >= currentTeam.iterationLimit) {
                    await teams.blockTask(
                      team.id,
                      task.id,
                      `Iteration limit reached after reviewer rejection: ${decision.feedback}`,
                    )
                  } else {
                    const developer = currentTeam.participants.find((item) => item.id === current.assigneeID)
                    await participants.executeTask({
                      teamID: team.id,
                      taskID: task.id,
                      ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
                    })
                  }
                } else {
                  const remaining = await teams.listTasks(team.id)
                  if (remaining.length > 0 && remaining.every((item) => item.status === "completed")) {
                    const developer = (await teams.get(team.id)).participants.find((item) => item.role === "developer")
                    await participants.executeCoordinator({
                      teamID: team.id,
                      ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
                    })
                  }
                }
                continue
              }
            }
          } catch (error) {
            await teams.recordEvent(team.id, "task.review_transcript_recovery_failed", {
              taskID: task.id,
              reviewerSessionID: previousSessionID,
              error: error instanceof Error ? error.message : String(error),
            }, task.id)
          }
        }

        const latestTask = await teams.getTask(team.id, task.id)
        if (
          latestTask.status !== "review" ||
          latestTask.reviewerSessionID !== previousSessionID
        ) continue

        const developer = team.participants.find((item) => item.id === latestTask.assigneeID)
        await teams.recordEvent(team.id, "task.review_recovery_started", {
          taskID: task.id,
          previousReviewerSessionID: previousSessionID ?? null,
          reason: previousSessionExists ? "previous_execution_finished_without_recoverable_decision" : "reviewer_session_missing",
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

    // Recover terminal Coordinator outcomes from the persisted transcript. The
    // session ownership check prevents an old Coordinator from completing a
    // team or injecting follow-up tasks after a newer session has taken over.
    for (const team of await teams.list()) {
      if (team.status !== "running") continue
      const tasks = await teams.listTasks(team.id)
      const previousSessionID = team.coordinatorSessionID
      const hasCoordinatorFollowUps = tasks.some((task) => task.origin === "coordinator")
      const interruptedFollowUpBatch = team.coordinatorOutcome === "needs_attention" &&
        !!previousSessionID &&
        tasks.some((task) => task.origin === "coordinator" && task.coordinatorSessionID === previousSessionID) &&
        tasks.every((task) =>
          task.origin === "coordinator" && task.coordinatorSessionID === previousSessionID
            ? true
            : task.status === "completed",
        )
      if (
        tasks.length === 0 ||
        (tasks.some((task) => task.status !== "completed") && !interruptedFollowUpBatch)
      ) continue

      if (previousSessionID) {
        let active = false
        let previousSessionExists = false
        try {
          const session = await context.session.get({ sessionID: previousSessionID })
          previousSessionExists = true
          active = isSessionExecutionActive(session.time)
        } catch {
          // A deleted or inaccessible Coordinator session must be replaced.
        }
        if (active) {
          await teams.recordEvent(team.id, "team.coordinator_recovery_skipped_active", {
            coordinatorSessionID: previousSessionID,
          })
          continue
        }

        if (previousSessionExists) {
          try {
            const messages = await context.session.context({ sessionID: previousSessionID })
            const transcript = extractSessionAssistantText(messages)
            if (transcript) {
              const decision = parseCoordinatorDecision(transcript)
              const report = [
                decision.summary,
                ...(decision.unresolvedItems.length
                  ? ["Unresolved items:", ...decision.unresolvedItems.map((item) => `- ${item}`)]
                  : []),
              ].join("\n\n")
              await teams.recordCoordinatorOutcome(team.id, decision.outcome, report, previousSessionID)
              const recoveryAlreadyRecorded = (await teams.listEvents(team.id)).some((event) =>
                event.type === "team.coordinator_recovered_from_transcript" &&
                event.payload.coordinatorSessionID === previousSessionID,
              )
              if (!recoveryAlreadyRecorded) {
                await teams.recordEvent(team.id, "team.coordinator_recovered_from_transcript", {
                  coordinatorSessionID: previousSessionID,
                  outcome: decision.outcome,
                })
              }
              if (decision.outcome === "needs_attention" && decision.followUpTasks.length > 0) {
                const created = await teams.acceptCoordinatorFollowUps(
                  team.id,
                  previousSessionID,
                  decision.followUpTasks,
                  report,
                )
                const next = await teams.nextCoordinatorTask(team.id)
                if (next) {
                  const developer = (await teams.get(team.id)).participants.find((item) => item.id === next.assigneeID)
                  await participants.executeTask({
                    teamID: team.id,
                    taskID: next.id,
                    ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
                  })
                } else {
                  await teams.recordEvent(team.id, "team.coordinator_followups_not_started", {
                    taskIDs: created.map((item) => item.id),
                  })
                }
              } else {
                await teams.releaseCoordinatorSession(team.id, previousSessionID, "transcript_recovered")
              }
              continue
            }
          } catch (error) {
            await teams.recordEvent(team.id, "team.coordinator_transcript_recovery_failed", {
              coordinatorSessionID: previousSessionID,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        }

        await teams.releaseCoordinatorSession(team.id, previousSessionID, "plugin_restart_terminal_or_missing")
      }

      const latestTeam = await teams.get(team.id)
      if (latestTeam.status !== "running" || latestTeam.coordinatorSessionID) continue

      // An escalation without follow-up tasks requires human attention, not an
      // automatic retry loop. A completed Coordinator follow-up batch is eligible
      // for another synthesis pass even though the previous outcome was needs_attention.
      if (latestTeam.coordinatorOutcome === "needs_attention" && !hasCoordinatorFollowUps) continue

      const developer = latestTeam.participants.find((item) => item.role === "developer")
      await teams.recordEvent(team.id, "team.coordinator_recovery_started", {
        reason: previousSessionID ? "previous_session_finished_without_recoverable_decision" : "outcome_missing",
        completedTasks: tasks.length,
      })
      try {
        await participants.executeCoordinator({
          teamID: team.id,
          ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
        })
      } catch (error) {
        await teams.recordEvent(team.id, "team.coordinator_recovery_failed", {
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }

    // Requeue retryable Developer work reconciled during startup. The scheduler
    // guards active assignees, dependencies, iteration limits, and paused teams.
    for (const team of await teams.list()) {
      if (team.status === "running") {
        await participants.startReadyTasks({ teamID: team.id })
        const followUp = await teams.nextCoordinatorTask(team.id)
        if (followUp) {
          const developer = (await teams.get(team.id)).participants.find((item) => item.id === followUp.assigneeID)
          await participants.executeTask({
            teamID: team.id,
            taskID: followUp.id,
            ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
          })
        }
      }
    }

    return stopMonitor
  },
})

export default SuperTools
