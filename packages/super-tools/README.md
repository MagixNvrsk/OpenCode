# OpenCode Super Tools

Experimental team orchestration for OpenCode 2.2.7.

The package coordinates independent AI participants through separate OpenCode sessions. Participant role instructions are kept separate from model configuration; each participant can use an explicitly selected model or inherit the initiating session's model.

## Current implementation

- OpenCode plugin entry point using the 2.2.7 `Plugin.define` contract.
- Durable team, task, participant-session, and audit-event storage using `context.storage`.
- Team lifecycle validation, participant assignment, task creation, and bounded iteration configuration.
- One OpenCode session per developer participant, with explicit or inherited model selection.
- Task delivery through `context.session.prompt`.
- Automatic loading of each participant editable `soul.md` from the package role directory, with optional per-call instruction overrides.
- Task lifecycle: pending/ready/failed → running → review → completed, with rejected reviews returning tasks to ready.
- Dependency checks and per-participant single-running-task guard.
- Reviewer identity validation: only a participant with the `reviewer` role can review submitted results.
- Automatic assistant-text collection from OpenCode session execution/content events.
- Automatic Developer → Reviewer → Developer revision loop. Each review gets a task-bound isolated OpenCode session.
- Reviewer decisions use a strict JSON contract; rejected work is sent back to the developer with the review feedback.
- Exhausted tasks are blocked when the configured iteration limit is reached.\n- After every task passes review, a separate Coordinator session synthesizes the evidence and decides between completed and needs-attention.\n- The team is marked completed only after a valid Coordinator completion decision; unresolved items keep it running and are recorded for human follow-up.
- Execution failures, interruptions, and review-start/parse failures are recorded in the audit log.
- RPC control surface for teams, participants, and tasks, including `task.execute`.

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
| `task.start` | Mark a task as running after dependency checks |
| `task.execute` | Start an assigned participant and automatically collect its result |
| `task.submit_result` | Manually submit a result for review |
| `task.review` | Approve or reject a result as a reviewer participant |

## Compatibility baseline

- OpenCode version: **2.2.7**, based on `anthropic-cache-hints`.
- Runtime: Bun / TypeScript.
- Target operating systems: Windows, macOS, and Linux. Windows is a first-class target; tmux and POSIX shells are not runtime dependencies.

## Design principles

1. **Role and model are separate.** A role describes behavior and responsibilities; a model describes the execution engine.
2. **Participant sessions are isolated.** Developer work and each review run have separate OpenCode session IDs linked to the task.
3. **Orchestration is explicit.** Tasks have states, owners, dependencies, and acceptance criteria.
4. **Recoverability is durable.** Persist checkpoints and events; reconcile stored work with actual OpenCode sessions after restart.
5. **Safe by default.** Reviewers should be read-only unless explicitly granted more permissions. Destructive or external side effects require policy checks.
6. **Bounded autonomy.** Teams have iteration limits plus pause, cancellation, and human approval controls.
7. **UI is replaceable.** The orchestration core must not depend on Desktop-only or TUI-only APIs.

## Package layout

- `src/index.ts` — plugin entry point and service registration.
- `src/rpc.ts` — RPC surface.
- `src/storage/state.ts` — durable typed state adapter.
- `src/team/manager.ts` — team, participant, task, and review lifecycle.
- `src/team/participant-runtime.ts` — isolated OpenCode participant sessions and reviewer execution.
- `src/team/session-monitor.ts` — event-driven result collection and autonomous review/revision loop.
- `src/team/reviewer-decision.ts` — strict reviewer decision parser.
- `src/team/manager.test.ts` and `src/team/reviewer-decision.test.ts` — lifecycle and parser tests.
- `agents/*/soul.md` — editable role instructions.

## Known limitations

- No Desktop panel or TUI screen yet.
- Role files are loaded from the package role directory by default; custom paths can be supplied on the participant definition.
- Automatic collection captures assistant text blocks from the session event stream. Tool output and reasoning are intentionally excluded from the task result.
- The Coordinator does not yet create and assign follow-up tasks automatically; `needs_attention` is an explicit human escalation point.
- If reviewer execution fails or its response is malformed, the task remains in review and the failure is recorded for manual intervention.
- Restart reconciliation, cancellation propagation, timeout handling, worktree isolation, and UI adapters still need implementation.
- GitHub CI and local typecheck/tests must pass before merging.

## Next milestones

1. Validate the package with repository typecheck and unit-test commands.
2. Add the Coordinator completion/synthesis stage and explicit human escalation paths.
3. Confirm event content-update semantics and add end-to-end orchestration tests.
4. Add dependency scheduling, restart recovery, cancellation, and timeout handling.
5. Add separate Desktop GUI and TUI adapters.
