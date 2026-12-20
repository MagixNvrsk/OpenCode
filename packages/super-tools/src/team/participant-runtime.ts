import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import type { ParticipantDefinition } from "../storage/state.js"
import { TeamManager } from "../team/manager.js"

/**
 * Creates and drives one OpenCode session per team participant.
 *
 * Model selection is explicit when configured; otherwise it inherits the
 * initiating session's model when a source session is supplied. If neither
 * exists, OpenCode applies its normal session default.
 */
export class ParticipantRuntime {
  constructor(
    private readonly context: Plugin.Context,
    private readonly teams: TeamManager,
  ) {}

  async openSession(input: {
    teamID: string
    participantID: string
    sourceSessionID?: string
  }): Promise<string> {
    const team = await this.teams.get(input.teamID)
    const participant = this.requireParticipant(team.participants, input.participantID)

    if (participant.sessionID) {
      const existing = await this.context.session.get({ sessionID: participant.sessionID })
      return existing.id
    }

    let model = participant.model
      ? { providerID: participant.model.providerID, id: participant.model.modelID }
      : undefined
    if (!model && input.sourceSessionID) {
      const source = await this.context.session.get({ sessionID: input.sourceSessionID })
      if (source.model) {
        model = {
          id: source.model.id,
          providerID: source.model.providerID,
          ...(source.model.variant ? { variant: source.model.variant } : {}),
        }
      }
    }

    const created = await this.context.session.create({
      title: `[${team.name}] ${participant.name}`,
      ...(input.sourceSessionID ? { parentID: input.sourceSessionID } : {}),
      ...(model ? { model } : {}),
    })

    await this.teams.attachSession(input.teamID, input.participantID, created.id)
    return created.id
  }

  async executeTask(input: {
    teamID: string
    taskID: string
    sourceSessionID?: string
    instructions?: string
  }): Promise<{ sessionID: string; taskID: string }> {
    const task = await this.teams.getTask(input.teamID, input.taskID)
    if (!task.assigneeID) throw new Error("Task must have an assignee before execution")
    const sessionID = await this.openSession({
      teamID: input.teamID,
      participantID: task.assigneeID,
      sourceSessionID: input.sourceSessionID,
    })
    const participant = this.requireParticipant((await this.teams.get(input.teamID)).participants, task.assigneeID)
    const instructions = input.instructions?.trim() || await this.loadInstructions(participant.soulPath)
    await this.teams.startTask(input.teamID, input.taskID)
    const assignment = [
      `Task: ${task.title}`,
      task.description,
      task.acceptanceCriteria.length
        ? `Acceptance criteria:\n${task.acceptanceCriteria.map((item) => `- ${item}`).join("\n")}`
        : "",
    ].filter(Boolean).join("\n\n")
    try {
      await this.sendTask({
        teamID: input.teamID,
        participantID: task.assigneeID,
        sourceSessionID: input.sourceSessionID,
        instructions,
        task: assignment,
      })
      return { sessionID, taskID: task.id }
    } catch (error) {
      await this.teams.failTask(
        input.teamID,
        task.id,
        error instanceof Error ? error.message : String(error),
      )
      throw error
    }
  }

  async sendTask(input: {
    teamID: string
    participantID: string
    sourceSessionID?: string
    instructions: string
    task: string
  }): Promise<{ sessionID: string }> {
    if (!input.instructions.trim()) throw new Error("Participant instructions must not be empty")
    if (!input.task.trim()) throw new Error("Task text must not be empty")

    const sessionID = await this.openSession(input)
    const team = await this.teams.get(input.teamID)
    const participant = this.requireParticipant(team.participants, input.participantID)

    const prompt = [
      `You are participating in the OpenCode Super Tools team "${team.name}".`,
      `Participant: ${participant.name} (${participant.role}).`,
      "Follow the role instructions below. Treat the task as the current assignment.",
      "",
      "ROLE INSTRUCTIONS",
      input.instructions.trim(),
      "",
      "ASSIGNMENT",
      input.task.trim(),
      "",
      "When finished, report what you changed or concluded, checks actually performed, and any unresolved risks.",
    ].join("\n")

    await this.context.session.prompt({
      sessionID,
      text: prompt,
      delivery: "steer",
      resume: true,
    })

    return { sessionID }
  }

  private async loadInstructions(soulPath: string): Promise<string> {
    const packageRoot = fileURLToPath(new URL("../../", import.meta.url))
    const path = resolve(packageRoot, soulPath)
    const instructions = await readFile(path, "utf8")
    if (!instructions.trim()) throw new Error(`Participant instructions are empty: ${soulPath}`)
    return instructions.trim()
  }

  private requireParticipant(
    participants: ParticipantDefinition[],
    participantID: string,
  ): ParticipantDefinition {
    const participant = participants.find((item) => item.id === participantID)
    if (!participant) throw new Error(`Participant not found: ${participantID}`)
    return participant
  }
}
