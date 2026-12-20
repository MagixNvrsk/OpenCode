import { describe, expect, it } from "bun:test"
import { extractSessionAssistantText } from "./session-transcript.js"

describe("extractSessionAssistantText", () => {
  it("collects assistant text while excluding reasoning and tool output", () => {
    const result = extractSessionAssistantText([
      {
        type: "assistant",
        time: { created: 100 },
        content: [
          { type: "reasoning", text: "private reasoning" },
          { type: "text", text: "Implemented the feature." },
          { type: "tool", text: "tool output" },
        ],
      },
      {
        type: "assistant",
        time: { created: 101 },
        content: [{ type: "text", text: "Tests passed." }],
      },
      { type: "user", time: { created: 90 }, text: "Do the work" },
    ])
    expect(result).toBe("Implemented the feature.\n\nTests passed.")
  })

  it("filters earlier assistant messages from reused Developer sessions", () => {
    const result = extractSessionAssistantText([
      { type: "assistant", time: { created: 100 }, content: [{ type: "text", text: "Previous task" }] },
      { type: "assistant", time: { created: 300 }, content: [{ type: "text", text: "Current task" }] },
    ], 200)
    expect(result).toBe("Current task")
  })

  it("preserves chronological message order", () => {
    const result = extractSessionAssistantText([
      { type: "assistant", time: { created: 300 }, content: [{ type: "text", text: "Second" }] },
      { type: "assistant", time: { created: 200 }, content: [{ type: "text", text: "First" }] },
    ])
    expect(result).toBe("First\n\nSecond")
  })

  it("returns an empty result when no assistant text is present", () => {
    expect(extractSessionAssistantText([
      { type: "assistant", time: { created: 100 }, content: [{ type: "reasoning", text: "hidden" }] },
      { type: "user", time: { created: 90 }, text: "Prompt" },
    ])).toBe("")
  })
})
