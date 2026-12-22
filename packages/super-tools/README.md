# OpenCode Super Tools

[English](README.md) | [Русский](README.ru.md) | [Standalone release roadmap](ROADMAP.md) | [Changelog](CHANGELOG.md) | [Release procedure](RELEASE.md) | [Compatibility](COMPATIBILITY.md) | [Troubleshooting](TROUBLESHOOTING.md)

Experimental team orchestration for OpenCode.

**Compatibility boundary**

- The in-repository development integration remains on the OpenCode 2.2.7 workspace SDK so the existing frozen workspace lockfile stays reproducible.
- The standalone release candidate is named `opencode-super-tools`, is built from `package.standalone.json`, and targets OpenCode 2.6.6, `@opencode/plugin@2.6.6`, and GUI contract 1.22.
- The standalone candidate is still private and is not published to npm. Its tarball has been installed and activated in a clean OpenCode 2.6.6 profile in CI; this does not make the current 2.2.7 workspace build a 2.6.6 host build.

The package coordinates independent AI participants through separate OpenCode sessions. Participant role instructions are kept separate from model configuration; each participant can use an explicitly selected model or inherit the initiating session's model.


## Standalone installation (after public release)

The standalone package is not published yet. After an approved release, install the exact version on the currently validated OpenCode 2.6.6 host:

```bash
opencode plugin add opencode-super-tools@<VERSION>
opencode plugin list
opencode plugin check
```

To disable the whole plugin, add `"-super-tools"` to the applicable OpenCode `plugins` array. To remove the package from the global plugin configuration, run:

```bash
opencode plugin remove opencode-super-tools@<VERSION>
```

These commands are intentionally documented for the future public release; they do not work against npm today because publication is disabled.

## Quick start

This repository currently contains two deliberately separate manifests: the workspace manifest for development against the 2.2.7 source tree, and the standalone candidate manifest for the 2.6.6 host. The standalone candidate is not published; the workspace quick start below applies to an OpenCode build that includes this feature branch and registers the server and GUI integrations.

### Desktop GUI

1. Open the **Super Tools** command from the built-in command list.
2. Choose **Manage teams** → **Create team**. The plugin creates the standard **Developer**, **Reviewer**, and **Coordinator** participants.
3. Open the team and choose **Create task**. Enter a title and description, choose a Developer (or leave it unassigned), and decide whether the task needs human approval after review.
4. Choose **Start team**. The scheduler starts all assigned tasks whose dependencies are satisfied. Independent tasks may run concurrently, while each participant handles at most one task at a time.
5. Reopen the team to inspect task results, diagnostics, Worktrees, and the Coordinator report.

### TUI

- Press `Ctrl+Shift+T` to open **Manage Super Tools teams**.
- Or open the Command Palette and search for **Manage Super Tools teams**.
- Choose **Create team**, **Open team**, or **Review approvals**.
- Inside a team, use the actions to add participants, create/assign tasks, start, pause, resume, cancel, inspect diagnostics, and read results.

### Human approvals and safety controls

- Approval queue: **Review approvals** in the GUI/TUI menu or Command Palette.
- TUI approval shortcut: `Ctrl+Alt+Shift+A`.
- `Ctrl+Shift+A` is intentionally not intercepted; it remains available for select-all.
- **Pause** is allowed only at a safe checkpoint (no task running or under review and no active Coordinator session). It does not interrupt in-flight work.
- **Cancel** persists the cancelled state and interrupts active participant sessions. Late results cannot change the cancelled team.
- A Reviewer is restricted by OpenCode permissions to in-project `read`, `glob`, and `grep`; it cannot edit files or run shell commands.
- For a task requiring a human decision, enable **Require human approval after review?** when creating it. A Reviewer-approved task then waits in `awaiting_approval` until a human approves or rejects it.

### Worktree isolation

The optional `worktreeIsolation: true` setting on `team.create` gives each Developer/custom participant a dedicated persistent Git Worktree. The participant's task-bound Reviewer session uses the same Worktree. Cleanup is available through `team.cleanup_worktrees` after execution stops; dirty Worktrees are preserved unless `force: true` is explicitly supplied.

### Operational inspection

