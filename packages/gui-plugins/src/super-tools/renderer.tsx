import { Command, type Plugin } from "@opencode/plugin/gui"
import { SuperToolsRpc } from "@opencode/super-tools/rpc"
import type Definition from "./index"

type Choice = { value: string; title: string; description?: string }
type Team = { id: string; name: string; status: string; participants?: Participant[]; coordinatorOutcome?: string; finalReport?: string }
type Participant = { id: string; name: string; role: string }
type Task = { id: string; title: string; description?: string; status: string; assigneeID?: string; result?: string; error?: string; review?: { feedback?: string }; humanApproval?: { comment?: string } }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function string(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key]
  return typeof field === "string" ? field : undefined
}
function choices<T>(values: unknown, map: (value: Record<string, unknown>) => T | undefined): T[] {
  return Array.isArray(values) ? values.flatMap((value) => record(value) ? (map(value) ?? []) : []) : []
}
function teamChoice(value: Record<string, unknown>): Choice | undefined {
  const id = string(value, "id"), name = string(value, "name"), status = string(value, "status")
  return id && name && status ? { value: id, title: name, description: status } : undefined
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error) }

const setup: Plugin.Setup<typeof Definition> = (ctx) => {
  const rpc = () => {
    const id = ctx.servers.list().find((serverID) => ctx.servers.get(serverID)?.builtin)
    const server = id ? ctx.servers.get(id) : undefined
    return server?.client.rpc(SuperToolsRpc)
  }
  const alert = async (title: string, description: string) => ctx.dialogs.alert({ title, description })
  const prompt = async (title: string, placeholder: string): Promise<string | undefined> => {
    const value = await ctx.dialogs.prompt({ title, placeholder })
    return value?.trim() || undefined
  }

  const createTeam = async (client: NonNullable<ReturnType<typeof rpc>>) => {
    const name = await prompt(ctx.t("createTeam"), ctx.t("teamNamePlaceholder"))
    if (!name) return
    const team = await client["team.create"]({ name })
    if (!record(team) || typeof team.id !== "string") throw new Error("Team was created but its ID was not returned.")
    const defaults = [
      { id: "developer", name: "Developer", role: "developer" as const, soulPath: "agents/developer/soul.md" },
      { id: "reviewer", name: "Reviewer", role: "reviewer" as const, soulPath: "agents/reviewer/soul.md" },
      { id: "coordinator", name: "Coordinator", role: "coordinator" as const, soulPath: "agents/coordinator/soul.md" },
    ]
    for (const participant of defaults) await client["participant.add"]({ teamID: team.id, ...participant })
    await alert(ctx.t("created"), ctx.t("createdDescription").replace("{name}", name))
  }

  const addParticipant = async (client: NonNullable<ReturnType<typeof rpc>>, teamID: string) => {
    const role = await ctx.dialogs.select({
      title: ctx.t("participantRole"),
      options: [
        { value: "developer", title: "Developer" },
        { value: "reviewer", title: "Reviewer" },
        { value: "coordinator", title: "Coordinator" },
        { value: "custom", title: "Custom" },
      ],
    })
    if (!role) return
    const name = await prompt(ctx.t("participantName"), ctx.t("participantNamePlaceholder"))
    if (!name) return
    const id = (await prompt(ctx.t("participantId"), ctx.t("participantIdPlaceholder"))) ??
      name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    const soulPath = await prompt(ctx.t("soulPath"), `agents/${role}/soul.md`)
    if (!soulPath) return
    await client["participant.add"]({ teamID, id, name, role: role as "developer" | "reviewer" | "coordinator" | "custom", soulPath })
    await alert(ctx.t("saved"), ctx.t("participantAdded"))
  }

  const createTask = async (client: NonNullable<ReturnType<typeof rpc>>, teamID: string, participants: Participant[]) => {
    const title = await prompt(ctx.t("taskTitle"), ctx.t("taskTitlePlaceholder"))
    if (!title) return
    const description = await prompt(ctx.t("taskDescription"), ctx.t("taskDescriptionPlaceholder"))
    if (!description) return
    const assignees: Choice[] = [{ value: "", title: ctx.t("unassigned") },
      ...participants.filter((item) => item.role === "developer" || item.role === "custom")
        .map((item) => ({ value: item.id, title: item.name, description: item.role }))]
    const assigneeID = await ctx.dialogs.select({ title: ctx.t("taskAssignee"), options: assignees })
    if (assigneeID === undefined) return
    const approval = await ctx.dialogs.select({
      title: ctx.t("humanApproval"),
      options: [{ value: "no", title: ctx.t("no") }, { value: "yes", title: ctx.t("yes") }],
    })
    if (!approval) return
    await client["task.create"]({
      teamID, title, description,
      ...(assigneeID ? { assigneeID } : {}),
      requireHumanApproval: approval === "yes",
    })
    await alert(ctx.t("saved"), ctx.t("taskCreated"))
  }

  const openTeam = async (client: NonNullable<ReturnType<typeof rpc>>, teamID: string) => {
    const snapshot = await client["team.get"]({ teamID })
    if (!record(snapshot) || !record(snapshot.team)) throw new Error("Team details are unavailable.")
    const team = snapshot.team as unknown as Team
    const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks as Task[] : []
    const action = await ctx.dialogs.select({
      title: `${team.name} — ${team.status}`,
      options: [
        { value: "summary", title: ctx.t("teamSummary") },
        { value: "operations", title: ctx.t("teamDiagnostics") },
        { value: "participant", title: ctx.t("addParticipant") },
        { value: "task", title: ctx.t("createTask") },
        { value: "assign", title: ctx.t("assignTask") },
        { value: "start", title: ctx.t("startTeam") },
        { value: "pause", title: ctx.t("pauseTeam") },
        { value: "resume", title: ctx.t("resumeTeam") },
        { value: "cancel", title: ctx.t("cancelTeam") },
        { value: "approvals", title: ctx.t("approvals") },
        { value: "report", title: ctx.t("coordinatorReport") },
        { value: "task-details", title: ctx.t("taskDetails") },
      ],
    })
    if (!action) return
    if (action === "summary") {
      await alert(team.name, `${ctx.t("status")}: ${team.status}\n${ctx.t("participants")}: ${team.participants?.map((item) => `${item.name} (${item.role})`).join(", ") || "—"}\n${ctx.t("tasks")}: ${tasks.length}`)
    } else if (action === "operations") {
      const report = await client["team.inspect"]({ teamID })
      if (!record(report)) throw new Error("Team inspection is unavailable.")
      const lines = [`${ctx.t("status")}: ${team.status}`]
      const reasons = choices(report.stopReasons, (item) => {
        const type = string(item, "type"), detail = string(item, "detail")
        return type ? { value: type, title: type, description: detail } : undefined
      })
      lines.push("", ctx.t("stopReasons"), ...(reasons.length ? reasons.map((item) => `- ${item.title}${item.description ? `: ${item.description}` : ""}`) : [ctx.t("noStopReasons")]))
      const scheduling = record(report.scheduling) ? report.scheduling : {}
      const diagnostics = choices(scheduling.diagnostics, (item) => {
        const taskID = string(item, "taskID"), message = string(item, "message"), code = string(item, "code")
        return taskID && code ? { value: taskID + code, title: `${taskID} — ${code}`, description: message } : undefined
      })
      lines.push("", ctx.t("schedulingDiagnostics"), ...(diagnostics.length ? diagnostics.map((item) => `- ${item.title}${item.description ? `: ${item.description}` : ""}`) : [ctx.t("noSchedulingDiagnostics")]))
      const sessions = choices(report.sessions, (item) => {
        const owner = string(item, "owner"), role = string(item, "role"), state = string(item, "state"), id = string(item, "sessionID")
        const health = string(item, "executionHealth"), stage = string(item, "executionStage"), age = item.heartbeatAgeMs
        return owner && state ? { value: id ?? owner, title: `${owner} (${role ?? "participant"}): ${state}${health ? ` · ${health}` : ""}`, description: [id, stage, typeof age === "number" ? `heartbeat ${Math.round(age / 1000)}s ago` : undefined].filter(Boolean).join(" — ") } : undefined
      })
      lines.push("", ctx.t("participantSessions"), ...(sessions.length ? sessions.map((item) => `- ${item.title}${item.description ? ` — ${item.description}` : ""}`) : [ctx.t("noSessions")]))
      const worktrees = choices(report.worktrees, (item) => {
        const owner = string(item, "participant"), state = string(item, "state"), directory = string(item, "directory")
        return owner && state ? { value: owner, title: `${owner}: ${state}`, description: directory } : undefined
      })
      lines.push("", ctx.t("worktreeStatus"), ...(worktrees.length ? worktrees.map((item) => `- ${item.title}${item.description ? ` — ${item.description}` : ""}`) : [ctx.t("noWorktrees")]))
      await alert(ctx.t("teamDiagnostics"), lines.join("\n"))
    } else if (action === "participant") await addParticipant(client, teamID)
    else if (action === "task") await createTask(client, teamID, team.participants ?? [])
    else if (action === "assign") {
      const taskID = await ctx.dialogs.select({ title: ctx.t("chooseTask"), options: tasks.map((item) => ({ value: item.id, title: item.title, description: item.status })) })
      if (!taskID) return
      const assigneeID = await ctx.dialogs.select({ title: ctx.t("taskAssignee"), options: (team.participants ?? []).filter((item) => item.role === "developer" || item.role === "custom").map((item) => ({ value: item.id, title: item.name })) })
      if (!assigneeID) return
      await client["task.assign"]({ teamID, taskID, participantID: assigneeID })
      await alert(ctx.t("saved"), ctx.t("taskAssigned"))
    } else if (action === "start") {
      await client["team.start"]({ teamID }); await alert(ctx.t("saved"), ctx.t("teamStarted"))
    } else if (action === "pause") {
      await client["team.pause"]({ teamID }); await alert(ctx.t("saved"), ctx.t("teamPaused"))
    } else if (action === "resume") {
      await client["team.resume"]({ teamID }); await alert(ctx.t("saved"), ctx.t("teamResumed"))
    } else if (action === "cancel") {
      const confirm = await ctx.dialogs.select({ title: ctx.t("confirmCancel"), options: [{ value: "cancel", title: ctx.t("cancelTeam") }, { value: "keep", title: ctx.t("keepTeam") }] })
      if (confirm !== "cancel") return
      await client["team.cancel"]({ teamID }); await alert(ctx.t("saved"), ctx.t("teamCancelled"))
    } else if (action === "approvals") await openApprovals(client, teamID)
    else if (action === "report") {
      const latest = await client["team.get"]({ teamID })
      const current = record(latest) && record(latest.team) ? latest.team : {}
      await alert(ctx.t("coordinatorReport"), `${ctx.t("coordinatorOutcome")}: ${string(current, "coordinatorOutcome") ?? "—"}\n\n${string(current, "finalReport") ?? ctx.t("noCoordinatorReport")}`)
    } else if (action === "task-details") {
      const taskID = await ctx.dialogs.select({ title: ctx.t("chooseTask"), options: tasks.map((item) => ({ value: item.id, title: item.title, description: item.status })) })
      if (!taskID) return
      const task = tasks.find((item) => item.id === taskID)
      if (task) await alert(task.title, `${ctx.t("status")}: ${task.status}\n\n${task.result ?? task.error ?? task.review?.feedback ?? ctx.t("noTaskResult")}`)
    }
  }

  const openApprovals = async (client: NonNullable<ReturnType<typeof rpc>>, onlyTeamID?: string) => {
    const listed = await client["team.list"]({})
    const teams = choices(record(listed) ? listed.teams : undefined, teamChoice)
      .filter((item) => !onlyTeamID || item.value === onlyTeamID)
    if (teams.length === 0) { await alert(ctx.t("teams"), ctx.t("noTeams")); return }
    const teamID = onlyTeamID ?? await ctx.dialogs.select({ title: ctx.t("teams"), options: teams })
    if (!teamID) return
    const snapshot = await client["team.get"]({ teamID })
    const tasks = choices(record(snapshot) ? snapshot.tasks : undefined, (value) => {
      if (value.status !== "awaiting_approval") return
      const id = string(value, "id"), title = string(value, "title")
      return id && title ? { value: id, title, description: ctx.t("awaitingApproval") } : undefined
    })
    if (!tasks.length) { await alert(ctx.t("approvals"), ctx.t("noApprovals")); return }
    const taskID = await ctx.dialogs.select({ title: ctx.t("approvals"), options: tasks })
    if (!taskID) return
    const decision = await ctx.dialogs.select({ title: ctx.t("decision"), options: [{ value: "approve", title: ctx.t("approve") }, { value: "reject", title: ctx.t("reject") }] })
    if (!decision) return
    if (decision === "approve") {
      await client["task.approve"]({ teamID, taskID, actor: "Desktop user" })
      await alert(ctx.t("approvedTitle"), ctx.t("approvedDescription"))
    } else {
      const comment = await prompt(ctx.t("rejectionReason"), ctx.t("rejectionPlaceholder"))
      if (!comment) return
      await client["task.reject"]({ teamID, taskID, actor: "Desktop user", comment })
      await alert(ctx.t("rejectedTitle"), ctx.t("rejectedDescription"))
    }
  }

  const manage = async () => {
    const client = rpc()
    if (!client) { await alert(ctx.t("title"), ctx.t("unavailable")); return }
    try {
      const action = await ctx.dialogs.select({
        title: ctx.t("title"),
        options: [
          { value: "create", title: ctx.t("createTeam") },
          { value: "open", title: ctx.t("openTeam") },
          { value: "approvals", title: ctx.t("approvals") },
        ],
      })
      if (!action) return
      if (action === "create") await createTeam(client)
      else if (action === "approvals") await openApprovals(client)
      else {
        const listed = await client["team.list"]({})
        const teams = choices(record(listed) ? listed.teams : undefined, teamChoice)
        if (!teams.length) { await alert(ctx.t("teams"), ctx.t("noTeams")); return }
        const teamID = await ctx.dialogs.select({ title: ctx.t("openTeam"), options: teams })
        if (teamID) await openTeam(client, teamID)
      }
    } catch (error) { await alert(ctx.t("failed"), errorText(error)) }
  }

  ctx.add(Command, () => ({
    id: "manage",
    title: ctx.t("manageCommand"),
    description: ctx.t("manageDescription"),
    group: ctx.t("title"),
    keywords: "team participant task start pause resume cancel coordinator report",
    run: () => void manage(),
  }))
}
export default setup
