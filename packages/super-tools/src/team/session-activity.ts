/**
 * Session.Info exposes busy and idle as millisecond timestamps. A newer
 * busy timestamp (or no idle timestamp yet) means execution is still active.
 */
export function isSessionExecutionActive(time: {
  busy?: number
  idle?: number
}): boolean {
  if (time.busy === undefined) return false
  return time.idle === undefined || time.busy > time.idle
}