Use `team.inspect` for a read-only snapshot of stop reasons, scheduling diagnostics, participant-session liveness, heartbeat/execution health, and Worktree inventory. Use `team.diagnose` to evaluate scheduling blockers and record blocked/deadlocked outcomes.

For the complete RPC method list and implementation details, see the sections below.

## Current implementation

- OpenCode plugin entry point using the 2.2.7 `Plugin.define` contract.
- Durable team, task, participant-session, and audit-event storage using `context.storage`.
- Crash-safe session creation for Developer/custom participants, Reviewer, and Coordinator: reserve each `ses_` ID and prompt ID in durable team/task state before `session.create`; pass the reserved ID to OpenCode so retries return the same session even if the create response or process is lost before attachment.
- Cross-runtime deterministic session reservations: derive `ses_` and prompt `msg_` IDs from the team/owner and a persisted generation, so independent plugin runtimes sharing storage converge on the same reservation without compare-and-swap. Confirmed session invalidation/release advances the generation; this prevents ID divergence but does not make arbitrary shared-storage updates transactional.
- Team lifecycle validation, participant assignment, task creation, and bounded iteration configuration.
- One OpenCode session per developer participant, with explicit or inherited model selection.
- Optional Git Worktree isolation (`team.create: worktreeIsolation: true`): each Developer/custom participant receives a persistent, dedicated Worktree; its session and the task-bound Reviewer session run in that same directory. Different participants do not share a working tree.
- Worktree cleanup is exposed as `team.cleanup_worktrees`: it is blocked while the team is running or any task is running, under review, or awaiting human approval; dirty worktrees are preserved unless `force: true` is explicitly supplied. Cleanup reconciles Git's worktree inventory first, so retries can clear stale persisted references after an ambiguous successful removal.
- Task delivery through `context.session.prompt`.
- Idempotent prompt delivery for Developer, Reviewer, and Coordinator: persist each OpenCode session ID and stable message ID before dispatch, then reuse the same pair after ambiguous transport failures or restarts. A new message ID is issued only after the prior session is confirmed missing or its execution reaches a terminal failure.
- Automatic loading of each participant editable `soul.md` from the package role directory, with optional per-call instruction overrides.
- Task lifecycle: pending/ready/failed → running → review → completed, with rejected reviews returning tasks to ready.
- Dependency checks, validated task dependencies, and per-participant single-running-task guard.
- Tasks can be left unassigned during planning, then assigned or reassigned to a Developer/custom participant with `task.assign`; assignment immediately wakes the scheduler for a running team.
- Reviewer identity validation: only a participant with the `reviewer` role can review submitted results.
- Optional per-task human sign-off: set `requireHumanApproval: true` to hold a Reviewer-approved result in `awaiting_approval`; `task.approve` completes it, while `task.reject` returns it to `ready` with a required reason. Human decisions persist actor, comment, timestamp, and audit events, and survive restart.
- Reviewer sessions enforce read-only access through OpenCode session permissions: a catch-all deny is followed by explicit allows only for in-project `read`, `glob`, and `grep`. The policy is applied at creation and reapplied before every review dispatch, including when recovering sessions created by older plugin versions. External-directory access, file mutation, shell execution, subagents, web tools, and every other unlisted permission remain denied; the role prompt is defense-in-depth, not the security boundary.
- Automatic assistant-text collection from current OpenCode `session.text.started` / `session.text.ended` events, preserving message and text-block order; on completion, the monitor prefers the durable `session.context` transcript to recover text events missed during startup.
- Automatic Developer → Reviewer → Developer revision loop. Each review gets a task-bound isolated OpenCode session.
- Reviewer decisions use a strict JSON contract; rejected work is sent back to the developer with the review feedback.
- Exhausted tasks are blocked when the configured iteration limit is reached.
- After every task passes review, a separate Coordinator session synthesizes the evidence and decides between completed and needs-attention.
- The team is marked completed only after a valid Coordinator completion decision; unresolved items keep it running and are recorded for human follow-up.
- Coordinator can propose up to 10 bounded follow-up tasks; they are assigned to a Developer, executed one at a time, independently reviewed, and then included in a fresh Coordinator synthesis pass.
- Coordinator-generated task retries obey the same per-task iteration limit; exhausted tasks become blocked.
- Execution failures, interruptions, and orchestration failures are recorded in the audit log.
- Startup recovery reconciles running Developer tasks and inspects persisted Developer/Reviewer/Coordinator sessions using OpenCode `Session.Info` busy/idle timestamps.
- Active Developer, Reviewer, and Coordinator executions are preserved without launching duplicate work; terminal Developer executions become retryable, while terminal Reviewer/Coordinator decisions are recovered from their persisted assistant-text transcripts when possible.
- Reviewer transcript recovery validates the current task assignment and reviewer session ID before applying a decision; stale decisions from replaced Reviewer sessions are rejected. Reviewer decisions and Developer results are also rejected once the team is no longer running.
- Coordinator transcript recovery validates session ownership before applying an outcome or accepting follow-up tasks; recovered follow-ups remain bounded and are executed sequentially.
- Still-active Developer executions are preserved and seeded into the event monitor; missing or terminal Developer sessions become retryable failed tasks.
- Active Reviewer and Coordinator sessions are preserved and seeded into the event monitor, even when their execution-start event predates plugin subscription.
- Terminal or missing Reviewer sessions are recreated; terminal or missing Coordinator sessions are rerun when the outcome is not yet durable. Escalations without follow-up tasks are not automatically retried.
- Dependency-aware initial task scheduler: `team.start` launches all currently unblocked assigned tasks, runs independent tasks concurrently across participants, and starts newly unblocked tasks after successful review. Each participant still has at most one running task; Coordinator follow-ups remain sequential.
- RPC control surface for teams, participants, and tasks, including `team.start`, `task.execute`, safe-point pause, and resume.
- Desktop GUI team-management command, registered as a built-in GUI plugin, for team creation, participant management, task creation/assignment, lifecycle controls, approval handling, task results, Coordinator reports, and read-only operational diagnostics (stop reasons, session liveness, and Worktree inventory).
- TUI team-management command, available in the command palette and on `Ctrl+Shift+T`, with the same RPC contract and operational diagnostics; the approval shortcut remains available on `Ctrl+Shift+A`.
- Per-team hard execution deadlines and persisted Developer / Reviewer / Coordinator heartbeat timestamps; stale heartbeats trigger liveness probes while hard deadlines interrupt and recover stalled stages.
- Startup requeues retryable Developer work after session reconciliation, preserving active sessions and respecting per-participant concurrency and iteration limits.

