/**
 * Session.Info keeps the last execution start and terminal idle timestamp.
 * A busy timestamp newer than idle (or no idle timestamp yet) means the
 * session still has an execution in progress, including one resumed at startup.
 */
export function isSessionExecutionActive(time: { busy?: Date; idle?: Date }): boolean {
  if (!time.busy) return false
  return !time.idle || time.busy.getTime() > time.idle.getTime()
}
