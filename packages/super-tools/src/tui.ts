import { Plugin } from "@opencode/plugin/tui"
import { SuperToolsRpc } from "./rpc.js"

type Choice = { readonly title: string; readonly value: string; readonly description?: string }
type Team = { id: string; name: string; status: string; participants?: Participant[]; coordinatorOutcome?: string; finalReport?: string }
type Participant = { id: string; name: string; role: string }
type Task = { id: string; title: string; status: string; result?: string; error?: string; review?: { feedback?: string } }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function field(value: Record<string, unknown>, key: string): string | undefined {
  return typeof value[key] === "string" ? value[key] as string : undefined
}
function mapped<T>(values: unknown, map: (value: Record<string, unknown>) => T | undefined): T[] {
  return Array.isArray(values) ? values.flatMap((value) => record(value) ? (map(value) ?? []) : []) : []
}
function teamChoice(value: Record<string, unknown>): Choice | undefined {
  const id = field(value, "id"), name = field(value, "name"), status = field(value, "status")
  return id && name && status ? { value: id, title: name, description: status } : undefined
}
function failure(error: unknown): string { return error instanceof Error ? error.message : String(error) }

export default Plugin.define({
  id: "opencode.super-tools",
  setup(context) {
    const rpc = context.client.rpc(SuperToolsRpc)
    const alert = (title: string, message: string) => context.ui.dialog.alert({ title, message })
    const prompt = async (title: string, placeholder: string) => {
      const value = await context.ui.dialog.prompt({ title, placeholder })
      return value?.trim() || undefined
    }

    const createTeam = async () => {
      const name = await prompt("Create team", "Team name")
      if (!name) return
      const team = await rpc["team.create"]({ name })
      if (!record(team) || typeof team.id !== "string") throw new Error("Team created without an ID.")
      for (const participant of [
        { id: "developer", name: "Developer", role: "developer" as const, soulPath: "agents/developer/soul.md" },
        { id: "reviewer", name: "Reviewer", role: "reviewer" as const, soulPath: "agents/reviewer/soul.md" },
        { id: "coordinator", name: "Coordinator", role: "coordinator" as const, soulPath: "agents/coordinator/soul.md" },
      ]) await rpc["participant.add"]({ teamID: team.id, ...participant })
      await alert("Team created", `${name}: Developer, Reviewer and Coordinator are ready.`)
    }

    const addParticipant = async (teamID: string) => {
      const role = await context.ui.dialog.select({ title: "Participant role", options: [
        { value: "developer", title: "Developer" }, { value: "reviewer", title: "Reviewer" },
        { value: "coordinator", title: "Coordinator" }, { value: "custom", title: "Custom" },
      ] })
      if (!role) return
      const name = await prompt("Participant name", "Name")
      if (!name) return
      const id = (await prompt("Participant ID", "Unique ID")) ?? name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
      const soulPath = await prompt("Role instructions path", `agents/${role}/soul.md`)
      if (!soulPath) return
      await rpc["participant.add"]({ teamID, id, name, role: role as "developer" | "reviewer" | "coordinator" | "custom", soulPath })
      context.ui.toast.show({ title: "Participant added", message: name, variant: "success" })
    }

    const createTask = async (teamID: string, participants: Participant[]) => {
      const title = await prompt("Task title", "What should be done?")
      if (!title) return
      const description = await prompt("Task description", "Describe the expected work")
      if (!description) return
      const assignees: Choice[] = [{ value: "", title: "Leave unassigned" }, ...participants
        .filter((item) => item.role === "developer" || item.role === "custom")
        .map((item) => ({ value: item.id, title: item.name, description: item.role }))]
      const assigneeID = await context.ui.dialog.select({ title: "Assign task", options: assignees })
      if (assigneeID === undefined) return
      const approval = await context.ui.dialog.select({ title: "Require human approval after review?", options: [
        { value: "no", title: "No" }, { value: "yes", title: "Yes" },
      ] })
      if (!approval) return
      await rpc["task.create"]({ teamID, title, description, ...(assigneeID ? { assigneeID } : {}), requireHumanApproval: approval === "yes" })
      context.ui.toast.show({ title: "Task created", message: title, variant: "success" })
    }

    const approvals = async (teamID?: string) => {
      const listed = await rpc["team.list"]({})
      const teams = mapped(record(listed) ? listed.teams : undefined, teamChoice).filter((item) => !teamID || item.value === teamID)
      if (!teams.length) { await alert("Super Tools", "No teams are available."); return }
      const selectedTeam = teamID ?? await context.ui.dialog.select({ title: "Choose a team", options: teams })
      if (!selectedTeam) return
      const snapshot = await rpc["team.get"]({ teamID: selectedTeam })
      const tasks = mapped(record(snapshot) ? snapshot.tasks : undefined, (value) => {
        if (value.status !== "awaiting_approval") return
        const id = field(value, "id"), title = field(value, "title")
        return id && title ? { value: id, title, description: "Awaiting human approval" } : undefined
      })
      if (!tasks.length) { await alert("Approvals", "No tasks are awaiting human approval."); return }
      const taskID = await context.ui.dialog.select({ title: "Choose task", options: tasks })
      if (!taskID) return
      const decision = await context.ui.dialog.select({ title: "Human decision", options: [
        { value: "approve", title: "Approve" }, { value: "reject", title: "Reject" },
      ] })
      if (!decision) return
      if (decision === "approve") {
        await rpc["task.approve"]({ teamID: selectedTeam, taskID, actor: "TUI user" })
        context.ui.toast.show({ title: "Task approved", message: "Approval recorded.", variant: "success" })
      } else {
        const comment = await prompt("Reason for rejection", "Describe what needs to change")
        if (!comment) return
        await rpc["task.reject"]({ teamID: selectedTeam, taskID, actor: "TUI user", comment })
        context.ui.toast.show({ title: "Task returned for revision", message: comment, variant: "success" })
      }
    }

    const openTeam = async (teamID: string) => {
      const snapshot = await rpc["team.get"]({ teamID })
      if (!record(snapshot) || !record(snapshot.team)) throw new Error("Team details unavailable.")
      const team = snapshot.team as unknown as Team
      const tasks = Array.isArray(snapshot.tasks) ? snapshot.tasks as Task[] : []
      const action = await context.ui.dialog.select({ title: `${team.name} — ${team.status}`, options: [
        { value: "summary", title: "Team summary" }, { value: "operations", title: "Diagnostics & worktrees" }, { value: "participant", title: "Add participant" },
        { value: "task", title: "Create task" }, { value: "assign", title: "Assign task" },
        { value: "start", title: "Start team" }, { value: "pause", title: "Pause team" },
        { value: "resume", title: "Resume team" }, { value: "cancel", title: "Cancel team" },
        { value: "approvals", title: "Review approvals" }, { value: "report", title: "Coordinator report" },
        { value: "task-details", title: "Task results" },
      ] })
      if (!action) return
      if (action === "summary") await alert(team.name, `Status: ${team.status}\nParticipants: ${team.participants?.map((item) => `${item.name} (${item.role})`).join(", ") || "—"}\nTasks: ${tasks.length}`)
      else if (action === "operations") {
        const report = await rpc["team.inspect"]({ teamID })
        if (!record(report)) throw new Error("Team inspection unavailable.")
        const lines = [`Status: ${team.status}`]
        const render = (values: unknown, map: (item: Record<string, unknown>) => string) =>
          Array.isArray(values) ? values.filter(record).map(map) : []
        const reasons = render(report.stopReasons, (item) => `- ${field(item, "type") ?? "event"}${field(item, "detail") ? `: ${field(item, "detail")}` : ""}`)
        lines.push("", "Stop reasons / recent events:", ...(reasons.length ? reasons : ["- No relevant stop events recorded."]))
        const scheduling = record(report.scheduling) ? report.scheduling : {}
        const diagnostics = render(scheduling.diagnostics, (item) => `- ${field(item, "taskID") ?? "task"} [${field(item, "code") ?? "diagnostic"}]: ${field(item, "message") ?? ""}`)
        lines.push("", "Scheduling diagnostics:", ...(diagnostics.length ? diagnostics : ["- No scheduling blockers detected."]))
        const sessions = render(report.sessions, (item) => `- ${field(item, "owner") ?? "Participant"} (${field(item, "role") ?? "session"}): ${field(item, "state") ?? "unknown"}${field(item, "executionHealth") ? ` · ${field(item, "executionHealth")}` : ""}${field(item, "executionStage") ? ` [${field(item, "executionStage")}]` : ""} — ${field(item, "sessionID") ?? "no session ID"}${typeof item.heartbeatAgeMs === "number" ? ` · heartbeat ${Math.round(item.heartbeatAgeMs / 1000)}s ago` : ""}`)
        lines.push("", "Participant sessions:", ...(sessions.length ? sessions : ["- No sessions recorded."]))
        const worktrees = render(report.worktrees, (item) => `- ${field(item, "participant") ?? "Participant"}: ${field(item, "state") ?? "unknown"}${field(item, "directory") ? ` — ${field(item, "directory")}` : ""}`)
        lines.push("", "Worktrees:", ...(worktrees.length ? worktrees : ["- No worktrees recorded."]))
        await alert("Diagnostics & worktrees", lines.join("\n"))
      }
      else if (action === "participant") await addParticipant(teamID)
      else if (action === "task") await createTask(teamID, team.participants ?? [])
      else if (action === "assign") {
        const taskID = await context.ui.dialog.select({ title: "Choose task", options: tasks.map((item) => ({ value: item.id, title: item.title, description: item.status })) })
        if (!taskID) return
        const assignee = await context.ui.dialog.select({ title: "Choose Developer", options: (team.participants ?? []).filter((item) => item.role === "developer" || item.role === "custom").map((item) => ({ value: item.id, title: item.name })) })
        if (!assignee) return
        await rpc["task.assign"]({ teamID, taskID, participantID: assignee })
        context.ui.toast.show({ title: "Task assigned", message: taskID, variant: "success" })
      } else if (action === "start") {
        await rpc["team.start"]({ teamID }); context.ui.toast.show({ title: "Team started", message: team.name, variant: "success" })
      } else if (action === "pause") {
        await rpc["team.pause"]({ teamID }); context.ui.toast.show({ title: "Team paused", message: team.name, variant: "success" })
      } else if (action === "resume") {
        await rpc["team.resume"]({ teamID }); context.ui.toast.show({ title: "Team resumed", message: team.name, variant: "success" })
      } else if (action === "cancel") {
        const confirm = await context.ui.dialog.select({ title: "Cancel this team?", options: [{ value: "yes", title: "Cancel team" }, { value: "no", title: "Keep team" }] })
        if (confirm !== "yes") return
        await rpc["team.cancel"]({ teamID }); context.ui.toast.show({ title: "Team cancelled", message: team.name, variant: "warning" })
      } else if (action === "approvals") await approvals(teamID)
      else if (action === "report") {
        const latest = await rpc["team.get"]({ teamID })
        const current = record(latest) && record(latest.team) ? latest.team : {}
        await alert("Coordinator report", `Outcome: ${field(current, "coordinatorOutcome") ?? "—"}\n\n${field(current, "finalReport") ?? "No Coordinator report yet."}`)
      } else if (action === "task-details") {
        const taskID = await context.ui.dialog.select({ title: "Choose task", options: tasks.map((item) => ({ value: item.id, title: item.title, description: item.status })) })
        if (!taskID) return
        const task = tasks.find((item) => item.id === taskID)
        if (task) await alert(task.title, `Status: ${task.status}\n\n${task.result ?? task.error ?? task.review?.feedback ?? "No result yet."}`)
      }
    }

    const manage = async () => {
      try {
        const action = await context.ui.dialog.select({ title: "Super Tools", options: [
          { value: "create", title: "Create team" }, { value: "open", title: "Open team" },
          { value: "approvals", title: "Review approvals" },
        ] })
        if (!action) return
        if (action === "create") await createTeam()
        else if (action === "approvals") await approvals()
        else {
          const listed = await rpc["team.list"]({})
          const teams = mapped(record(listed) ? listed.teams : undefined, teamChoice)
          if (!teams.length) { await alert("Super Tools", "No teams are available."); return }
          const teamID = await context.ui.dialog.select({ title: "Open team", options: teams })
          if (teamID) await openTeam(teamID)
        }
      } catch (error) {
        context.ui.toast.show({ title: "Super Tools request failed", message: failure(error), variant: "error" })
      }
    }

    context.keymap.layer(() => ({ commands: [
      { id: "super-tools.manage", title: "Manage Super Tools teams", description: "Create and control teams, participants and tasks", group: "Super Tools", palette: true, bind: "ctrl+shift+t", run: () => { void manage() } },
      { id: "super-tools.approvals", title: "Review Super Tools approvals", description: "Approve or reject tasks waiting for human sign-off", group: "Super Tools", palette: true, bind: "ctrl+alt+shift+a", run: () => { void approvals().catch((error) => context.ui.toast.show({ title: "Super Tools request failed", message: failure(error), variant: "error" })) } },
    ] }))
  },
})