## RPC methods

| Method | Purpose |
| --- | --- |
| `team.create` | Create a team with an iteration limit and optional `worktreeIsolation` |
| `team.start` | Start a team and automatically launch all currently unblocked initial tasks |
| `team.list` | List teams |
| `team.get` | Retrieve a team, tasks, coordinator outcome, and final report |
| `team.inspect` | Read-only operational snapshot: stop events, scheduling diagnostics, session liveness, and Worktree inventory |
| `team.diagnose` | Diagnose scheduling blockers and persist blocked-task/deadlock outcomes |
| `team.cancel` | Interrupt active Developer, Reviewer, and Coordinator sessions and cancel the team |
| `team.pause` | Pause a running team only at a safe checkpoint with no running/review task or active Coordinator session |
| `team.resume` | Resume a paused team by returning it to the running state |
| `team.cleanup_worktrees` | Remove registered participant worktrees after execution stops; pass `force: true` to remove dirty worktrees |
| `participant.add` | Add a participant, role file path, and optional model |
| `participant.open` | Create or reuse a participant session |
| `participant.send` | Send role instructions and an assignment |
| `task.create` | Create a task with criteria and dependencies |
| `task.assign` | Assign or reassign a pending, ready, or failed task to a Developer or custom participant; immediately schedules it when the team is running |
| `task.start` | Mark a task as running after dependency checks |
| `task.execute` | Start an assigned participant and automatically collect its result |
| `task.submit_result` | Manually submit a result for review |
| `task.review` | Approve or reject a result as a reviewer participant |
| `task.approve` | Complete a Reviewer-approved task after explicit human sign-off |
| `task.reject` | Reject human sign-off with a required comment and return the task to ready |

