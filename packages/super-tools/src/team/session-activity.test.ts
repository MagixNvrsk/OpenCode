import { describe, expect, it } from "bun:test"
import { isSessionExecutionActive } from "./session-activity.js"

const timestamp = (epochMillis: number) => ({ epochMillis })

describe("isSessionExecutionActive", () => {
  it("treats a busy timestamp without an idle timestamp as active", () => {
    expect(isSessionExecutionActive({ busy: timestamp(200) })).toBe(true)
  })

  it("treats a newer busy timestamp as active", () => {
    expect(isSessionExecutionActive({ busy: timestamp(300), idle: timestamp(200) })).toBe(true)
  })

  it("treats a terminal execution as inactive", () => {
    expect(isSessionExecutionActive({ busy: timestamp(200), idle: timestamp(300) })).toBe(false)
  })

  it("treats equal busy and idle timestamps as terminal", () => {
    expect(isSessionExecutionActive({ busy: timestamp(200), idle: timestamp(200) })).toBe(false)
  })

  it("treats a session without an execution timestamp as inactive", () => {
    expect(isSessionExecutionActive({})).toBe(false)
  })
})
