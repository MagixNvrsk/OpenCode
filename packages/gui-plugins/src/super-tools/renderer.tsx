import { Command, type Plugin } from "@opencode/plugin/gui"
import { SuperToolsRpc } from "@opencode/super-tools/rpc"
import type Definition from "./index"

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function text(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key]
  return typeof field === "string" ? field : undefined
}

const setup: Plugin.Setup<typeof Definition> = (ctx) => {
  const rpc = () => {
    const id = ctx.servers.list().find((serverID) => ctx.servers.get(serverID)?.builtin)
    const server = id ? ctx.servers.get(id) : undefined
    return server?.client.rpc(SuperToolsRpc)
  }

  const openApprovals = async () => {
    const client = rpc()
    if (!client) {
      await ctx.dialogs.alert({ title: ctx.t("title"), description: ctx.t("unavailable") })
      return
    }

    try {
      const listed = await client["team.list"]({})
      const teams = isRecord(listed) && Array.isArray(listed.teams)
        ? listed.teams.flatMap((value) => {
            if (!isRecord(value)) return []
            const id = text(value, "id")
            const name = text(value, "name")
            const status = text(value, "status")
            return id && name && status ? [{ value: id, title: name, description: status }] : []
          })
        : []
      if (teams.length === 0) {
        await ctx.dialogs.alert({ title: ctx.t("teams"), description: ctx.t("noTeams") })
        return
      }

      const teamID = await ctx.dialogs.select({ title: ctx.t("teams"), placeholder: ctx.t("chooseTeam"), options: teams })
      if (!teamID) return

      const snapshot = await client["team.get"]({ teamID })
      const tasks = isRecord(snapshot) && Array.isArray(snapshot.tasks)
        ? snapshot.tasks.flatMap((value) => {
            if (!isRecord(value) || value.status !== "awaiting_approval") return []
            const id = text(value, "id")
            const title = text(value, "title")
            return id && title ? [{ value: id, title, description: ctx.t("description") }] : []
          })
        : []
      if (tasks.length === 0) {
        await ctx.dialogs.alert({ title: ctx.t("tasks"), description: ctx.t("noTasks") })
        return
      }

      const taskID = await ctx.dialogs.select({ title: ctx.t("tasks"), placeholder: ctx.t("chooseTask"), options: tasks })
      if (!taskID) return

      const decision = await ctx.dialogs.select({
        title: ctx.t("decision"),
        options: [
          { value: "approve", title: ctx.t("approve") },
          { value: "reject", title: ctx.t("reject") },
        ],
      })
      if (!decision) return

      if (decision === "approve") {
        await client["task.approve"]({ teamID, taskID, actor: "Desktop user" })
        await ctx.dialogs.alert({ title: ctx.t("approvedTitle"), description: ctx.t("approvedDescription") })
        return
      }

      const comment = await ctx.dialogs.prompt({
        title: ctx.t("rejectionReason"),
        placeholder: ctx.t("rejectionPlaceholder"),
      })
      if (!comment) return
      await client["task.reject"]({ teamID, taskID, actor: "Desktop user", comment })
      await ctx.dialogs.alert({ title: ctx.t("rejectedTitle"), description: ctx.t("rejectedDescription") })
    } catch (error) {
      await ctx.dialogs.alert({
        title: ctx.t("failed"),
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }

  ctx.add(Command, () => ({
    id: "approvals",
    title: ctx.t("command"),
    description: ctx.t("description"),
    group: ctx.t("title"),
    keywords: "team task human sign-off reviewer",
    run: () => void openApprovals(),
  }))
}

export default setup
