# OpenCode Super Tools

Experimental team orchestration for OpenCode 2.2.7.

The package coordinates independent AI participants through separate OpenCode sessions. Participant role instructions are kept separate from model configuration; each participant can use an explicitly selected model or inherit the initiating session's model.

## Current implementation

- OpenCode plugin entry point using the 2.2.7 `Plugin.define` contract.
- Durable team, task, participant-session, and audit-event storage using `context.storage`.
- Team lifecycle validation, participant assignment, task creation, and bounded iteration configuration.
- One OpenCode session per participant, with explicit or inherited model selection.
- Task delivery through `context.session.prompt`.
- Task lifecycle: pending/ready → running → review → completed, with rejected reviews returning tasks to ready.
- Dependency checks before a task can start.
- Reviewer identity validation: only a participant with the `reviewer` role can approve or reject a submitted result.
- Audit events for task start, result submission, and review decisions.
- RPC control surface for teams, participants, and tasks.

## RPC methods

| Method | Purpose |
| --- | --- |
| `team.create` | Create a team with an iteration limit |
| `team.list` | List teams |
| `team.get` | Retrieve a team and its tasks |
| `participant.add` | Add a participant, role file path, and optional model |
| `participant.open` | Create or reuse a participant session |
| `participant.send` | Send role instructions and an assignment |
| `task.create` | Create a task with criteria and dependencies |
| `task.start` | Start a task when dependencies are complete |
| `task.submit_result` | Submit a participant's result for review |
| `task.review` | Approve or reject a result as a reviewer participant |

## Compatibility baseline

- OpenCode version: **2.2.7**, based on `anthropic-cache-hints`.
- Runtime: Bun / TypeScript.
- Target operating systems: Windows, macOS, and Linux. Windows is a first-class target; tmux and POSIX shells must not be runtime dependencies.
- Existing OpenCode sessions and provider configuration remain the source of truth for model availability.

## Design principles

1. **Role and model are separate.** A role describes behavior and responsibilities; a model describes the execution engine.
2. **One participant, one session.** Participant messages and results retain their originating session and task identifiers.
3. **Orchestration is explicit.** Tasks have states, owners, dependencies, and acceptance criteria.
4. **Recoverability is durable.** Persist checkpoints and events; reconcile stored work with actual OpenCode sessions after restart.
5. **Safe by default.** Reviewers should be read-only unless explicitly granted more permissions. Destructive or external side effects require policy checks.
6. **Bounded autonomy.** Teams have iteration limits plus pause, cancellation, and human approval controls.
7. **UI is replaceable.** The orchestration core must not depend on Desktop-only or TUI-only APIs. GUI and TUI are separate clients.

## Package layout

- `src/index.ts` — plugin entry point and service registration.
- `src/rpc.ts` — RPC surface.
- `src/storage/state.ts` — durable typed state adapter.
- `src/team/manager.ts` — team, participant, task, and review lifecycle.
- `src/team/participant-runtime.ts` — isolated OpenCode participant sessions.
- `src/team/manager.test.ts` — lifecycle and persistence tests.
- `agents/*/soul.md` — editable role instructions.

## Known limitations

- No Desktop panel or TUI screen yet.
- Role files are currently passed as instruction text by the caller; automatic loading of `soul.md` is not wired in.
- Result submission is currently an explicit RPC operation. The runtime does not yet automatically collect a completed assistant response from the participant session.
- The autonomous Developer → Reviewer → Coordinator loop is not implemented yet.
- Restart reconciliation, cancellation propagation, timeout handling, and worktree isolation still need implementation.
- Repository CI has not yet confirmed typecheck and package tests for this branch.

## Next milestones

1. Validate the package with repository typecheck and unit-test commands.
2. Connect participant session completion to durable task result submission.
3. Implement developer → reviewer → coordinator review/revision loops.
4. Add dependency-aware scheduling, recovery, cancellation, and audit views.
5. Add separate Desktop GUI and TUI adapters.
