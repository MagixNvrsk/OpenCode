import { describe, expect, it } from "bun:test"
import type { TaskRecord, TeamRecord } from "../storage/state.js"
import { diagnoseTeam } from "./diagnostics.js"

const team: TeamRecord = {
  id: "team", name: "Diagnostics", status: "running", participants: [
    { id: "dev", name: "Developer", role: "developer", soulPath: "developer.md" },
    { id: "review", name: "Reviewer", role: "reviewer", soulPath: "reviewer.md" },
  ], createdAt: 1, updatedAt: 1, iteration: 0, iterationLimit: 3,
}
const task = (id: string, values: Partial<TaskRecord> = {}): TaskRecord => ({
  id, teamID: team.id, title: id, description: "", status: "pending",
  dependsOn: [], acceptanceCriteria: [], attempts: 0, createdAt: 1, updatedAt: 1,
  ...values,
})

describe("diagnoseTeam", () => {
  it("finds unassigned, missing and ineligible assignees", () => {
    const report = diagnoseTeam(team, [
      task("none"),
      task("missing", { assigneeID: "gone" }),
      task("reviewer", { assigneeID: "review" }),
    ])
    expect(report.diagnostics.map((item) => item.code)).toEqual([
      "missing_assignee", "missing_participant", "ineligible_assignee",
    ])
    expect(report.blockedTaskIDs).toHaveLength(3)
  })

  it("finds exhausted retries and dependencies that can never complete", () => {
    const report = diagnoseTeam(team, [
      task("root", { status: "blocked" }),
      task("child", { dependsOn: ["root"], assigneeID: "dev" }),
      task("exhausted", { attempts: 3, assigneeID: "dev" }),
    ])
    expect(report.diagnostics.map((item) => item.code)).toContain("dependency_unrecoverable")
    expect(report.diagnostics.map((item) => item.code)).toContain("retry_limit_reached")
  })

  it("detects cycles even in corrupted persisted state", () => {
    const report = diagnoseTeam(team, [
      task("a", { dependsOn: ["b"], assigneeID: "dev" }),
      task("b", { dependsOn: ["a"], assigneeID: "dev" }),
    ])
    expect(report.blockedTaskIDs.sort()).toEqual(["a", "b"])
    expect(report.diagnostics.filter((item) => item.code === "dependency_cycle")).toHaveLength(2)
  })

  it("does not report a healthy dependency chain as deadlocked", () => {
    const report = diagnoseTeam(team, [
      task("a", { status: "completed", assigneeID: "dev" }),
      task("b", { dependsOn: ["a"], assigneeID: "dev" }),
    ])
    expect(report.blockedTaskIDs).toEqual([])
    expect(report.retryableTaskIDs).toEqual(["b"])
    expect(report.canProgress).toBe(true)
  })
})
