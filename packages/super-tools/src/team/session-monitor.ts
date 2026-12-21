import type { Plugin } from "@opencode/plugin"
import { parseReviewerDecision } from "./reviewer-decision.js"
import { parseCoordinatorDecision } from "./coordinator-decision.js"
import type { ParticipantRuntime } from "./participant-runtime.js"
import type { TeamManager } from "./manager.js"
import { isSessionExecutionActive } from "./session-activity.js"
import { classifyExecutionHealth } from "./execution-health.js"
import { extractSessionAssistantText } from "./session-transcript.js"

type ExecutionMode =
  | { kind: "task"; teamID: string; taskID: string }
  | { kind: "review"; teamID: string; taskID: string; reviewerID: string }
  | { kind: "coordinator"; teamID: string }

async function startNextCoordinatorTask(
  teams: TeamManager,
  participants: ParticipantRuntime,
  teamID: string,
  sourceSessionID?: string,
): Promise<boolean> {
  const task = await teams.nextCoordinatorTask(teamID)
  if (!task) return false
  void participants.executeTask({
    teamID,
    taskID: task.id,
    ...(sourceSessionID ? { sourceSessionID } : {}),
  }).catch(async (error) => {
    await teams.recordEvent(teamID, "task.coordinator_followup_start_failed", {
      taskID: task.id,
      error: error instanceof Error ? error.message : String(error),
    }, task.id)
  })
  return true
}

/**
 * Collects assistant text from OpenCode session events and drives the
 * Developer → Reviewer → Developer revision loop.
 */
