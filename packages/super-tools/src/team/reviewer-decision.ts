export interface ReviewerDecision {
  approved: boolean
  feedback: string
}

/**
 * Parses the reviewer's machine-readable JSON decision.
 * Markdown code fences are accepted, but ambiguous prose is rejected.
 */
export function parseReviewerDecision(output: string): ReviewerDecision {
  const trimmed = output.trim()
  const fenced = trimmed.match(/^\`\`\`(?:json)?\\s*([\\s\\S]*?)\\s*\`\`\`$/i)
  const candidate = fenced?.[1]?.trim() ?? trimmed

  let value: unknown
  try {
    value = JSON.parse(candidate)
  } catch {
    throw new Error("Reviewer output must be a JSON object with decision and feedback")
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Reviewer output must be a JSON object")
  }

  const decision = (value as Record<string, unknown>).decision
  const feedback = (value as Record<string, unknown>).feedback
  if (decision !== "approved" && decision !== "rejected") {
    throw new Error('Reviewer decision must be "approved" or "rejected"')
  }
  if (typeof feedback !== "string") {
    throw new Error("Reviewer feedback must be a string")
  }
  if (decision === "rejected" && !feedback.trim()) {
    throw new Error("Rejected reviews must include actionable feedback")
  }

  return { approved: decision === "approved", feedback: feedback.trim() }
}
