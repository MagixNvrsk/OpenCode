import { describe, expect, it } from "bun:test"
import { parseCoordinatorDecision } from "./coordinator-decision.js"

describe("parseCoordinatorDecision", () => {
  it("accepts a completed team report", () => {
    expect(parseCoordinatorDecision(
      '{"outcome":"completed","summary":"All approved tasks are complete.","unresolvedItems":[]}',
    )).toEqual({
      outcome: "completed",
      summary: "All approved tasks are complete.",
      unresolvedItems: [],
    })
  })

  it("accepts a needs-attention report with actionable items", () => {
    expect(parseCoordinatorDecision(
      '```json\n{"outcome":"needs_attention","summary":"Evidence is incomplete.","unresolvedItems":["Run the Android compatibility test."]}\n```',
    )).toEqual({
      outcome: "needs_attention",
      summary: "Evidence is incomplete.",
      unresolvedItems: ["Run the Android compatibility test."],
    })
  })

  it("rejects contradictory or incomplete reports", () => {
    expect(() => parseCoordinatorDecision(
      '{"outcome":"completed","summary":"Done","unresolvedItems":["Missing test"]}',
    )).toThrow("cannot contain unresolved items")
    expect(() => parseCoordinatorDecision(
      '{"outcome":"needs_attention","summary":"Needs work","unresolvedItems":[]}',
    )).toThrow("must list at least one unresolved item")
    expect(() => parseCoordinatorDecision("Finished")).toThrow("must be a JSON object")
  })
})
