import type { Plugin } from "@opencode/plugin"

export type TeamStatus = "idle" | "running" | "paused" | "completed" | "failed" | "cancelled"
export type TaskStatus = "pending" | "ready" | "running" | "review" | "awaiting_approval" | "blocked" | "completed" | "failed" | "cancelled"
export type ParticipantRole = "developer" | "reviewer" | "coordinator" | "custom"

export interface ParticipantDefinition {
  id: string
  name: string
  role: ParticipantRole
  soulPath: string
  /** Omit to inherit the model selected by the initiating session. */
  model?: { providerID: string; modelID: string }
  sessionID?: string
  /** Reserved before session.create so retries reuse the same OpenCode ID. */
  pendingSessionID?: string
  /** Monotonic generation used to derive a stable reservation ID across runtimes. */
  sessionGeneration?: number
  /** Dedicated Git Worktree used by this participant when team isolation is enabled. */
  worktreeDirectory?: string
}

export interface TeamRecord {
  id: string
  name: string
  status: TeamStatus
  participants: ParticipantDefinition[]
  createdAt: number
  updatedAt: number
  iteration: number
  iterationLimit: number
  /** Maximum wall-clock duration for each participant execution. */
  executionTimeoutMs?: number
  /** Stale activity triggers a liveness probe, not immediate termination. */
  heartbeatTimeoutMs?: number
  /** Create one Git Worktree per Developer/custom participant. */
  worktreeIsolation?: boolean
  coordinatorSessionID?: string
  /** Reserved before Coordinator session creation for idempotent restart recovery. */
  pendingCoordinatorSessionID?: string
  /** Monotonic generation used to derive a stable Coordinator reservation ID. */
  coordinatorSessionGeneration?: number
  /** Stable prompt ID reused when Coordinator dispatch outcome is ambiguous. */
  coordinatorMessageID?: string
  coordinatorStartedAt?: number
  coordinatorHeartbeatAt?: number
  coordinatorOutcome?: "completed" | "needs_attention"
  finalReport?: string
}

export interface TaskRecord {
  id: string
  teamID: string
  title: string
  description: string
  status: TaskStatus
  assigneeID?: string
  dependsOn: string[]
  acceptanceCriteria: string[]
  /** Require an explicit human decision after the automated Reviewer approves. */
  requireHumanApproval?: boolean
  /** Durable human decision, distinct from the automated Reviewer verdict. */
  humanApproval?: { approved: boolean; actor: string; comment: string; decidedAt: number }
  attempts: number
  /** Stable OpenCode message ID reused when delivery outcome is ambiguous across restarts. */
  dispatchMessageID?: string
  result?: string
  error?: string
  review?: { approved: boolean; feedback: string; reviewedAt: number }
  reviewerID?: string
  reviewerSessionID?: string
  /** Reserved before Reviewer session creation for idempotent restart recovery. */
  pendingReviewerSessionID?: string
  /** Monotonic generation used to derive a stable Reviewer reservation ID. */
  reviewerSessionGeneration?: number
  /** Stable prompt ID reused when Reviewer dispatch outcome is ambiguous. */
  reviewerMessageID?: string
  /** Marks tasks proposed by the Coordinator for automatic execution. */
  origin?: "coordinator"
  /** Source session makes partially persisted follow-up batches resumable. */
  coordinatorSessionID?: string
  /** Stable position within the originating Coordinator decision. */
  coordinatorFollowUpIndex?: number
  startedAt?: number
  heartbeatAt?: number
  reviewerStartedAt?: number
  reviewerHeartbeatAt?: number
  finishedAt?: number
  createdAt: number
  updatedAt: number
}

export interface AuditEvent {
  id: string
  teamID: string
  taskID?: string
  type: string
  timestamp: number
  payload: Record<string, unknown>
}

const PREFIX = "super-tools:v1:"
const TEAM_PREFIX = `${PREFIX}team:`
const TASK_PREFIX = `${PREFIX}task:`
const EVENT_PREFIX = `${PREFIX}event:`

/**
 * Durable storage adapter. Values are JSON-serialized by the host plugin storage.
 * The adapter intentionally keeps storage access behind a small typed boundary.
 */
export class StateStore {
  constructor(private readonly storage: Plugin.Context["storage"]) {}

  async get<T>(key: string): Promise<T | undefined> {
    return (await this.storage.get(key)) as T | undefined
  }

  async set<T>(key: string, value: T): Promise<void> {
    await this.storage.set(key, value as Parameters<Plugin.Context["storage"]["set"]>[1])
  }

  async remove(key: string): Promise<void> {
    await this.storage.remove(key)
  }

  async saveTeam(team: TeamRecord): Promise<void> {
    await this.set(`${TEAM_PREFIX}${team.id}`, team)
  }

  async getTeam(id: string): Promise<TeamRecord | undefined> {
    return this.get<TeamRecord>(`${TEAM_PREFIX}${id}`)
  }

  async listTeams(): Promise<TeamRecord[]> {
    const result = await this.storage.scan({ prefix: TEAM_PREFIX, limit: 500 })
    return result.entries.map((entry) => entry.value as unknown as TeamRecord)
  }

  async saveTask(task: TaskRecord): Promise<void> {
    await this.set(`${TASK_PREFIX}${task.teamID}:${task.id}`, task)
  }

  async getTask(teamID: string, taskID: string): Promise<TaskRecord | undefined> {
    return this.get<TaskRecord>(`${TASK_PREFIX}${teamID}:${taskID}`)
  }

  async listTasks(teamID: string): Promise<TaskRecord[]> {
    const result = await this.storage.scan({ prefix: `${TASK_PREFIX}${teamID}:`, limit: 1000 })
    return result.entries.map((entry) => entry.value as unknown as TaskRecord)
  }

  async appendEvent(event: AuditEvent): Promise<void> {
    const key = `${EVENT_PREFIX}${event.teamID}:${String(event.timestamp).padStart(16, "0")}:${event.id}`
    await this.set(key, event)
  }

  async listEvents(teamID: string): Promise<AuditEvent[]> {
    const result = await this.storage.scan({ prefix: `${EVENT_PREFIX}${teamID}:`, limit: 2000 })
    return result.entries
      .map((entry) => entry.value as unknown as AuditEvent)
      .sort((left, right) => left.timestamp - right.timestamp)
  }
}
