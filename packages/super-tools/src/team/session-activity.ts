/**
 * Session.Info stores timestamps as Effect DateTime.Utc values. The busy
 * timestamp newer than idle (or no idle timestamp yet) means the session still
 * has an execution in progress, including one resumed at startup.
 */
export function isSessionExecutionActive(time: {
  busy?: { epochMillis: number }
  idle?: { epochMillis: number }
}): boolean {
  if (!time.busy) return false
  return !time.idle || time.busy.epochMillis > time.idle.epochMillis
}
