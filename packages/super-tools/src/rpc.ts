import { Plugin, Rpc } from "@opencode/plugin"
import type { ParticipantRuntime } from "./team/participant-runtime.js"
import type { TeamManager } from "./team/manager.js"

const jsonObject = {
  type: "object",
  properties: {},
  additionalProperties: true,
} as const

const teamCreateInput = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1 },
    iterationLimit: { type: "integer", minimum: 1, maximum: 50 },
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

const taskCreateInput = {
  type: "object",
  properties: {
    teamID: { type: "string", minLength: 1 },
    title: { type: "string", minLength: 1 },
    description: { type: "string" },
    assigneeID: { type: "string" },
    acceptanceCriteria: { type: "array", items: { type: "string" } },
  },
  required: ["teamID", "title", "description"],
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
    "team.list": { input: teamIdInput, output: jsonObject },
    "task.create": { input: taskCreateInput, output: jsonObject },
    "participant.open": { input: participantOpenInput, output: jsonObject },
    "participant.send": { input: participantSendInput, output: jsonObject },
  },
  events: {},
})

type TeamCreateArgs = { name: string; iterationLimit?: number }
type TeamIDArgs = { teamID: string }
type TaskCreateArgs = {
  teamID: string
  title: string
  description: string
  assigneeID?: string
  acceptanceCriteria?: string[]
}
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
    "team.list": async (raw) => {
      const input = raw as TeamIDArgs
      return { team: await teams.get(input.teamID), tasks: await teams.listTasks(input.teamID) }
    },
    "task.create": async (raw) => {
      const input = raw as TaskCreateArgs
      return teams.createTask(input.teamID, input)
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
