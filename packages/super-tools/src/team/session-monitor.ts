import type { Plugin } from "@opencode/plugin"
import type { TeamManager } from "./manager.js"

/**
 * Collects assistant text from OpenCode's durable session events and attaches
 * the completed output to the running task assigned to that participant.
 */
export function monitorParticipantSessions(
  context: Pick<Plugin.Context, "event">,
  teams: TeamManager,
): () => void {
  const controller = new AbortController()
  const buffers = new Map<string, Map<string, { created: number; text: string }>>()

  void (async () => {
    try {
      for await (const event of context.event.subscribe({
        types: [
          "session.execution.started",
          "session.message.content.updated",
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
        ],
        signal: controller.signal,
      })) {
        if (controller.signal.aborted) break

        if (event.type === "session.execution.started") {
          const active = await teams.findRunningTaskBySession(event.data.sessionID)
          if (active) buffers.set(event.data.sessionID, new Map())
          else buffers.delete(event.data.sessionID)
          continue
        }

        if (event.type === "session.message.content.updated") {
          if (!buffers.has(event.data.sessionID)) continue
          const content = event.data.content
          const text = content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("")
          const buffer = buffers.get(event.data.sessionID) ?? new Map()
          buffer.set(event.data.messageID, { created: event.created, text })
          buffers.set(event.data.sessionID, buffer)
          continue
        }

        const sessionID = event.data.sessionID
        const running = await teams.findRunningTaskBySession(sessionID)
        if (!running) {
          buffers.delete(sessionID)
          continue
        }

        if (event.type === "session.execution.succeeded") {
          const result = [...(buffers.get(sessionID)?.values() ?? [])]
            .sort((left, right) => left.created - right.created)
            .map((item) => item.text.trim())
            .filter(Boolean)
            .join("\n\n")
          if (result) {
            await teams.submitTaskResult(running.teamID, running.task.id, result)
          } else {
            await teams.failTask(running.teamID, running.task.id, "Session completed without an assistant text result")
          }
          buffers.delete(sessionID)
          continue
        }

        if (event.type === "session.execution.failed") {
          await teams.failTask(running.teamID, running.task.id, event.data.error.message)
        } else {
          await teams.failTask(running.teamID, running.task.id, "Participant session was interrupted")
        }
        buffers.delete(sessionID)
      }
    } catch {
      // The subscription is owned by plugin setup and is expected to end on abort.
      // A transport failure must not crash the OpenCode plugin host.
    }
  })()

  return () => controller.abort()
}
