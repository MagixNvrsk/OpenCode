import { Plugin, Rpc } from "@opencode/plugin"
import { resolve } from "node:path"
import { diagnoseTeam } from "./team/diagnostics.js"
import { classifyExecutionHealth } from "./team/execution-health.js"
import type { ParticipantRuntime } from "./team/participant-runtime.js"
import type { TeamManager } from "./team/manager.js"

const jsonObject = {
  type: "object",
  properties: {},
  additionalProperties: true,
} as const

const emptyInput = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const

const teamCreateInput = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    iterationLimit: { type: "integer", minimum: 1, maximum: 50 },
    executionTimeoutMs: { type: "integer", minimum: 1000, maximum: 86400000 },
    heartbeatTimeoutMs: { type: "integer", minimum: 1000, maximum: 86400000 },
    worktreeIsolation: { type: "boolean" },
  },
  required: ["name"],
  additionalProperties: false,
} as const

const teamIdInput = {
  type: "object",
  properties: { teamID: { type: "string", minLength: 1 } },
  required: ["teamID"],
  additionalProperties: false,
} as const

const teamWorktreeCleanupInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    force: { type: "boolean" },
  },
  required: ["teamID"],
  additionalProperties: false,
} as const

const participantAddInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    role: { type: "string", enum: ["developer", "reviewer", "coordinator", "custom"] },
    soulPath: { type: "string", minLength: 1 },
    model: {
      type: "object",
      properties: {
        providerID: { type: "string", minLength: 1 },
        modelID: { type: "string", minLength: 1 },
      },
      required: ["providerID", "modelID"],
      additionalProperties: false,
    },
  },
  required: ["teamID", "id", "name", "role", "soulPath"],
  additionalProperties: false,
} as const

const taskCreateInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    description: { type: "string" },
    assigneeID: { type: "string" },
    dependsOn: { type: "array", items: { type: "string" } },
    acceptanceCriteria: { type: "array", items: { type: "string" } },
    requireHumanApproval: { type: "boolean" },
  },
  required: ["teamID", "title", "description"],
  additionalProperties: false,
} as const

const taskIDInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
  },
  required: ["teamID", "taskID"],
  additionalProperties: false,
} as const

const taskAssignInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    participantID: { type: "string", minLength: 1 },
  },
  required: ["teamID", "taskID", "participantID"],
  additionalProperties: false,
} as const

const taskResultInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    result: { type: "string", minLength: 1 },
  },
  required: ["teamID", "taskID", "result"],
  additionalProperties: false,
} as const

const taskApprovalInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    actor: { type: "string", minLength: 1 },
    comment: { type: "string" },
  },
  required: ["teamID", "taskID", "actor"],
  additionalProperties: false,
} as const

const taskRejectInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    actor: { type: "string", minLength: 1 },
    comment: { type: "string", minLength: 1 },
  },
  required: ["teamID", "taskID", "actor", "comment"],
  additionalProperties: false,
} as const

const taskReviewInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    reviewerID: { type: "string", minLength: 1 },
    approved: { type: "boolean" },
    feedback: { type: "string" },
  },
  required: ["teamID", "taskID", "reviewerID", "approved"],
  additionalProperties: false,
} as const

const taskExecuteInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    taskID: { type: "string", minLength: 1 },
    sourceSessionID: { type: "string" },
    instructions: { type: "string", minLength: 1 },
  },
  required: ["teamID", "taskID"],
  additionalProperties: false,
} as const

const participantOpenInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    participantID: { type: "string", minLength: 1 },
    sourceSessionID: { type: "string" },
  },
  required: ["teamID", "participantID"],
  additionalProperties: false,
} as const

const participantSendInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    participantID: { type: "string", minLength: 1 },
    sourceSessionID: { type: "string" },
    instructions: { type: "string", minLength: 1 },
    task: { type: "string", minLength: 1 },
  },
  required: ["teamID", "participantID", "instructions", "task"],
  additionalProperties: false,
} as const

