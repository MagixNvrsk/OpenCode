export interface CoordinatorDecision {
  outcome: "completed" | "needs_attention"
  summary: string
  unresolvedItems: string[]
}

export function parseCoordinatorDecision(output: string): CoordinatorDecision {
  const trimmed = output.trim()
  let candidate = trimmed
  if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
    const firstLineEnd = trimmed.indexOf("\n")
    if (firstLineEnd < 0) throw new Error("Coordinator output contains an empty code fence")
    candidate = trimmed.slice(firstLineEnd + 1, -3).trim()
  }

  let value: unknown
  try {
    value = JSON.parse(candidate)
  } catch {
    throw new Error("Coordinator output must be a JSON object with outcome, summary, and unresolvedItems")
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Coordinator output must be a JSON object")
  }

  const record = value as Record<string, unknown>
  if (record.outcome !== "completed" && record.outcome !== "needs_attention") {
    throw new Error('Coordinator outcome must be "completed" or "needs_attention"')
  }
  if (typeof record.summary !== "string" || !record.summary.trim()) {
    throw new Error("Coordinator summary must be a non-empty string")
  }
  if (!Array.isArray(record.unresolvedItems) || !record.unresolvedItems.every(
    (item) => typeof item === "string" && item.trim().length > 0,
  )) {
    throw new Error("Coordinator unresolvedItems must be an array of non-empty strings")
  }
  if (record.outcome === "completed" && record.unresolvedItems.length > 0) {
    throw new Error("Completed coordinator decisions cannot contain unresolved items")
  }
  if (record.outcome === "needs_attention" && record.unresolvedItems.length === 0) {
    throw new Error("needs_attention decisions must list at least one unresolved item")
  }

  return {
    outcome: record.outcome,
    summary: record.summary.trim(),
    unresolvedItems: record.unresolvedItems.map((item) => item.trim()),
  }
}
