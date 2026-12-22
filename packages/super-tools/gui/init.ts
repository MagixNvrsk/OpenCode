import plugin from "@opencode/plugin"

type Team = {
  id: string
  name: string
  status: string
  participants?: Array<{ id: string; name: string; role: string }>
  coordinatorOutcome?: string
  finalReport?: string
}
type RpcResult<T> = { ok: true; json: T } | { ok: false; error?: string }

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const I18n = ctx.GetService("I18n")
  const Layout = ctx.GetService("Layout")
  const changed = ctx.CreateSignal()
  let teams: Team[] = []
  let loading = false
  let error = ""

  async function rpc<T>(method: string, input: Record<string, unknown> = {}): Promise<T> {
    const result = await Server.RpcAsync("super-tools", method, input) as RpcResult<T>
    if (!result.ok) throw new Error(result.error || "Super Tools RPC failed")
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
        error = cause instanceof Error ? cause.message : String(cause)
      } finally {
        loading = false
        changed.Fire()
      }
    })
  }

  function action(teamID: string, method: "team.start" | "team.pause" | "team.resume") {
    task.spawn(async () => {
      try {
        await rpc(method, { teamID })
        refresh()
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
        changed.Fire()
      }
    })
  }

  function label(status: string) {
    const labels: Record<string, string> = {
      running: I18n.T("running"), paused: I18n.T("paused"),
      completed: I18n.T("completed"), idle: I18n.T("idle"),
    }
    return labels[status] ?? status
  }

  async function openTeam(teamID: string) {
    try {
      const result = await rpc<{ team: Team; tasks: Array<{ id: string; title: string; status: string; result?: string; error?: string }> }>("team.get", { teamID })
      const team = result.team
      const tasks = (result.tasks ?? []).map((item) => item.title + " — " + item.status + (item.result ? "\n" + item.result : item.error ? "\n" + item.error : ""))
      const Menu = ctx.GetService("Menu")
      const selected = await Menu.OpenAsync({
        items: [
          { id: "summary", title: I18n.T("teamSummary"), detail: team.name + " · " + label(team.status) },
          { id: "diagnostics", title: I18n.T("teamDiagnostics") },
          { id: "report", title: I18n.T("coordinatorReport") },
          { id: "tasks", title: I18n.T("tasks"), detail: tasks.join("\n").slice(0, 3000) || I18n.T("noTaskResult") },
        ],
      })
      const Dialog = ctx.GetService("Dialog")
      if (selected === "diagnostics") {
        const data = await rpc<Record<string, unknown>>("team.inspect", { teamID })
        await Dialog.AlertAsync({ title: I18n.T("teamDiagnostics"), body: JSON.stringify(data, null, 2) })
      } else if (selected === "report") {
        await Dialog.AlertAsync({ title: I18n.T("coordinatorReport"), body: team.finalReport ?? I18n.T("noCoordinatorReport") })
      } else if (selected === "summary") {
        await Dialog.AlertAsync({ title: team.name, body: label(team.status) + "\n\n" + tasks.join("\n\n") })
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      changed.Fire()
    }
  }


  async function createTeam() {
    const Dialog = ctx.GetService("Dialog")
    const name = await Dialog.PromptAsync({ title: I18n.T("createTeam"), body: I18n.T("teamNamePlaceholder"), placeholder: I18n.T("teamNamePlaceholder") })
    if (!name?.trim()) return
    try {
      await rpc("team.create", { name: name.trim() })
      refresh()
      await Dialog.AlertAsync({ title: I18n.T("created"), body: I18n.T("createdDescription", { name: name.trim() }) })
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause)
      changed.Fire()
      await Dialog.AlertAsync({ title: I18n.T("failed"), body: error })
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

  ctx.AddPanel({
    id: "teams",
    title: I18n.T("title"),
    render: (view) => view.Memo("super-tools-teams", String(changed.Version()), () =>
      ui.col({ w: "full", pad: 16, gap: 12, fill: "bg-base" }, [
        ui.row({ align: "center", justify: "between", gap: 8 }, [
          ui.text(I18n.T("title"), { size: 18, weight: "semibold" }),
          ui.button({ text: I18n.T("refresh"), size: "small", disabled: loading || !Server.IsLive(), onPress: view.Handler(refresh) }),
        ]),
        ...(error ? [ui.text(error, { color: "status-danger" })] : []),
        ...(loading ? [ui.text(I18n.T("loading"), { color: "text-weak" })] : []),
        ...(!loading && teams.length === 0 && !error ? [ui.text(I18n.T("empty"), { color: "text-weak" })] : []),
        ...teams.map((team) =>
          ui.frame({ direction: "col", w: "full", pad: 12, gap: 8, fill: "surface-1", border: "border-weak", borderWidth: 1 }, [
            ui.row({ align: "center", justify: "between", gap: 8 }, [
              ui.text(team.name, { weight: "semibold" }),
              ui.badge({ text: label(team.status), variant: team.status === "running" ? "success" : "secondary" }),
            ]),
            ui.text(I18n.T("participants") + ": " + (team.participants ?? []).map((item) => item.name + " (" + item.role + ")").join(", "), { size: 12, color: "text-weak" }),
            ui.row({ gap: 6, wrap: "wrap" }, [
              ...(team.status === "running"
                ? [ui.button({ text: I18n.T("pause"), size: "small", onPress: view.Handler(() => action(team.id, "team.pause")) })]
                : team.status === "paused"
                  ? [ui.button({ text: I18n.T("resume"), size: "small", onPress: view.Handler(() => action(team.id, "team.resume")) })]
                  : [ui.button({ text: I18n.T("start"), size: "small", onPress: view.Handler(() => action(team.id, "team.start")) })]),
              ui.button({ text: I18n.T("open"), size: "small", variant: "outline", onPress: view.Handler(() => openTeam(team.id)) }),
            ]),
          ]),
        ),
      ]),
    ),
  })

  I18n.Changed.Connect(() => changed.Fire())
  refresh()
})
