export interface CoordinatorFollowUp {
  title: string
  description: string
  acceptanceCriteria: string[]
}

export interface CoordinatorDecision {
  outcome: "completed" | "needs_attention"
  summary: string
  unresolvedItems: string[]
  followUpTasks: CoordinatorFollowUp[]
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
    throw new Error("Coordinator output must be a JSON object with outcome, summary, unresolvedItems, and followUpTasks")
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
  if (!Array.isArray(record.followUpTasks) || record.followUpTasks.length > 10) {
    throw new Error("Coordinator followUpTasks must be an array containing at most 10 tasks")
  }

  const followUpTasks = record.followUpTasks.map((item, index): CoordinatorFollowUp => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`Coordinator follow-up task ${index + 1} must be an object`)
    }
    const task = item as Record<string, unknown>
    if (typeof task.title !== "string" || !task.title.trim()) {
      throw new Error(`Coordinator follow-up task ${index + 1} needs a title`)
    }
    if (typeof task.description !== "string" || !task.description.trim()) {
      throw new Error(`Coordinator follow-up task ${index + 1} needs a description`)
    }
    if (!Array.isArray(task.acceptanceCriteria) || !task.acceptanceCriteria.every(
      (criterion) => typeof criterion === "string" && criterion.trim().length > 0,
    )) {
      throw new Error(`Coordinator follow-up task ${index + 1} needs an array of non-empty acceptance criteria`)
    }
    return {
      title: task.title.trim(),
      description: task.description.trim(),
      acceptanceCriteria: task.acceptanceCriteria.map((criterion: string) => criterion.trim()),
    }
  })

  if (record.outcome === "completed" &&
    (record.unresolvedItems.length > 0 || followUpTasks.length > 0)) {
    throw new Error("Completed coordinator decisions cannot contain unresolved items or follow-up tasks")
  }
  if (record.outcome === "needs_attention" &&
    record.unresolvedItems.length === 0 && followUpTasks.length === 0) {
    throw new Error("needs_attention decisions must list unresolved items or propose follow-up tasks")
  }

  return {
    outcome: record.outcome,
    summary: record.summary.trim(),
    unresolvedItems: record.unresolvedItems.map((item) => item.trim()),
    followUpTasks,
  }
}