export function monitorParticipantSessions(
  context: Pick<Plugin.Context, "event" | "session">,
  teams: TeamManager,
  participants: ParticipantRuntime,
  options: { watchdogIntervalMs?: number; now?: () => number } = {},
): () => void {
  const controller = new AbortController()
  const buffers = new Map<string, Map<string, { created: number; ordinal: number; text: string }>>()
  const modes = new Map<string, ExecutionMode>()
  const staleReported = new Set<string>()
  const reviewerPermissionFailures = new Set<string>()
  const now = options.now ?? Date.now
  let watchdogTimer: ReturnType<typeof setInterval> | undefined
  let watchdogRunning = false

  void (async () => {
    try {
      const eventIterator = context.event.subscribe({
        types: [
          "session.execution.started",
          "session.text.started",
          "session.text.ended",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
        ],
        signal: controller.signal,
      })[Symbol.asyncIterator]()
      // Begin reading before session reconciliation so terminal events emitted
      // during startup seeding remain queued rather than being missed.
      const firstEvent = eventIterator.next()

      // Seed active participant assignments: their execution-start event may
      // have happened before this plugin subscribed during application startup.
      for (const team of await teams.list()) {
        if (team.status !== "running") continue
        for (const task of await teams.listTasks(team.id)) {
          if (task.status !== "running" || !task.assigneeID) continue
          const developer = team.participants.find((participant) => participant.id === task.assigneeID)
          if (!developer?.sessionID) continue
          try {
            const session = await context.session.get({ sessionID: developer.sessionID })
            if (!isSessionExecutionActive(session.time)) {
              await teams.failTask(
                team.id,
                task.id,
                "Developer session finished before startup recovery could resume monitoring; retry the task.",
                { preserveDispatchMessageID: true },
              )
              continue
            }
            modes.set(developer.sessionID, { kind: "task", teamID: team.id, taskID: task.id })
            buffers.set(developer.sessionID, new Map())
          } catch {
            await teams.failTask(
              team.id,
              task.id,
              "Developer session could not be recovered after restart; retry the task.",
              { preserveDispatchMessageID: true },
            )
          }
        }
        if (team.coordinatorSessionID) {
          try {
            const session = await context.session.get({ sessionID: team.coordinatorSessionID })
            if (isSessionExecutionActive(session.time)) {
              modes.set(team.coordinatorSessionID, { kind: "coordinator", teamID: team.id })
              buffers.set(team.coordinatorSessionID, new Map())
            }
          } catch {
            // Startup recovery below will release and recreate a missing Coordinator session.
          }
        }
        for (const task of await teams.listTasks(team.id)) {
          if (task.status !== "review" || !task.reviewerSessionID) continue
          const reviewer = team.participants.find(
            (participant) => participant.id === task.reviewerID && participant.role === "reviewer",
          )
          if (!reviewer) continue
          try {
            const session = await context.session.get({ sessionID: task.reviewerSessionID })
            // Upgrade persisted Reviewer sessions before allowing recovered work to continue.
            await participants.enforceReviewerPermissions(task.reviewerSessionID)
            if (!isSessionExecutionActive(session.time)) continue
            modes.set(task.reviewerSessionID, {
              kind: "review",
              teamID: team.id,
              taskID: task.id,
              reviewerID: reviewer.id,
            })
            buffers.set(task.reviewerSessionID, new Map())
          } catch (error) {
            // Never resume an existing Reviewer execution if its permission boundary could not be applied.
            reviewerPermissionFailures.add(task.reviewerSessionID)
            await teams.recordEvent(team.id, "task.reviewer_permission_enforcement_failed", {
              taskID: task.id,
              reviewerSessionID: task.reviewerSessionID,
              error: error instanceof Error ? error.message : String(error),
            }, task.id).catch(() => {})
          }
        }
      }

      async function* seededEvents() {
        const first = await firstEvent
        if (!first.done) yield first.value
        yield* { [Symbol.asyncIterator]: () => eventIterator }
      }

      const inspectExecutions = async () => {
        if (watchdogRunning || controller.signal.aborted) return
        watchdogRunning = true
        try {
          for (const team of await teams.list()) {
            if (team.status !== "running") continue
            const tasks = await teams.listTasks(team.id)
            for (const task of tasks) {
              const stage = task.status === "running" ? "developer" : task.status === "review" ? "reviewer" : undefined
              if (!stage) continue
              const participant = stage === "developer"
                ? team.participants.find((item) => item.id === task.assigneeID)
                : undefined
              const sessionID = stage === "developer" ? participant?.sessionID : task.reviewerSessionID
              const startedAt = stage === "developer" ? task.startedAt : task.reviewerStartedAt ?? task.updatedAt
              if (!sessionID || startedAt === undefined) continue
              const health = classifyExecutionHealth({
                startedAt,
                heartbeatAt: stage === "developer" ? task.heartbeatAt : task.reviewerHeartbeatAt,
                now: now(),
                executionTimeoutMs: team.executionTimeoutMs ?? 30 * 60 * 1000,
                heartbeatTimeoutMs: team.heartbeatTimeoutMs ?? 5 * 60 * 1000,
              })
              const permissionEnforcementFailed = stage === "reviewer" && reviewerPermissionFailures.has(sessionID)
              if (health === "healthy" && !permissionEnforcementFailed) {
                staleReported.delete(sessionID)
                continue
              }
              let active = false
              let probeFailed = false
              try {
                const session = await context.session.get({ sessionID })
                active = isSessionExecutionActive(session.time)
              } catch {
                probeFailed = true
              }
              if (health === "heartbeat_stale" && probeFailed && !permissionEnforcementFailed) {
                await teams.recordEvent(team.id, "execution.liveness_probe_failed", {
                  taskID: task.id, stage, sessionID,
                }, task.id)
                continue
              }
              if (health === "heartbeat_stale" && active && !permissionEnforcementFailed) {
                if (!staleReported.has(sessionID)) {
                  staleReported.add(sessionID)
                  await teams.recordEvent(team.id, "execution.heartbeat_stale", {
                    taskID: task.id,
                    stage,
                    sessionID,
                    heartbeatAt: stage === "developer"
                      ? task.heartbeatAt ?? startedAt
                      : task.reviewerHeartbeatAt ?? startedAt,
                  }, task.id)
                }
                continue
              }

              staleReported.delete(sessionID)
              if (active || probeFailed) {
                try {
                  await context.session.interrupt({ sessionID })
                } catch (error) {
                  await teams.recordEvent(team.id, "execution.timeout_interrupt_failed", {
                    taskID: task.id,
                    stage,
                    sessionID,
                    error: error instanceof Error ? error.message : String(error),
                  }, task.id)
                  // Never launch a replacement while the previous execution may still be alive.
                  continue
                }
              }
              modes.delete(sessionID)
              buffers.delete(sessionID)

              if (stage === "developer") {
                const current = await teams.getTask(team.id, task.id)
                if (current.status !== "running") continue
                const reason = health === "timed_out"
                  ? "Developer execution exceeded its configured hard timeout"
                  : "Developer session became inactive before returning a result"
                await teams.failTask(team.id, task.id, reason, { preserveDispatchMessageID: true })
                await teams.recordEvent(team.id, "task.execution_recovered", {
                  taskID: task.id, sessionID, reason, attempts: current.attempts,
                }, task.id)
                if (current.attempts < team.iterationLimit) {
                  await participants.startReadyTasks({ teamID: team.id, sourceSessionID: sessionID })
                } else {
                  await teams.diagnoseTeam(team.id)
                }
              } else {
                const current = await teams.getTask(team.id, task.id)
                if (current.status !== "review" || current.reviewerSessionID !== sessionID) continue
                const reason = permissionEnforcementFailed
                  ? "reviewer_permission_enforcement_failed"
                  : health === "timed_out" ? "reviewer_execution_timeout" : "reviewer_session_inactive"
                await teams.recordEvent(team.id, "task.review_execution_recovered", {
                  taskID: task.id,
                  reviewerID: task.reviewerID,
                  reviewerSessionID: sessionID,
                  reason,
                }, task.id)
                await teams.releaseReviewSession(team.id, task.id, sessionID, reason)
                reviewerPermissionFailures.delete(sessionID)
                try {
                  await participants.executeReview({ teamID: team.id, taskID: task.id })
                } catch (error) {
                  await teams.recordEvent(team.id, "task.review_recovery_failed", {
                    taskID: task.id,
                    error: error instanceof Error ? error.message : String(error),
                  }, task.id)
                }
              }
            }

            if (team.coordinatorSessionID) {
              const sessionID = team.coordinatorSessionID
              const health = classifyExecutionHealth({
                startedAt: team.coordinatorStartedAt ?? team.updatedAt,
                heartbeatAt: team.coordinatorHeartbeatAt,
                now: now(),
                executionTimeoutMs: team.executionTimeoutMs ?? 30 * 60 * 1000,
                heartbeatTimeoutMs: team.heartbeatTimeoutMs ?? 5 * 60 * 1000,
              })
              if (health === "healthy") {
                staleReported.delete(sessionID)
                continue
              }
              let active = false
              let probeFailed = false
              try {
                const session = await context.session.get({ sessionID })
                active = isSessionExecutionActive(session.time)
              } catch {
                probeFailed = true
              }
              if (health === "heartbeat_stale" && probeFailed) {
                await teams.recordEvent(team.id, "execution.liveness_probe_failed", {
                  stage: "coordinator", sessionID,
                })
                continue
              }
              if (health === "heartbeat_stale" && active) {
                if (!staleReported.has(sessionID)) {
                  staleReported.add(sessionID)
                  await teams.recordEvent(team.id, "execution.heartbeat_stale", {
                    stage: "coordinator",
                    sessionID,
                    heartbeatAt: team.coordinatorHeartbeatAt ?? team.coordinatorStartedAt,
                  })
                }
                continue
              }
              staleReported.delete(sessionID)
              if (active || probeFailed) {
                try {
                  await context.session.interrupt({ sessionID })
                } catch (error) {
                  await teams.recordEvent(team.id, "execution.timeout_interrupt_failed", {
                    stage: "coordinator",
                    sessionID,
                    error: error instanceof Error ? error.message : String(error),
                  })
                  // Keep ownership until interruption succeeds; do not overlap Coordinators.
                  continue
                }
              }
              modes.delete(sessionID)
              buffers.delete(sessionID)
              await teams.releaseCoordinatorSession(team.id, sessionID, "execution_timeout_or_inactive")
              await teams.recordEvent(team.id, "team.coordinator_execution_recovered", {
                sessionID,
                reason: health === "timed_out" ? "coordinator_execution_timeout" : "coordinator_session_inactive",
              })
              try {
                await participants.executeCoordinator({ teamID: team.id })
              } catch (error) {
                await teams.recordEvent(team.id, "team.coordinator_recovery_failed", {
                  error: error instanceof Error ? error.message : String(error),
                })
              }
            }
          }
        } finally {
          watchdogRunning = false
        }
      }
      watchdogTimer = setInterval(() => { void inspectExecutions() }, options.watchdogIntervalMs ?? 15_000)

      for await (const event of seededEvents()) {
        if (controller.signal.aborted) break

        if (event.type === "session.execution.started") {
          const sessionID = event.data.sessionID
          const active = await teams.findRunningTaskBySession(sessionID)
          if (active) {
            modes.set(sessionID, { kind: "task", teamID: active.teamID, taskID: active.task.id })
            buffers.set(sessionID, new Map())
            await teams.recordTaskHeartbeat(active.teamID, active.task.id, "developer", sessionID)
            continue
          }
          const review = await teams.findReviewTaskBySession(sessionID)
          if (review) {
            modes.set(sessionID, {
              kind: "review",
              teamID: review.teamID,
              taskID: review.task.id,
              reviewerID: review.reviewerID,
            })
            buffers.set(sessionID, new Map())
            await teams.recordTaskHeartbeat(review.teamID, review.task.id, "reviewer", sessionID)
            continue
          }
          const coordinator = await teams.findCoordinatorTeamBySession(sessionID)
          if (coordinator) {
            modes.set(sessionID, { kind: "coordinator", teamID: coordinator.id })
            buffers.set(sessionID, new Map())
            await teams.recordCoordinatorHeartbeat(coordinator.id, sessionID)
          } else {
            modes.delete(sessionID)
            buffers.delete(sessionID)
          }
          continue
        }

        if (event.type === "session.text.started") {
          const mode = modes.get(event.data.sessionID)
          if (mode?.kind === "task") await teams.recordTaskHeartbeat(mode.teamID, mode.taskID, "developer", event.data.sessionID)
          else if (mode?.kind === "review") await teams.recordTaskHeartbeat(mode.teamID, mode.taskID, "reviewer", event.data.sessionID)
          else if (mode?.kind === "coordinator") await teams.recordCoordinatorHeartbeat(mode.teamID, event.data.sessionID)
          staleReported.delete(event.data.sessionID)
          if (!buffers.has(event.data.sessionID)) continue
          const buffer = buffers.get(event.data.sessionID) ?? new Map()
          const key = `text:${event.data.assistantMessageID}:${event.data.ordinal}`
          buffer.set(key, {
            created: event.created,
            ordinal: event.data.ordinal,
            text: "",
          })
          buffers.set(event.data.sessionID, buffer)
          continue
        }

        if (event.type === "session.text.ended") {
          const mode = modes.get(event.data.sessionID)
          if (mode?.kind === "task") await teams.recordTaskHeartbeat(mode.teamID, mode.taskID, "developer", event.data.sessionID)
          else if (mode?.kind === "review") await teams.recordTaskHeartbeat(mode.teamID, mode.taskID, "reviewer", event.data.sessionID)
          else if (mode?.kind === "coordinator") await teams.recordCoordinatorHeartbeat(mode.teamID, event.data.sessionID)
          staleReported.delete(event.data.sessionID)
          if (!buffers.has(event.data.sessionID)) continue
          const buffer = buffers.get(event.data.sessionID) ?? new Map()
          const key = `text:${event.data.assistantMessageID}:${event.data.ordinal}`
          const previous = buffer.get(key)
          buffer.set(key, {
            created: previous?.created ?? event.created,
            ordinal: event.data.ordinal,
            text: event.data.text,
          })
          buffers.set(event.data.sessionID, buffer)
          continue
        }

        if (!("sessionID" in event.data)) continue
        const sessionID = event.data.sessionID
        const mode = modes.get(sessionID)
        if (!mode) {
          buffers.delete(sessionID)
          continue
        }

        if (event.type === "session.execution.succeeded") {
          const streamedResult = [...(buffers.get(sessionID)?.values() ?? [])]
            .sort((left, right) => left.created - right.created || left.ordinal - right.ordinal)
            .map((item) => item.text.trim())
            .filter(Boolean)
            .join("\n\n")
          let transcriptResult = ""
          try {
            // The durable session context closes gaps when this plugin subscribed
            // after earlier text events (for example, after an OpenCode restart).
            const messages = await context.session.context({ sessionID })
            const task = mode.kind === "task"
              ? await teams.getTask(mode.teamID, mode.taskID)
              : undefined
            transcriptResult = extractSessionAssistantText(messages, task?.startedAt)
          } catch {
            // Fall back to the streamed buffer if context retrieval is unavailable.
          }
          const result = transcriptResult || streamedResult
          buffers.delete(sessionID)
          modes.delete(sessionID)

          if (mode.kind === "task") {
            if (!result) {
              await teams.failTask(mode.teamID, mode.taskID, "Session completed without an assistant text result")
              continue
            }
            await teams.submitTaskResult(mode.teamID, mode.taskID, result)
            const team = await teams.get(mode.teamID)
            const task = await teams.getTask(mode.teamID, mode.taskID)
            const developer = team.participants.find((item) => item.id === task.assigneeID)
            void participants.executeReview({
              teamID: mode.teamID,
              taskID: mode.taskID,
              ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
            }).catch(async (error) => {
              await teams.recordEvent(mode.teamID, "task.review_start_failed", {
                taskID: mode.taskID,
                error: error instanceof Error ? error.message : String(error),
              }, mode.taskID)
            })
            continue
          }

          if (mode.kind === "coordinator") {
            if (!result) {
              await teams.recordEvent(mode.teamID, "team.coordinator_result_missing", {
                sessionID,
              })
              await teams.releaseCoordinatorSession(mode.teamID, sessionID, "empty_result")
              continue
            }
            try {
              const decision = parseCoordinatorDecision(result)
              const report = [
                decision.summary,
                ...(decision.unresolvedItems.length
                  ? ["Unresolved items:", ...decision.unresolvedItems.map((item) => `- ${item}`)]
                  : []),
              ].join("\n\n")
              await teams.recordCoordinatorOutcome(mode.teamID, decision.outcome, report, sessionID)
              if (decision.outcome === "needs_attention" && decision.followUpTasks.length > 0) {
                const created = await teams.acceptCoordinatorFollowUps(
                  mode.teamID,
                  sessionID,
                  decision.followUpTasks,
                  report,
                )
                const started = await startNextCoordinatorTask(
                  teams,
                  participants,
                  mode.teamID,
                  sessionID,
                )
                if (!started) {
                  await teams.recordEvent(mode.teamID, "team.coordinator_followups_not_started", {
                    taskIDs: created.map((task) => task.id),
                  })
                }
              } else {
                await teams.releaseCoordinatorSession(mode.teamID, sessionID, "needs_attention_without_followups")
              }
            } catch (error) {
              await teams.recordEvent(mode.teamID, "team.coordinator_parse_failed", {
                sessionID,
                error: error instanceof Error ? error.message : String(error),
              })
              await teams.releaseCoordinatorSession(mode.teamID, sessionID, "invalid_decision")
            }
            continue
          }

          if (!result) {
            await teams.recordEvent(mode.teamID, "task.review_result_missing", {
              taskID: mode.taskID,
              reviewerID: mode.reviewerID,
            }, mode.taskID)
            continue
          }

          try {
            const decision = parseReviewerDecision(result)
            const reviewed = await teams.reviewTask(mode.teamID, mode.taskID, {
              reviewerID: mode.reviewerID,
              approved: decision.approved,
              feedback: decision.feedback,
              expectedSessionID: sessionID,
            })
            if (decision.approved) {
              if (reviewed.origin !== "coordinator") {
                await participants.startReadyTasks({
                  teamID: mode.teamID,
                  sourceSessionID: sessionID,
                })
              }
              const scheduled = await startNextCoordinatorTask(
                teams,
                participants,
                mode.teamID,
                sessionID,
              )
              if (!scheduled) {
                const remaining = await teams.listTasks(mode.teamID)
                if (remaining.length > 0 && remaining.every((item) => item.status === "completed")) {
                  void participants.executeCoordinator({
                    teamID: mode.teamID,
                    sourceSessionID: sessionID,
                  }).catch(async (error) => {
                    await teams.recordEvent(mode.teamID, "team.coordinator_start_failed", {
                      error: error instanceof Error ? error.message : String(error),
                    })
                  })
                }
              }
            }
            if (!decision.approved) {
              const team = await teams.get(mode.teamID)
              if (reviewed.attempts >= team.iterationLimit) {
                await teams.blockTask(
                  mode.teamID,
                  mode.taskID,
                  `Iteration limit reached after reviewer rejection: ${decision.feedback}`,
                )
                continue
              }
              const task = await teams.getTask(mode.teamID, mode.taskID)
              const developer = team.participants.find((item) => item.id === task.assigneeID)
              void participants.executeTask({
                teamID: mode.teamID,
                taskID: mode.taskID,
                ...(developer?.sessionID ? { sourceSessionID: developer.sessionID } : {}),
              }).catch(async (error) => {
                await teams.recordEvent(mode.teamID, "task.revision_start_failed", {
                  taskID: mode.taskID,
                  error: error instanceof Error ? error.message : String(error),
                }, mode.taskID)
              })
            }
          } catch (error) {
            await teams.recordEvent(mode.teamID, "task.review_parse_failed", {
              taskID: mode.taskID,
              reviewerID: mode.reviewerID,
              error: error instanceof Error ? error.message : String(error),
            }, mode.taskID)
          }
          continue
        }

        buffers.delete(sessionID)
        modes.delete(sessionID)
        if (mode.kind === "task") {
          const message = event.type === "session.execution.failed"
            ? event.data.error.message
            : "Participant session was interrupted"
          await teams.failTask(mode.teamID, mode.taskID, message)
          const failedTask = await teams.getTask(mode.teamID, mode.taskID)
          const team = await teams.get(mode.teamID)
          if (failedTask.origin === "coordinator") {
            if (failedTask.attempts >= team.iterationLimit) {
              await teams.blockTask(
                mode.teamID,
                mode.taskID,
                `Execution failed after ${failedTask.attempts} attempts: ${message}`,
              )
            }
            await startNextCoordinatorTask(teams, participants, mode.teamID, sessionID)
          } else if (team.status === "running" && failedTask.status === "failed") {
            // A terminal Developer event is already a confirmed failure; do not
            // wait for the watchdog heartbeat timeout before retrying the task.
            await participants.startReadyTasks({ teamID: mode.teamID, sourceSessionID: sessionID })
          }
        } else if (mode.kind === "review") {
          const message = event.type === "session.execution.failed"
            ? event.data.error.message
            : "Reviewer session was interrupted"
          await teams.recordEvent(mode.teamID, "task.review_execution_failed", {
            taskID: mode.taskID,
            reviewerID: mode.reviewerID,
            error: message,
          }, mode.taskID)
          const current = await teams.getTask(mode.teamID, mode.taskID)
          const team = await teams.get(mode.teamID)
          if (team.status === "running" && current.status === "review" &&
            current.reviewerSessionID === sessionID) {
            // A terminal event confirms that this session cannot complete the review.
            // Release its durable dispatch key before creating a replacement session.
            await teams.releaseReviewSession(mode.teamID, mode.taskID, sessionID, "terminal_execution_event")
            try {
              await participants.executeReview({ teamID: mode.teamID, taskID: mode.taskID })
              await teams.recordEvent(mode.teamID, "task.review_execution_restarted", {
                taskID: mode.taskID,
                previousReviewerSessionID: sessionID,
              }, mode.taskID)
            } catch (error) {
              await teams.recordEvent(mode.teamID, "task.review_recovery_failed", {
                taskID: mode.taskID,
                error: error instanceof Error ? error.message : String(error),
              }, mode.taskID)
            }
          }
        } else {
          await teams.recordEvent(mode.teamID, "team.coordinator_execution_failed", {
            error: event.type === "session.execution.failed"
              ? event.data.error.message
              : "Coordinator session was interrupted",
          })
          await teams.releaseCoordinatorSession(mode.teamID, sessionID, "execution_failed")
          const team = await teams.get(mode.teamID)
          const tasks = await teams.listTasks(mode.teamID)
          if (team.status === "running" && tasks.length > 0 &&
            tasks.every((task) => task.status === "completed")) {
            try {
              await participants.executeCoordinator({ teamID: mode.teamID, sourceSessionID: sessionID })
              await teams.recordEvent(mode.teamID, "team.coordinator_execution_restarted", {
                previousCoordinatorSessionID: sessionID,
              })
            } catch (error) {
              await teams.recordEvent(mode.teamID, "team.coordinator_recovery_failed", {
                error: error instanceof Error ? error.message : String(error),
              })
            }
          }
        }
      }
    } catch {
      // The subscription is owned by plugin setup and is expected to end on abort.
      // A transport failure must not crash the OpenCode plugin host.
    }
  })()

  return () => {
    if (watchdogTimer) clearInterval(watchdogTimer)
    controller.abort()
  }
}
