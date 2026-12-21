import type { ParticipantDefinition, TaskRecord, TeamRecord } from "../storage/state.js"

export type TaskDiagnosticCode =
  | "missing_assignee"
  | "missing_participant"
  | "ineligible_assignee"
  | "retry_limit_reached"
  | "missing_dependency"
  | "dependency_unrecoverable"
  | "dependency_cycle"

export interface TaskDiagnostic {
  taskID: string
  code: TaskDiagnosticCode
  message: string
  terminal: boolean
  relatedTaskIDs?: string[]
}

export interface TeamDiagnosticReport {
  teamID: string
  checkedAt: number
  diagnostics: TaskDiagnostic[]
  blockedTaskIDs: string[]
  retryableTaskIDs: string[]
  healthyTaskIDs: string[]
  canProgress: boolean
}

export function diagnoseTeam(
  team: TeamRecord,
  tasks: TaskRecord[],
  participants: ParticipantDefinition[] = team.participants,
): TeamDiagnosticReport {
  const byID = new Map(tasks.map((task) => [task.id, task]))
  const diagnostics: TaskDiagnostic[] = []
  const cycleMembers = findCycleMembers(tasks)

  for (const task of tasks) {
    if (["completed", "blocked", "cancelled"].includes(task.status)) continue
    const add = (code: TaskDiagnosticCode, message: string, relatedTaskIDs?: string[]) => {
      diagnostics.push({
        taskID: task.id,
        code,
        message,
        terminal: true,
        ...(relatedTaskIDs?.length ? { relatedTaskIDs } : {}),
      })
    }

    if (!task.assigneeID) add("missing_assignee", "Task has no eligible assignee; assign a Developer or custom participant.")
    else {
      const participant = participants.find((item) => item.id === task.assigneeID)
      if (!participant) add("missing_participant", `Assigned participant does not exist: ${task.assigneeID}`)
      else if (participant.role !== "developer" && participant.role !== "custom") {
        add("ineligible_assignee", "Only Developer or custom participants can execute tasks.")
      }
    }

    if (task.attempts >= team.iterationLimit && task.status !== "review") {
      add("retry_limit_reached", `Retry limit reached (${team.iterationLimit}); manual reassignment or intervention is required.`)
    }

    const missing = task.dependsOn.filter((id) => !byID.has(id))
    if (missing.length) add("missing_dependency", `Dependency record is missing: ${missing.join(", ")}`, missing)

    const unrecoverable = task.dependsOn.filter((id) => {
      const dependency = byID.get(id)
      return dependency && ["blocked", "cancelled", "failed"].includes(dependency.status)
    })
    if (unrecoverable.length) {
      add("dependency_unrecoverable", "A required dependency cannot complete in its current terminal state.", unrecoverable)
    }

    if (cycleMembers.has(task.id)) {
      add("dependency_cycle", "Task belongs to a dependency cycle and cannot become ready.", task.dependsOn)
    }
  }

  const terminalByTask = new Map<string, TaskDiagnostic>()
  for (const item of diagnostics) if (item.terminal && !terminalByTask.has(item.taskID)) terminalByTask.set(item.taskID, item)
  const blockedTaskIDs = [...terminalByTask.keys()]
  const retryableTaskIDs = tasks
    .filter((task) => ["pending", "ready", "failed"].includes(task.status) &&
      task.attempts < team.iterationLimit &&
      !terminalByTask.has(task.id))
    .map((task) => task.id)
  const healthyTaskIDs = tasks
    .filter((task) => ["running", "review", "completed"].includes(task.status) &&
      !terminalByTask.has(task.id))
    .map((task) => task.id)

  return {
    teamID: team.id,
    checkedAt: Date.now(),
    diagnostics,
    blockedTaskIDs,
    retryableTaskIDs,
    healthyTaskIDs,
    canProgress: retryableTaskIDs.length > 0 || healthyTaskIDs.some((id) => {
      const task = byID.get(id)
      return task?.status === "running" || task?.status === "review"
    }),
  }
}

function findCycleMembers(tasks: TaskRecord[]): Set<string> {
  const byID = new Map(tasks.map((task) => [task.id, task]))
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const cycles = new Set<string>()
  const stack: string[] = []

  const visit = (id: string) => {
    if (visiting.has(id)) {
      const start = stack.indexOf(id)
      for (const member of stack.slice(start)) cycles.add(member)
      return
    }
    if (visited.has(id)) return
    visiting.add(id)
    stack.push(id)
    for (const dependency of byID.get(id)?.dependsOn ?? []) {
      if (byID.has(dependency)) visit(dependency)
    }
    stack.pop()
    visiting.delete(id)
    visited.add(id)
  }

  for (const task of tasks) visit(task.id)
  return cycles
}