The Coordinator stage starts automatically after all tasks are approved. Its final report and outcome are returned by `team.get`.

## Compatibility baseline

- OpenCode version: **2.2.7**, based on `anthropic-cache-hints`.
- Runtime: Bun / TypeScript.
- Target operating systems: Windows, macOS, and Linux. CI validates clean package installation, runtime exports and typechecks on Ubuntu 24.04, Windows Server 2025 and macOS 15; clean-profile OpenCode 2.6.6 server/GUI activation is tested on Ubuntu and Windows. Interactive TUI startup/reconciliation uses a Linux pseudo-terminal and is tested on Ubuntu; Windows also verifies TUI module loading and command registration. tmux and POSIX shells are not runtime dependencies.

## Design principles

1. **Role and model are separate.** A role describes behavior and responsibilities; a model describes the execution engine.
2. **Participant sessions are isolated.** Developer work, each review run, and final coordination have separate OpenCode session IDs.
3. **Orchestration is explicit.** Tasks have states, owners, dependencies, and acceptance criteria.
4. **Recoverability is durable.** Persist checkpoints and events; reconcile stored work with actual OpenCode sessions after restart.
5. **Safe by default.** Reviewer sessions enforce read-only access with OpenCode permissions: deny all by default and allow only file reading and search capabilities. Role prompts provide additional guidance but are not treated as an authorization boundary.
6. **Bounded autonomy.** Teams have iteration limits plus pause, cancellation, and human approval controls.
7. **UI is replaceable.** The orchestration core must not depend on Desktop-only or TUI-only APIs.

## Package layout

- `src/index.ts` — plugin entry point and service registration.
- `src/rpc.ts` — RPC surface and shared typed client contract (`@opencode/super-tools/rpc`).
- `src/tui.ts` — TUI human-approval adapter (`@opencode/super-tools/tui`).
- `packages/gui-plugins/src/super-tools/` — Desktop GUI approval adapter.
- `src/storage/state.ts` — durable typed state adapter.
- `src/team/manager.ts` — team, participant, task, review, and coordinator lifecycle.
- `src/team/participant-runtime.ts` — isolated OpenCode participant, reviewer, and coordinator sessions.
- `src/team/session-monitor.ts` — event-driven result collection, active-session seeding, and autonomous orchestration.
- `src/team/session-activity.ts` — OpenCode session busy/idle activity detection.
- `src/team/session-transcript.ts` — ordered assistant-text extraction for terminal-session recovery.
- `src/team/reviewer-decision.ts` — strict reviewer decision parser.
- `src/team/coordinator-decision.ts` — strict coordinator outcome parser.
- `src/team/*.test.ts` — lifecycle and decision parser tests.
- `agents/*/soul.md` — editable role instructions.

## Known limitations

