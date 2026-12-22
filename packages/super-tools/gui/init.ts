import plugin from "@opencode/plugin"
import ui from "@opencode/ui"

type Participant = { id: string; name: string; role: string }
type Task = {
  id: string
  title: string
  description?: string
  status: string
  assigneeID?: string
  result?: string
  error?: string
  review?: { feedback?: string }
  humanApproval?: { comment?: string }
}
type Team = {
  id: string
  name: string
  status: string
  participants?: Participant[]
  coordinatorOutcome?: string
  finalReport?: string
}
type Choice = { value: string; title: string; description?: string }
type RpcResult<T> = { ok: true; json: T | string } | { ok: false; error?: string }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}
function choices<T>(values: unknown, map: (value: Record<string, unknown>) => T | undefined): T[] {
  return Array.isArray(values) ? values.flatMap((value) => record(value) ? (map(value) ?? []) : []) : []
}
function failure(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const I18n = ctx.GetService("I18n")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Menu = ctx.GetService("Menu")
  const changed = ctx.CreateSignal()
  let teams: Team[] = []
  let loading = false
  let error = ""

  async function rpc<T>(method: string, input: Record<string, unknown> = {}): Promise<T> {
    const result = await Server.RpcAsync("super-tools", method, input) as RpcResult<T>
    if (!result.ok) throw new Error(result.error || "Super Tools RPC failed")

    // Desktop's RpcAsync transports the successful payload as JSON text. Decode it
    // here so every GUI method receives the same object shape as the server handler.
    if (typeof result.json === "string") {
      try {
        return JSON.parse(result.json) as T
      } catch (cause) {
        throw new Error(`Super Tools RPC ${method} returned invalid JSON: ${failure(cause)}`)
      }
    }
    return result.json
  }

  function refresh() {
    if (!Server.IsLive()) {
      error = I18n.T("offline")
      teams = []
      changed.Fire()
      return
    }
    loading = true
    error = ""
    changed.Fire()
    task.spawn(async () => {
      try {
        const result = await rpc<{ teams: Team[] }>("team.list")
        teams = result.teams ?? []
      } catch (cause) {
        error = failure(cause)
      } finally {
        loading = false
        changed.Fire()
      }
    })
  }

  async function prompt(key: string, placeholderKey: string): Promise<string | undefined> {
    const value = await Dialog.PromptAsync({
      title: I18n.T(key),
      body: I18n.T(placeholderKey),
      placeholder: I18n.T(placeholderKey),
    })
    return value?.trim() || undefined
  }

  async function select(key: string, options: Choice[]): Promise<string | undefined> {
    const selected = await Dialog.SelectAsync({
      title: I18n.T(key),
      options: options.map((option) => ({
        value: option.value,
        label: option.title,
        ...(option.description ? { description: option.description } : {}),
      })),
    })
    return selected ?? undefined
  }

  async function notify(title: string, body: string) {
    await Dialog.AlertAsync({ title, body })
  }

  function label(status: string) {
    const labels: Record<string, string> = {
      running: I18n.T("running"), paused: I18n.T("paused"),
      completed: I18n.T("completed"), idle: I18n.T("idle"),
      cancelled: I18n.T("cancelled"), failed: I18n.T("failedStatus"),
    }
    return labels[status] ?? status
  }

  async function createTeam() {
    const name = await prompt("createTeam", "teamNamePlaceholder")
    if (!name) return
    try {
      const created = await rpc<Team>("team.create", { name })
      if (!created?.id) throw new Error("Team was created but its ID was not returned.")
      const defaults = [
        { id: "developer", name: "Developer", role: "developer", soulPath: "agents/developer/soul.md" },
        { id: "reviewer", name: "Reviewer", role: "reviewer", soulPath: "agents/reviewer/soul.md" },
        { id: "coordinator", name: "Coordinator", role: "coordinator", soulPath: "agents/coordinator/soul.md" },
      ]
      for (const participant of defaults) {
        await rpc("participant.add", { teamID: created.id, ...participant })
      }
      await notify(I18n.T("created"), I18n.T("createdDescription", { name }))
      refresh()
    } catch (cause) {
      await notify(I18n.T("failed"), failure(cause))
    }
  }

  async function addParticipant(teamID: string) {
    const role = await select("participantRole", [
      { value: "developer", title: "Developer" },
      { value: "reviewer", title: "Reviewer" },
      { value: "coordinator", title: "Coordinator" },
      { value: "custom", title: "Custom" },
    ])
    if (!role) return
    const name = await prompt("participantName", "participantNamePlaceholder")
    if (!name) return
    const suggestedID = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
    const id = await prompt("participantId", "participantIdPlaceholder") ?? suggestedID
    if (!id) return
    const soulPath = await Dialog.PromptAsync({
      title: I18n.T("soulPath"),
      body: I18n.T("soulPathDescription"),
      initial: `agents/${role}/soul.md`,
      placeholder: "agents/custom/soul.md",
    })
    if (!soulPath?.trim()) return
    await rpc("participant.add", { teamID, id, name, role, soulPath: soulPath.trim() })
    await notify(I18n.T("saved"), I18n.T("participantAdded"))
    refresh()
  }

  async function createTask(teamID: string, participants: Participant[]) {
    const title = await prompt("taskTitle", "taskTitlePlaceholder")
    if (!title) return
    const description = await prompt("taskDescription", "taskDescriptionPlaceholder")
    if (!description) return
    const assigneeID = await select("taskAssignee", [
      { value: "", title: I18n.T("unassigned") },
      ...participants.filter((item) => item.role === "developer" || item.role === "custom")
        .map((item) => ({ value: item.id, title: item.name, description: item.role })),
    ])
    if (assigneeID === undefined) return
    const approval = await select("humanApproval", [
      { value: "no", title: I18n.T("no") },
      { value: "yes", title: I18n.T("yes") },
    ])
    if (!approval) return
    await rpc("task.create", {
      teamID, title, description,
      ...(assigneeID ? { assigneeID } : {}),
      requireHumanApproval: approval === "yes",
    })
    await notify(I18n.T("saved"), I18n.T("taskCreated"))
    refresh()
  }

  async function openApprovals(onlyTeamID?: string) {
    const listed = await rpc<{ teams: Team[] }>("team.list")
    const available = (listed.teams ?? []).filter((team) => !onlyTeamID || team.id === onlyTeamID)
    if (!available.length) {
      await notify(I18n.T("approvals"), I18n.T("noTeams"))
      return
    }
    const teamID = onlyTeamID ?? await select("teams", available.map((team) => ({
      value: team.id, title: team.name, description: label(team.status),
    })))
    if (!teamID) return
    const snapshot = await rpc<{ tasks: Task[] }>("team.get", { teamID })
    const pending = (snapshot.tasks ?? []).filter((item) => item.status === "awaiting_approval")
    if (!pending.length) {
      await notify(I18n.T("approvals"), I18n.T("noApprovals"))
      return
    }
    const taskID = await select("approvals", pending.map((item) => ({
      value: item.id, title: item.title, description: I18n.T("awaitingApproval"),
    })))
    if (!taskID) return
    const decision = await select("decision", [
      { value: "approve", title: I18n.T("approve") },
      { value: "reject", title: I18n.T("reject") },
    ])
    if (!decision) return
    if (decision === "approve") {
      await rpc("task.approve", { teamID, taskID, actor: "Desktop user" })
      await notify(I18n.T("approvedTitle"), I18n.T("approvedDescription"))
    } else {
      const comment = await prompt("rejectionReason", "rejectionPlaceholder")
      if (!comment) return
      await rpc("task.reject", { teamID, taskID, actor: "Desktop user", comment })
      await notify(I18n.T("rejectedTitle"), I18n.T("rejectedDescription"))
    }
    refresh()
  }

  async function showDiagnostics(teamID: string, team: Team) {
    const report = await rpc<Record<string, unknown>>("team.inspect", { teamID })
    const lines = [`${I18n.T("status")}: ${label(team.status)}`]
    const reasons = choices(report.stopReasons, (item) => {
      const type = text(item.type), detail = text(item.detail)
      return type ? `- ${type}${detail ? `: ${detail}` : ""}` : undefined
    })
    lines.push("", I18n.T("stopReasons"), ...(reasons.length ? reasons : [I18n.T("noStopReasons")]))
    const scheduling = record(report.scheduling) ? report.scheduling : {}
    const diagnostics = choices(scheduling.diagnostics, (item) => {
      const taskID = text(item.taskID), code = text(item.code), message = text(item.message)
      return taskID && code ? `- ${taskID} [${code}]${message ? `: ${message}` : ""}` : undefined
    })
    lines.push("", I18n.T("schedulingDiagnostics"), ...(diagnostics.length ? diagnostics : [I18n.T("noSchedulingDiagnostics")]))
    const sessions = choices(report.sessions, (item) => {
      const owner = text(item.owner), state = text(item.state)
      if (!owner || !state) return undefined
      const age = typeof item.heartbeatAgeMs === "number" ? ` · heartbeat ${Math.round(item.heartbeatAgeMs / 1000)}s ago` : ""
      return `- ${owner} (${text(item.role) ?? "participant"}): ${state}${text(item.executionHealth) ? ` · ${text(item.executionHealth)}` : ""}${text(item.executionStage) ? ` [${text(item.executionStage)}]` : ""}${age}`
    })
    lines.push("", I18n.T("participantSessions"), ...(sessions.length ? sessions : [I18n.T("noSessions")]))
    const worktrees = choices(report.worktrees, (item) => {
      const participant = text(item.participant), state = text(item.state)
      return participant && state ? `- ${participant}: ${state}${text(item.directory) ? ` — ${text(item.directory)}` : ""}` : undefined
    })
    lines.push("", I18n.T("worktreeStatus"), ...(worktrees.length ? worktrees : [I18n.T("noWorktrees")]))
    await notify(I18n.T("teamDiagnostics"), lines.join("\n"))
  }

  async function openTeam(teamID: string) {
    const snapshot = await rpc<{ team: Team; tasks: Task[] }>("team.get", { teamID })
    const team = snapshot.team
    const tasks = snapshot.tasks ?? []
    const selected = await Menu.OpenAsync({
      items: [
        { id: "summary", title: I18n.T("teamSummary"), detail: `${team.name} · ${label(team.status)}` },
        { id: "diagnostics", title: I18n.T("teamDiagnostics") },
        { id: "participant", title: I18n.T("addParticipant") },
        { id: "task", title: I18n.T("createTask") },
        { id: "assign", title: I18n.T("assignTask") },
        { id: "start", title: I18n.T("start") },
        { id: "pause", title: I18n.T("pause") },
        { id: "resume", title: I18n.T("resume") },
        { id: "cancel", title: I18n.T("cancelTeam") },
        { id: "approvals", title: I18n.T("approvals") },
        { id: "report", title: I18n.T("coordinatorReport") },
        { id: "task-details", title: I18n.T("taskDetails") },
      ],
    })
    if (!selected) return
    if (selected === "summary") {
      await notify(team.name, [
        `${I18n.T("status")}: ${label(team.status)}`,
        `${I18n.T("participants")}: ${team.participants?.map((item) => `${item.name} (${item.role})`).join(", ") || "—"}`,
        `${I18n.T("tasks")}: ${tasks.length}`,
      ].join("\n"))
    } else if (selected === "diagnostics") {
      await showDiagnostics(teamID, team)
    } else if (selected === "participant") {
      await addParticipant(teamID)
    } else if (selected === "task") {
      await createTask(teamID, team.participants ?? [])
    } else if (selected === "assign") {
      const taskID = await select("chooseTask", tasks.map((item) => ({
        value: item.id, title: item.title, description: label(item.status),
      })))
      if (!taskID) return
      const participantID = await select("taskAssignee", (team.participants ?? [])
        .filter((item) => item.role === "developer" || item.role === "custom")
        .map((item) => ({ value: item.id, title: item.name, description: item.role })))
      if (!participantID) return
      await rpc("task.assign", { teamID, taskID, participantID })
      await notify(I18n.T("saved"), I18n.T("taskAssigned"))
    } else if (selected === "start" || selected === "pause" || selected === "resume") {
      const method = selected === "start" ? "team.start" : selected === "pause" ? "team.pause" : "team.resume"
      await rpc(method, { teamID })
      await notify(I18n.T("saved"), I18n.T(selected === "start" ? "teamStarted" : selected === "pause" ? "teamPaused" : "teamResumed"))
    } else if (selected === "cancel") {
      const confirmation = await select("confirmCancel", [
        { value: "cancel", title: I18n.T("cancelTeam") },
        { value: "keep", title: I18n.T("keepTeam") },
      ])
      if (confirmation !== "cancel") return
      await rpc("team.cancel", { teamID })
      await notify(I18n.T("saved"), I18n.T("teamCancelled"))
    } else if (selected === "approvals") {
      await openApprovals(teamID)
    } else if (selected === "report") {
      const latest = await rpc<{ team: Team }>("team.get", { teamID })
      await notify(I18n.T("coordinatorReport"), `${I18n.T("coordinatorOutcome")}: ${latest.team.coordinatorOutcome ?? "—"}\n\n${latest.team.finalReport ?? I18n.T("noCoordinatorReport")}`)
    } else if (selected === "task-details") {
      const taskID = await select("chooseTask", tasks.map((item) => ({
        value: item.id, title: item.title, description: label(item.status),
      })))
      if (!taskID) return
      const task = tasks.find((item) => item.id === taskID)
      if (task) await notify(task.title, `${I18n.T("status")}: ${label(task.status)}\n\n${task.result ?? task.error ?? task.review?.feedback ?? I18n.T("noTaskResult")}`)
    }
    refresh()
  }

  async function manage() {
    try {
      const selected = await Menu.OpenAsync({
        items: [
          { id: "create", title: I18n.T("createTeam") },
          { id: "open", title: I18n.T("openTeam") },
          { id: "approvals", title: I18n.T("approvals") },
        ],
      })
      if (selected === "create") await createTeam()
      else if (selected === "approvals") await openApprovals()
      else if (selected === "open") {
        const listed = await rpc<{ teams: Team[] }>("team.list")
        const available = listed.teams ?? []
        if (!available.length) {
          await notify(I18n.T("teams"), I18n.T("noTeams"))
          return
        }
        const teamID = await select("openTeam", available.map((team) => ({
          value: team.id, title: team.name, description: label(team.status),
        })))
        if (teamID) await openTeam(teamID)
      }
    } catch (cause) {
      error = failure(cause)
      changed.Fire()
      await notify(I18n.T("failed"), error)
    }
  }

  ctx.AddCommand({
    id: "create-team",
    title: I18n.T("createTeam"),
    run: () => void createTeam(),
  })
  ctx.AddCommand({
    id: "manage",
    title: I18n.T("manageCommand"),
    description: I18n.T("manageDescription"),
    run: () => Layout.OpenPanel("teams"),
  })
  ctx.AddCommand({
    id: "approvals",
    title: I18n.T("approvals"),
    run: () => void openApprovals().catch((cause) => notify(I18n.T("failed"), failure(cause))),
  })

  ctx.AddPanel({
    id: "teams",
    title: I18n.T("title"),
    render: (view) => view.Memo("super-tools-teams", String(changed.Version()), () =>
      ui.col({ w: "full", pad: 16, gap: 12, fill: "bg-base" }, [
        ui.row({ align: "center", justify: "between", gap: 8 }, [
          ui.text(I18n.T("title"), { size: 18, weight: "semibold" }),
          ui.row({ gap: 6 }, [
            ui.button({ text: I18n.T("createTeam"), size: "small", onPress: view.Handler(() => void createTeam()) }),
            ui.button({ text: I18n.T("refresh"), size: "small", disabled: loading || !Server.IsLive(), onPress: view.Handler(refresh) }),
          ]),
        ]),
        ...(error ? [ui.text(error, { color: "status-danger" })] : []),
        ...(loading ? [ui.text(I18n.T("loading"), { color: "text-weak" })] : []),
        ...(!loading && teams.length === 0 && !error ? [ui.text(I18n.T("empty"), { color: "text-weak" })] : []),
        ...teams.map((team) =>
          ui.frame({ direction: "col", w: "full", pad: 12, gap: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
            ui.row({ align: "center", justify: "between", gap: 8 }, [
              ui.text(team.name, { weight: "semibold" }),
              ui.badge({ text: label(team.status), variant: team.status === "running" ? "success" : "neutral" }),
            ]),
            ui.text(I18n.T("participants") + ": " + (team.participants ?? []).map((item) => item.name + " (" + item.role + ")").join(", "), { size: 12, color: "text-weak" }),
            ui.row({ gap: 6, wrap: true }, [
              ...(team.status === "running"
                ? [ui.button({ text: I18n.T("pause"), size: "small", onPress: view.Handler(() => action(team.id, "team.pause")) })]
                : team.status === "paused"
                  ? [ui.button({ text: I18n.T("resume"), size: "small", onPress: view.Handler(() => action(team.id, "team.resume")) })]
                  : [ui.button({ text: I18n.T("start"), size: "small", onPress: view.Handler(() => action(team.id, "team.start")) })]),
              ui.button({ text: I18n.T("open"), size: "small", variant: "outline", onPress: view.Handler(() => void openTeam(team.id).catch((cause) => notify(I18n.T("failed"), failure(cause)))) }),
            ]),
          ]),
        ),
      ]),
    ),
  })

  function action(teamID: string, method: "team.start" | "team.pause" | "team.resume") {
    task.spawn(async () => {
      try {
        await rpc(method, { teamID })
        refresh()
      } catch (cause) {
        error = failure(cause)
        changed.Fire()
      }
    })
  }

  I18n.Changed.Connect(() => changed.Fire())
  refresh()
})
