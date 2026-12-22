export type SessionLookupState = "missing" | "unavailable"

export function classifySessionActivity(busyAt?: number, idleAt?: number): "active" | "idle" {
  return busyAt !== undefined && (idleAt === undefined || busyAt > idleAt) ? "active" : "idle"
}

/** A missing session is a confirmed lookup result; other API failures are unavailable, not missing. */
export function classifySessionLookupError(error: unknown): { state: SessionLookupState; detail: string } {
  const detail = error instanceof Error ? error.message : String(error)
  return {
    state: /404|not.?found|does not exist|was deleted/i.test(detail) ? "missing" : "unavailable",
    detail,
  }
}
