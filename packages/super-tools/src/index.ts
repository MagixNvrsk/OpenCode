import { Plugin } from "@opencode/plugin"
import { registerSuperToolsRpc } from "./rpc.js"
import { StateStore } from "./storage/state.js"
import { ParticipantRuntime } from "./team/participant-runtime.js"
import { TeamManager } from "./team/manager.js"
import { monitorParticipantSessions } from "./team/session-monitor.js"

export { registerSuperToolsRpc } from "./rpc.js"
export { TeamManager } from "./team/manager.js"
export { ParticipantRuntime } from "./team/participant-runtime.js"
export { StateStore } from "./storage/state.js"
export { monitorParticipantSessions } from "./team/session-monitor.js"
export { parseReviewerDecision } from "./team/reviewer-decision.js"
export { parseCoordinatorDecision } from "./team/coordinator-decision.js"
export type {
  AuditEvent,
  ParticipantDefinition,
  TaskRecord,
  TeamRecord,
  TeamStatus,
  TaskStatus,
  ParticipantRole,
} from "./storage/state.js"

/**
 * OpenCode Super Tools plugin entry point.
 * The UI can be added as a separate client without changing orchestration services.
 */
const SuperTools = Plugin.define({
  id: "super-tools",
  async setup(context) {
    const store = new StateStore(context.storage)
    const teams = new TeamManager(store)
    const participants = new ParticipantRuntime(context, teams)
    await registerSuperToolsRpc(context, teams, participants)
    await teams.recoverAfterRestart()
    return monitorParticipantSessions(context, teams, participants)
  },
})

export default SuperTools
