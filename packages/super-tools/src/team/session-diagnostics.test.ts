import { describe, expect, it } from "bun:test"
import { classifyExecutionHealth } from "./execution-health.js"
import { classifySessionActivity, classifySessionLookupError } from "./session-diagnostics.js"

describe("team inspection session diagnostics", () => {
  const execution = {
    startedAt: 1_000,
    now: 10_000,
    executionTimeoutMs: 30_000,
    heartbeatTimeoutMs: 5_000,
  }

  it("reports a stale heartbeat independently from session availability", () => {
    expect(classifyExecutionHealth({ ...execution, heartbeatAt: 4_999 })).toBe("heartbeat_stale")
    expect(classifySessionActivity(9_000, 8_000)).toBe("active")
  })

  it("reports an execution timeout even when the heartbeat is recent", () => {
    expect(classifyExecutionHealth({
      ...execution,
      now: 31_000,
      heartbeatAt: 30_999,
    })).toBe("timed_out")
  })

  it("distinguishes an unavailable session API from an execution timeout", () => {
    expect(classifySessionLookupError(new Error("connection refused"))).toEqual({
      state: "unavailable",
      detail: "connection refused",
    })
    expect(classifyExecutionHealth({
      ...execution,
      now: 31_000,
      heartbeatAt: 30_999,
    })).toBe("timed_out")
  })

  it("recognizes a confirmed missing session", () => {
    expect(classifySessionLookupError(new Error("Session not found (404)")).state).toBe("missing")
  })

  it("classifies idle and active session timestamps", () => {
    expect(classifySessionActivity(10_000, 10_000)).toBe("idle")
    expect(classifySessionActivity(10_001, 10_000)).toBe("active")
    expect(classifySessionActivity(undefined, undefined)).toBe("idle")
  })
})
