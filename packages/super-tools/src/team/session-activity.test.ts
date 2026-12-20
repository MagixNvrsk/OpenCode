import { describe, expect, it } from "bun:test"
import { isSessionExecutionActive } from "./session-activity.js"

describe("isSessionExecutionActive", () => {
  it("treats a busy timestamp without an idle timestamp as active", () => {
    expect(isSessionExecutionActive({ busy: new Date(200), idle: undefined })).toBe(true)
  })

  it("treats a newer busy timestamp as active", () => {
    expect(isSessionExecutionActive({ busy: new Date(300), idle: new Date(200) })).toBe(true)
  })

  it("treats a terminal execution as inactive", () => {
    expect(isSessionExecutionActive({ busy: new Date(200), idle: new Date(300) })).toBe(false)
  })

  it("treats a session without an execution timestamp as inactive", () => {
    expect(isSessionExecutionActive({})).toBe(false)
  })
})
