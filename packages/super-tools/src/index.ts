import { Plugin } from "@opencode/plugin"

export { TeamManager } from "./team/manager.js"
export { StateStore } from "./storage/state.js"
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
 *
 * The core services are exported independently so their behavior can be
 * tested without starting the Desktop GUI or TUI.
 */
const SuperTools = Plugin.define({
  id: "super-tools",
  setup(_context) {
    // Host API integration is intentionally deferred until the lifecycle
    // and persistence contracts have focused tests.
  },
})

export default SuperTools
