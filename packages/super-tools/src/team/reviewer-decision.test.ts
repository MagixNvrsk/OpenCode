import { describe, expect, it } from "bun:test"
import { parseReviewerDecision } from "./reviewer-decision.js"

describe("parseReviewerDecision", () => {
  it("parses an approved JSON decision", () => {
    expect(parseReviewerDecision('{"decision":"approved","feedback":"All criteria met."}')).toEqual({
      approved: true,
      feedback: "All criteria met.",
    })
  })

  it("accepts a fenced JSON response", () => {
    expect(parseReviewerDecision('```json\n{"decision":"rejected","feedback":"Add a regression test."}\n```')).toEqual({
      approved: false,
      feedback: "Add a regression test.",
    })
  })

  it("rejects ambiguous prose and malformed decisions", () => {
    expect(() => parseReviewerDecision("Looks good to me")).toThrow("must be a JSON object")
    expect(() => parseReviewerDecision('{"decision":"maybe","feedback":"Unsure"}')).toThrow(
      'must be "approved" or "rejected"',
    )
    expect(() => parseReviewerDecision('{"decision":"rejected","feedback":"  "}')).toThrow(
      "must include actionable feedback",
    )
  })
})