- The Desktop GUI and TUI management surfaces are command-driven and use sequential host dialogs rather than persistent dashboards. The built-in flow creates the standard Developer, Reviewer, and Coordinator roles; additional participants and tasks can be configured from the team-management flow. Persistent dashboards and richer team-level policy controls are optional future enhancements.
- Team mutations that can race with scheduling or lifecycle changes (task creation, assignment, start, blocking, diagnostics, pause, and cancellation) are serialized by a per-team lock inside one `TeamManager` instance. This prevents in-process read/modify/write races; it is not a cross-process transaction. OpenCode `context.storage` exposes no atomic compare-and-swap primitive, so independent plugin runtimes sharing the same storage can still race on arbitrary team/task updates. Deterministic session reservations prevent ID divergence only; they do not provide general mutual exclusion or transactional consistency.
- Role files are loaded from the package role directory by default; custom paths can be supplied on the participant definition.
- Automatic collection uses the current durable `session.text.started` / `session.text.ended` lifecycle. `session.message.content.updated` is retained only as a legacy replay fallback; current OpenCode marks it replay-only. Text blocks are ordered by message creation and ordinal. Tool output and reasoning are intentionally excluded from task results.
- Coordinator follow-up proposals are intentionally limited to the configured Developer participant. Human-only decisions and tasks requiring external side effects remain escalation points.
- If Reviewer or Coordinator prompt delivery has an ambiguous transport outcome, recovery retries with the same persisted session/message ID pair to avoid adding a duplicate prompt. Confirmed missing sessions or terminal execution failures release the old pair before a replacement is created; malformed decisions remain subject to transcript recovery and bounded watchdog retries.
- Transcript replay is best-effort: OpenCode `session.context` exposes only messages after the latest compaction boundary. If the required Reviewer/Coordinator decision is absent, malformed, or inaccessible, the plugin safely starts a replacement stage (except a Coordinator escalation that explicitly requires human attention and has no follow-up tasks).
- Interrupted Developer tasks are reconciled to a retryable state and automatically requeued after startup; active Developer executions continue without duplication.
- Team cancellation is exposed through `team.cancel`; the cancelled state is persisted before session interrupts begin, immediately revoking authorization for late Developer results, Reviewer decisions, and Coordinator outcomes. Active Developer, Reviewer, and Coordinator sessions are then interrupted, and running tasks are marked failed.
- Pause is deliberately checkpoint-only: `team.pause` rejects while any task is running or awaiting review, or while a Coordinator session is assigned. It does not interrupt sessions or discard in-flight results. Once the team reaches a safe checkpoint, it enters `paused`; the scheduler does not start more work until `team.resume` returns it to `running`. Both transitions are persisted and audited. A paused team survives restart as paused.
- Per-task Worktree isolation is not implemented: the current mode isolates each Developer/custom participant and exposes safe team-level cleanup. The Desktop GUI and TUI team-management adapters are implemented; they are command-driven rather than persistent dashboards. Team-level approval policies, approval queues, and a dedicated approval-history view are also not implemented; per-task human sign-off and its audit history are available. Execution timeout defaults to 30 minutes and heartbeat staleness to 5 minutes; both are configurable per team (1 second–24 hours, with heartbeat timeout no greater than the execution timeout). A stale heartbeat alone never kills an active session: the watchdog probes liveness and uses the hard deadline for interruption.
- GitHub CI and local typecheck/tests must pass before merging.

## Scheduling diagnostics

Call `team.diagnose` to inspect scheduling health. The diagnostic pass detects missing or ineligible assignees, missing dependencies, dependencies that have become blocked/failed/cancelled, dependency cycles in persisted state, and exhausted retry limits. Unrecoverable tasks are moved to `blocked`; that state is terminal for automatic scheduling and requires reassignment or human intervention. If no active or eligible work remains, the team moves from `running` to `failed` instead of remaining indefinitely active. Diagnostics are written to the team audit log (`team.diagnostics_completed` and `team.deadlocked`).

This pass is deterministic and safe to repeat. Runtime stall detection is implemented separately: persisted heartbeats trigger liveness checks, while a hard execution deadline is responsible for interrupting stalled stages. A stale heartbeat alone does not terminate an active session.

## Delivery status

The core orchestration scope is implemented: durable teams/tasks/audit state, Developer–Reviewer revision cycles, Coordinator synthesis and bounded follow-ups, dependency-aware concurrent scheduling, restart reconciliation, idempotent dispatch reservations, cancellation and safe-point pause/resume, per-task human approval, participant-level Worktree isolation, Desktop GUI/TUI team management, and operational diagnostics with heartbeat/deadline health.

The following are remaining enhancements, not prerequisites for the implemented core workflow:

1. **Per-task Worktree isolation** — currently Worktrees are dedicated per Developer/custom participant.
2. **Advanced approval UX/policy** — team-level approval policies, a central approval queue, and a dedicated approval-history screen; per-task approval and durable audit events already work.
3. **Persistent dashboards** — current GUI/TUI surfaces provide command-driven management and diagnostics, not always-open dashboards.
4. **Additional hardening** — broader cross-runtime concurrency guarantees require transactional storage/CAS support that OpenCode `context.storage` does not currently expose. Transcript recovery remains best-effort when required messages are unavailable after compaction.

## Completion criteria

The core project is considered functionally complete when the Super Tools test suite, package/GUI/TUI typechecks, core integration checks, cross-platform CI, compliance, standards, and repository-wide required checks pass on the final feature-branch commit. Optional enhancements above do not keep the core project open-ended. The feature branch is not merged automatically; merging remains a separate maintainer decision.
