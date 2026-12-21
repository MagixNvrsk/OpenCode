import { Plugin } from "@opencode/plugin/tui"
import { SuperToolsRpc } from "./rpc.js"

type Choice = { readonly title: string; readonly value: string; readonly description?: string }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function stringField(value: Record<string, unknown>, key: string): string | undefined {
  const field = value[key]
  return typeof field === "string" ? field : undefined
}

function teamChoice(value: unknown): Choice | undefined {
  if (!record(value)) return
  const id = stringField(value, "id")
  const name = stringField(value, "name")
  const status = stringField(value, "status")
  if (!id || !name || !status) return
  return { value: id, title: name, description: status }
}

function approvalChoice(value: unknown): Choice | undefined {
  if (!record(value) || value.status !== "awaiting_approval") return
  const id = stringField(value, "id")
  const title = stringField(value, "title")
  if (!id || !title) return
  return { value: id, title, description: "Awaiting human approval" }
}

export default Plugin.define({
  id: "opencode.super-tools",
  setup(context) {
    const rpc = context.client.rpc(SuperToolsRpc)

    const openApprovals = async () => {
      try {
        const listed = await rpc["team.list"]({})
        const teams = record(listed) && Array.isArray(listed.teams)
          ? listed.teams.map(teamChoice).filter((item): item is Choice => item !== undefined)
          : []
        if (teams.length === 0) {
          await context.ui.dialog.alert({ title: "Super Tools", message: "No teams are available." })
          return
        }

        const teamID = await context.ui.dialog.select({
          title: "Super Tools teams",
          placeholder: "Choose a team",
          options: teams,
        })
        if (!teamID) return

        const snapshot = await rpc["team.get"]({ teamID })
        const tasks = record(snapshot) && Array.isArray(snapshot.tasks)
          ? snapshot.tasks.map(approvalChoice).filter((item): item is Choice => item !== undefined)
          : []
        if (tasks.length === 0) {
          await context.ui.dialog.alert({
            title: "Human approvals",
            message: "This team has no tasks waiting for human approval.",
          })
          return
        }

        const taskID = await context.ui.dialog.select({
          title: "Tasks awaiting approval",
          placeholder: "Choose a task",
          options: tasks,
        })
        if (!taskID) return

        const decision = await context.ui.dialog.confirm({
          title: "Approve this task?",
          message: "Choose OK to approve the reviewed result. Choose Cancel to reject it and request another revision.",
          label: { confirm: "Approve", cancel: "Reject" },
        })
        if (decision === undefined) return

        if (decision) {
          await rpc["task.approve"]({ teamID, taskID, actor: "TUI user" })
          context.ui.toast.show({ title: "Task approved", message: "The task was approved." , variant: "success" })
          return
        }

        const comment = await context.ui.dialog.prompt({
          title: "Reason for rejection",
          description: "A reason is required before the task can be returned for revision.",
          placeholder: "Describe what needs to change",
        })
        if (comment === undefined) return
        if (!comment.trim()) {
          context.ui.toast.show({ title: "Rejection cancelled", message: "A non-empty reason is required.", variant: "warning" })
          return
        }
        await rpc["task.reject"]({ teamID, taskID, actor: "TUI user", comment: comment.trim() })
        context.ui.toast.show({ title: "Task returned for revision", message: "The rejection was recorded.", variant: "success" })
      } catch (error) {
        context.ui.toast.show({
          title: "Super Tools unavailable",
          message: error instanceof Error ? error.message : String(error),
          variant: "error",
        })
      }
    }

    context.keymap.layer(() => ({
      commands: [
        {
          id: "super-tools.approvals",
          title: "Review Super Tools approvals",
          description: "Approve or reject tasks waiting for human sign-off",
          group: "Super Tools",
          palette: true,
          bind: "ctrl+shift+a",
          run: () => {
            void openApprovals()
          },
        },
      ],
    }))
  },
})
