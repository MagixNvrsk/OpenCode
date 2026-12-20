import { Plugin } from "@opencode/plugin"

/**
 * OpenCode Super Tools plugin entry point.
 *
 * The first implementation milestone will add team management and
 * orchestration behind this host-compatible plugin boundary.
 */
const SuperTools = Plugin.define({
  id: "super-tools",
  setup(_context) {
    // Keep the initial registration side-effect free. Host API adapters
    // will be introduced in focused, independently testable modules.
  },
})

export default SuperTools