const definition = Rpc.define({
  id: "super-tools",
  methods: {
    "team.create": { input: teamCreateInput, output: jsonObject },
    "team.list": { input: emptyInput, output: jsonObject },
    "team.get": { input: teamIdInput, output: jsonObject },
    "team.diagnose": { input: teamIdInput, output: jsonObject },
    "team.inspect": { input: teamIdInput, output: jsonObject },
    "team.start": { input: teamIdInput, output: jsonObject },
    "team.cancel": { input: teamIdInput, output: jsonObject },
    "team.pause": { input: teamIdInput, output: jsonObject },
    "team.resume": { input: teamIdInput, output: jsonObject },
    "team.cleanup_worktrees": { input: teamWorktreeCleanupInput, output: jsonObject },
    "participant.add": { input: participantAddInput, output: jsonObject },
    "task.create": { input: taskCreateInput, output: jsonObject },
    "task.assign": { input: taskAssignInput, output: jsonObject },
    "task.start": { input: taskIDInput, output: jsonObject },
    "task.execute": { input: taskExecuteInput, output: jsonObject },
    "task.submit_result": { input: taskResultInput, output: jsonObject },
    "task.review": { input: taskReviewInput, output: jsonObject },
    "task.approve": { input: taskApprovalInput, output: jsonObject },
    "task.reject": { input: taskRejectInput, output: jsonObject },
    "participant.open": { input: participantOpenInput, output: jsonObject },
    "participant.send": { input: participantSendInput, output: jsonObject },
  },
  events: {},
})

export { definition as SuperToolsRpc }

type TeamCreateArgs = {
  name: string
  iterationLimit?: number
  executionTimeoutMs?: number
  heartbeatTimeoutMs?: number
  worktreeIsolation?: boolean
}
type TeamIDArgs = { teamID: string }
type TeamWorktreeCleanupArgs = TeamIDArgs & { force?: boolean }
type ParticipantAddArgs = {
  teamID: string
  id: string
  name: string
  role: "developer" | "reviewer" | "coordinator" | "custom"
  soulPath: string
  model?: { providerID: string; modelID: string }
}
type TaskCreateArgs = {
  teamID: string
  title: string
  description: string
  assigneeID?: string
  dependsOn?: string[]
  acceptanceCriteria?: string[]
  requireHumanApproval?: boolean
}
type TaskIDArgs = { teamID: string; taskID: string }
type TaskAssignArgs = TaskIDArgs & { participantID: string }
type TaskExecuteArgs = TaskIDArgs & { sourceSessionID?: string; instructions?: string }
type TaskResultArgs = TaskIDArgs & { result: string }
type TaskReviewArgs = TaskIDArgs & { reviewerID: string; approved: boolean; feedback?: string }
type TaskApprovalArgs = TaskIDArgs & { actor: string; comment?: string }
type TaskRejectArgs = TaskIDArgs & { actor: string; comment: string }
type ParticipantOpenArgs = { teamID: string; participantID: string; sourceSessionID?: string }
type ParticipantSendArgs = ParticipantOpenArgs & { instructions: string; task: string }

