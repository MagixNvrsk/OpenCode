import type { AuditEvent, ParticipantDefinition, TaskRecord, TeamRecord, TeamStatus } from "../storage/state.js"
import { StateStore } from "../storage/state.js"

export interface CreateTeamInput {
  name: string
  participants?: ParticipantDefinition[]
  iterationLimit?: number
}

export interface CreateTaskInput {
  title: string
  description: string
  assigneeID?: string
  dependsOn?: string[]
  acceptanceCriteria?: string[]
}

const TEAM_TRANSITIONS: Record<TeamStatus, readonly TeamStatus[]> = {
  idle: ["running", "cancelled"],
  running: ["paused", "completed", "failed", "cancelled"],
  paused: ["running", "cancelled"],
  completed: [],
  failed: ["running", "cancelled"],
  cancelled: [],
}

function assertNonEmpty(value: string, field: string): void {
  if (!value.trim()) throw new Error(`${field} must not be empty`)
}

export class TeamManager {
  constructor(private readonly store: StateStore) {}

  async create(input: CreateTeamInput): Promise<TeamRecord> {
    assertNonEmpty(input.name, "Team name")
    const iterationLimit = input.iterationLimit ?? 5
    if (!Number.isInteger(iterationLimit) || iterationLimit < 1 || iterationLimit > 50) {
      throw new Error("Iteration limit must be an integer between 1 and 50")
    }

    const now = Date.now()
    const team: TeamRecord = {
      id: `team_${crypto.randomUUID()}`,
      name: input.name.trim(),
      status: "idle",
      participants: input.participants ?? [],
      createdAt: now,
      updatedAt: now,
      iteration: 0,
      iterationLimit,
    }

    await this.store.saveTeam(team)
    await this.event(team.id, "team.created", { name: team.name })
    return team
  }

  async get(teamID: string): Promise<TeamRecord> {
    const team = await this.store.getTeam(teamID)
    if (!team) throw new Error(`Team not found: ${teamID}`)
    return team
  }

  list(): Promise<TeamRecord[]> {
    return this.store.listTeams()
  }

  async addParticipant(teamID: string, participant: ParticipantDefinition): Promise<TeamRecord> {
    assertNonEmpty(participant.id, "Participant ID")
    assertNonEmpty(participant.name, "Participant name")
    assertNonEmpty(participant.soulPath, "Participant soul path")

    const team = await this.get(teamID)
    if (team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot modify a ${team.status} team`)
    }
    if (team.participants.some((item) => item.id === participant.id)) {
      throw new Error(`Participant already exists: ${participant.id}`)
    }

    const updated = { ...team, participants: [...team.participants, participant], updatedAt: Date.now() }
    await this.store.saveTeam(updated)
    await this.event(teamID, "participant.added", { participantID: participant.id, role: participant.role })
    return updated
  }

  async attachSession(teamID: string, participantID: string, sessionID: string): Promise<TeamRecord> {
    const team = await this.get(teamID)
    const participant = team.participants.find((item) => item.id === participantID)
    if (!participant) throw new Error(`Participant not found: ${participantID}`)
    if (participant.sessionID && participant.sessionID !== sessionID) {
      throw new Error(`Participant already has a session: ${participant.sessionID}`)
    }

    const updated = {
      ...team,
      participants: team.participants.map((item) =>
        item.id === participantID ? { ...item, sessionID } : item,
      ),
      updatedAt: Date.now(),
    }
    await this.store.saveTeam(updated)
    await this.event(teamID, "participant.session_attached", { participantID, sessionID })
    return updated
  }

  async setStatus(teamID: string, status: TeamStatus): Promise<TeamRecord> {
    const team = await this.get(teamID)
    if (team.status === status) return team
    if (!TEAM_TRANSITIONS[team.status].includes(status)) {
      throw new Error(`Invalid team status transition: ${team.status} -> ${status}`)
    }

    const updated = { ...team, status, updatedAt: Date.now() }
    await this.store.saveTeam(updated)
    await this.event(teamID, "team.status_changed", { from: team.status, to: status })
    return updated
  }

  async createTask(teamID: string, input: CreateTaskInput): Promise<TaskRecord> {
    assertNonEmpty(input.title, "Task title")
    const team = await this.get(teamID)
    if (team.status === "completed" || team.status === "cancelled") {
      throw new Error(`Cannot add tasks to a ${team.status} team`)
    }

    const now = Date.now()
    const task: TaskRecord = {
      id: `task_${crypto.randomUUID()}`,
      teamID,
      title: input.title.trim(),
      description: input.description,
      status: "pending",
      assigneeID: input.assigneeID,
      dependsOn: input.dependsOn ?? [],
      acceptanceCriteria: input.acceptanceCriteria ?? [],
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }

    await this.store.saveTask(task)
    await this.event(teamID, "task.created", { taskID: task.id, title: task.title })
    return task
  }

  listTasks(teamID: string): Promise<TaskRecord[]> {
    return this.store.listTasks(teamID)
  }

  private async event(teamID: string, type: string, payload: Record<string, unknown>): Promise<void> {
    const event: AuditEvent = {
      id: `event_${crypto.randomUUID()}`,
      teamID,
      type,
      timestamp: Date.now(),
      payload,
    }
    await this.store.appendEvent(event)
  }
}
