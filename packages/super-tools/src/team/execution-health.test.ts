import { describe, expect, it } from "bun:test"
import { classifyExecutionHealth } from "./execution-health.js"

describe("execution heartbeat health", () => {
  const base = {
    startedAt: 1_000,
    heartbeatAt: 9_000,
    now: 10_000,
    executionTimeoutMs: 30_000,
    heartbeatTimeoutMs: 5_000,
  }

  it("treats recent activity as healthy", () => {
    expect(classifyExecutionHealth(base)).toBe("healthy")
  })

  it("flags stale activity without declaring a live session timed out", () => {
    expect(classifyExecutionHealth({ ...base, heartbeatAt: 4_999 })).toBe("heartbeat_stale")
  })

  it("uses the hard deadline even when heartbeats are recent", () => {
    expect(classifyExecutionHealth({ ...base, now: 31_000, heartbeatAt: 30_999 })).toBe("timed_out")
  })

  it("uses execution start as the initial heartbeat", () => {
    expect(classifyExecutionHealth({ ...base, heartbeatAt: undefined, now: 7_000 })).toBe("heartbeat_stale")
  })
})
