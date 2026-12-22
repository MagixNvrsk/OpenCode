export type ExecutionHealth = "healthy" | "heartbeat_stale" | "timed_out"

export interface ExecutionHealthInput {
  startedAt: number
  heartbeatAt?: number
  now: number
  executionTimeoutMs: number
  heartbeatTimeoutMs: number
}

/** A stale heartbeat is not proof of deadlock: long tool calls may emit no text events. */
export function classifyExecutionHealth(input: ExecutionHealthInput): ExecutionHealth {
  if (input.now - input.startedAt >= input.executionTimeoutMs) return "timed_out"
  const lastHeartbeat = input.heartbeatAt ?? input.startedAt
  if (input.now - lastHeartbeat >= input.heartbeatTimeoutMs) return "heartbeat_stale"
  return "healthy"
}