export async function registerSuperToolsRpc(
  context: Plugin.Context,
  teams: TeamManager,
  participants: ParticipantRuntime,
): Promise<void> {
  await context.rpc.register(definition, {
    "team.create": async (raw) => {
      const input = raw as TeamCreateArgs
      return teams.create(input)
    },
    "team.list": async () => ({ teams: await teams.list() }),
    "team.start": async (raw) => {
      const input = raw as TeamIDArgs
      const team = await teams.startTeam(input.teamID)
      const startedTasks = await participants.startReadyTasks({ teamID: input.teamID })
      return { team, startedTasks }
    },
    "team.cancel": async (raw) => {
      const input = raw as TeamIDArgs
      return participants.cancelTeam(input.teamID)
    },
    "team.pause": async (raw) => {
      const input = raw as TeamIDArgs
      return { team: await teams.pauseTeam(input.teamID) }
    },
    "team.cleanup_worktrees": async (raw) => {
      const input = raw as TeamWorktreeCleanupArgs
      return { removed: await participants.cleanupTeamWorktrees(input.teamID, input.force ?? false) }
    },
    "team.resume": async (raw) => {
      const input = raw as TeamIDArgs
      return { team: await teams.resumeTeam(input.teamID) }
    },
    "team.inspect": async (raw) => {
      const input = raw as TeamIDArgs
      const team = await teams.get(input.teamID)
      const tasks = await teams.listTasks(input.teamID)
      const events = await teams.listEvents(input.teamID)
      const relevantEvents = events.filter((event) =>
        /status_changed|deadlock|cancel|failed|blocked|timeout|timed_out|heartbeat_stale|session_invalidated|recovery|reconcil|interrupted|unavailable|permission/i.test(event.type),
      ).slice(-20).reverse()
      const stopReasons = relevantEvents.map((event) => {
        const payload = event.payload
        const detail = typeof payload.reason === "string" ? payload.reason
          : typeof payload.error === "string" ? payload.error
          : event.type === "team.status_changed"
            ? `${String(payload.from ?? "unknown")} → ${String(payload.to ?? "unknown")}`
            : typeof payload.to === "string" ? payload.to : ""
        return { type: event.type, timestamp: event.timestamp, ...(event.taskID ? { taskID: event.taskID } : {}), ...(detail ? { detail } : {}) }
      })

      const checkedAt = Date.now()
      type ExecutionSnapshot = { stage: "developer" | "reviewer" | "coordinator"; startedAt: number; heartbeatAt?: number }
      const sessionOwners = new Map<string, { owner: string; role: string; pending: boolean; execution?: ExecutionSnapshot }>()
      const addSession = (
        sessionID: string | undefined,
        owner: string,
        role: string,
        pending = false,
        execution?: ExecutionSnapshot,
      ) => {
        if (!sessionID) return
        const current = sessionOwners.get(sessionID)
        if (current) {
          if (execution) current.execution = execution
          return
        }
        sessionOwners.set(sessionID, { owner, role, pending, ...(execution ? { execution } : {}) })
      }
      for (const participant of team.participants) {
        const activeTask = tasks.find((task) => task.assigneeID === participant.id && task.status === "running")
        const execution = activeTask ? {
          stage: "developer" as const,
          startedAt: activeTask.startedAt ?? activeTask.updatedAt,
          heartbeatAt: activeTask.heartbeatAt,
        } : undefined
        addSession(participant.sessionID, participant.name, participant.role, false, execution)
        if (!participant.sessionID) addSession(participant.pendingSessionID, participant.name, participant.role, true, execution)
      }
      addSession(team.coordinatorSessionID, "Coordinator", "coordinator", false,
        team.coordinatorSessionID ? {
          stage: "coordinator", startedAt: team.coordinatorStartedAt ?? team.updatedAt,
          heartbeatAt: team.coordinatorHeartbeatAt,
        } : undefined)
      if (!team.coordinatorSessionID) addSession(team.pendingCoordinatorSessionID, "Coordinator", "coordinator", true,
        team.pendingCoordinatorSessionID ? {
          stage: "coordinator", startedAt: team.coordinatorStartedAt ?? team.updatedAt,
          heartbeatAt: team.coordinatorHeartbeatAt,
        } : undefined)
      for (const task of tasks) {
        const reviewerExecution = {
          stage: "reviewer" as const,
          startedAt: task.reviewerStartedAt ?? task.updatedAt,
          heartbeatAt: task.reviewerHeartbeatAt,
        }
        if (task.reviewerSessionID) addSession(task.reviewerSessionID, task.title, "reviewer", false, reviewerExecution)
        else addSession(task.pendingReviewerSessionID, task.title, "reviewer", true, reviewerExecution)
      }
      const sessions = await Promise.all([...sessionOwners].map(async ([sessionID, owner]) => {
        let state: "active" | "idle" | "missing" | "unavailable"
        let busyAt: number | undefined
        let idleAt: number | undefined
        let detail: string | undefined
        try {
          const session = await context.session.get({ sessionID })
          busyAt = session.time?.busy
          idleAt = session.time?.idle
          state = busyAt !== undefined && (idleAt === undefined || busyAt > idleAt) ? "active" : "idle"
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const missing = /404|not.?found|does not exist|was deleted/i.test(message)
          state = missing ? "missing" : "unavailable"
          detail = message
        }
        const execution = owner.execution
        const executionHealth = execution ? classifyExecutionHealth({
          startedAt: execution.startedAt,
          heartbeatAt: execution.heartbeatAt,
          now: checkedAt,
          executionTimeoutMs: team.executionTimeoutMs ?? 30 * 60 * 1000,
          heartbeatTimeoutMs: team.heartbeatTimeoutMs ?? 5 * 60 * 1000,
        }) : undefined
        return {
          sessionID, owner: owner.owner, role: owner.role, state,
          ...(owner.pending ? { reservation: "pending" } : {}),
          ...(busyAt !== undefined ? { busyAt } : {}),
          ...(idleAt !== undefined ? { idleAt } : {}),
          ...(execution ? {
            executionStage: execution.stage,
            executionHealth,
            startedAt: execution.startedAt,
            ...(execution.heartbeatAt !== undefined ? {
              heartbeatAt: execution.heartbeatAt,
              heartbeatAgeMs: Math.max(0, checkedAt - execution.heartbeatAt),
            } : {}),
          } : {}),
          ...(detail ? { detail } : {}),
        }
      }))

      let worktrees: Array<Record<string, unknown>> = []
      if (!team.worktreeIsolation) {
        worktrees = team.participants.map((participant) => ({
          participant: participant.name, state: "disabled",
        }))
      } else {
        try {
          const inventory = await context.worktree.list({ projectID: context.location.project.id })
          const present = new Set(inventory.map((item) => resolve(item.directory)))
          worktrees = team.participants.map((participant) => ({
            participant: participant.name,
            state: participant.role !== "developer" && participant.role !== "custom" ? "not_applicable"
              : !participant.worktreeDirectory ? "unassigned"
              : present.has(resolve(participant.worktreeDirectory)) ? "present" : "missing",
            ...(participant.worktreeDirectory ? { directory: participant.worktreeDirectory } : {}),
          }))
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          worktrees = team.participants.map((participant) => ({
            participant: participant.name, state: "unavailable",
            ...(participant.worktreeDirectory ? { directory: participant.worktreeDirectory } : {}),
            detail: message,
          }))
        }
      }
      return {
        team, tasks, checkedAt, stopReasons,
        scheduling: diagnoseTeam(team, tasks),
        sessions, worktrees,
      }
    },
    "team.get": async (raw) => {
      const input = raw as TeamIDArgs
      return { team: await teams.get(input.teamID), tasks: await teams.listTasks(input.teamID) }
    },
    "team.diagnose": async (raw) => {
      const input = raw as TeamIDArgs
      return teams.diagnoseTeam(input.teamID)
    },
    "participant.add": async (raw) => {
      const input = raw as ParticipantAddArgs
      return teams.addParticipant(input.teamID, {
        id: input.id,
        name: input.name,
        role: input.role,
        soulPath: input.soulPath,
        ...(input.model
          ? { model: { providerID: input.model.providerID, modelID: input.model.modelID } }
          : {}),
      })
    },
    "task.create": async (raw) => {
      const input = raw as TaskCreateArgs
      return teams.createTask(input.teamID, input)
    },
    "task.assign": async (raw) => {
      const input = raw as TaskAssignArgs
      const task = await teams.assignTask(input.teamID, input.taskID, input.participantID)
      const startedTasks = (await teams.get(input.teamID)).status === "running"
        ? await participants.startReadyTasks({ teamID: input.teamID })
        : []
      return { task, startedTasks }
    },
    "task.start": async (raw) => {
      const input = raw as TaskIDArgs
      return teams.startTask(input.teamID, input.taskID)
    },
    "task.execute": async (raw) => {
      const input = raw as TaskExecuteArgs
      return participants.executeTask(input)
    },
    "task.submit_result": async (raw) => {
      const input = raw as TaskResultArgs
      return teams.submitTaskResult(input.teamID, input.taskID, input.result)
    },
    "task.approve": async (raw) => {
      const input = raw as TaskApprovalArgs
      const task = await teams.approveTask(input.teamID, input.taskID, input.actor, input.comment)
      const startedTasks = (await teams.get(input.teamID)).status === "running"
        ? await participants.startReadyTasks({ teamID: input.teamID })
        : []
      const latestTeam = await teams.get(input.teamID)
      const remaining = await teams.listTasks(input.teamID)
      let coordinatorStarted = false
      if (latestTeam.status === "running" && remaining.length > 0 &&
        remaining.every((item) => item.status === "completed") && !latestTeam.coordinatorSessionID) {
        await participants.executeCoordinator({ teamID: input.teamID })
        coordinatorStarted = true
      }
      return { task, startedTasks, coordinatorStarted }
    },
    "task.reject": async (raw) => {
      const input = raw as TaskRejectArgs
      const task = await teams.rejectTask(input.teamID, input.taskID, input.actor, input.comment)
      const startedTasks = (await teams.get(input.teamID)).status === "running"
        ? await participants.startReadyTasks({ teamID: input.teamID })
        : []
      return { task, startedTasks }
    },
    "task.review": async (raw) => {
      const input = raw as TaskReviewArgs
      const reviewed = await teams.reviewTask(input.teamID, input.taskID, input)
      if (reviewed.review?.approved && reviewed.origin !== "coordinator") {
        const startedTasks = await participants.startReadyTasks({ teamID: input.teamID })
        return { task: reviewed, startedTasks }
      }
      return { task: reviewed, startedTasks: [] }
    },
    "participant.open": async (raw) => {
      const input = raw as ParticipantOpenArgs
      return { sessionID: await participants.openSession(input) }
    },
    "participant.send": async (raw) => {
      const input = raw as ParticipantSendArgs
      return participants.sendTask(input)
    },
  })
}
