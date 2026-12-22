import { describe, expect, it } from "bun:test"
import { parseCoordinatorDecision } from "./coordinator-decision.js"

describe("parseCoordinatorDecision", () => {
  it("accepts a completed team report", () => {
    expect(parseCoordinatorDecision(
      '{"outcome":"completed","summary":"All approved tasks are complete.","unresolvedItems":[],"followUpTasks":[]}',
    )).toEqual({
      outcome: "completed",
      summary: "All approved tasks are complete.",
      unresolvedItems: [],
      followUpTasks: [],
    })
  })

  it("accepts a needs-attention report with actionable items", () => {
    expect(parseCoordinatorDecision(
      '```json\n{"outcome":"needs_attention","summary":"Evidence is incomplete.","unresolvedItems":["Compatibility evidence is missing."],"followUpTasks":[{"title":"Run compatibility tests","description":"Execute the Android compatibility suite and record the results.","acceptanceCriteria":["The test command and environment are documented.","All failures are triaged."]}]}\n```',
    )).toEqual({
      outcome: "needs_attention",
      summary: "Evidence is incomplete.",
      unresolvedItems: ["Compatibility evidence is missing."],
      followUpTasks: [{
        title: "Run compatibility tests",
        description: "Execute the Android compatibility suite and record the results.",
        acceptanceCriteria: [
          "The test command and environment are documented.",
          "All failures are triaged.",
        ],
      }],
    })
  })

  it("rejects contradictory or incomplete reports", () => {
    expect(() => parseCoordinatorDecision(
      '{"outcome":"completed","summary":"Done","unresolvedItems":["Missing test"],"followUpTasks":[]}',
    )).toThrow("cannot contain unresolved items")
    expect(() => parseCoordinatorDecision(
      '{"outcome":"needs_attention","summary":"Needs work","unresolvedItems":[],"followUpTasks":[]}',
    )).toThrow("must list unresolved items")
    expect(() => parseCoordinatorDecision(
      '{"outcome":"needs_attention","summary":"Needs work","unresolvedItems":["Missing test"],"followUpTasks":[{"title":"Bad task","description":"","acceptanceCriteria":[] }]}',
    )).toThrow("needs a description")
    expect(() => parseCoordinatorDecision("Finished")).toThrow("must be a JSON object")
  })
})
