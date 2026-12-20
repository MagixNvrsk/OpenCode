# OpenCode Super Tools

OpenCode Super Tools is an experimental team-orchestration extension for OpenCode 2.2.7.

The extension coordinates independent AI participants through separate OpenCode sessions. Participant role instructions are stored separately from model configuration, and each participant can use an explicitly selected model or inherit the initiating session's model.

## Current implementation

- OpenCode plugin entry point using the 2.2.7 `Plugin.define` contract.
- Durable team, task, participant-session, and audit-event storage using `context.storage`.
- Team lifecycle validation, participant assignment, task creation, and bounded iteration configuration.
- Participant runtime that creates one OpenCode session per participant.
- Model selection: explicit participant model, otherwise the initiating session's model when supplied.
- Task delivery through `context.session.prompt`.
- RPC methods: `team.create`, `team.list`, `task.create`, `participant.open`, and `participant.send`.
- Initial unit tests for team lifecycle and persistence.

## Compatibility baseline

- OpenCode version: **2.2.7**, based on the `anthropic-cache-hints` branch.
- Runtime: Bun / TypeScript, following the host repository conventions.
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
- `src/rpc.ts` — RPC surface for team and participant operations.
- `src/storage/state.ts` — durable typed state adapter.
- `src/team/manager.ts` — team, participant, and task lifecycle.
- `src/team/participant-runtime.ts` — isolated OpenCode participant sessions.
- `src/team/manager.test.ts` — initial lifecycle and persistence tests.
- `agents/*/soul.md` — editable role instructions.

## RPC methods

| Method | Purpose |
| --- | --- |
| `team.create` | Create a team with an iteration limit |
| `team.list` | List all teams |\n| `team.get` | Retrieve a team and its tasks by ID |\n| `participant.add` | Add a participant, role file path, and optional model selection |
| `task.create` | Add a task and acceptance criteria |
| `participant.open` | Create or recover a participant session |
| `participant.send` | Send role instructions and an assignment to a participant |

## Known limitations

- The current RPC layer is an initial control surface; no Desktop panel or TUI screen is implemented yet.
- Role files are currently passed as instruction text by the caller; automatic loading of `soul.md` is not wired in.
- Task execution is submitted to a participant session, but result collection, reviewer loops, dependency scheduling, and completion decisions are not implemented yet.
- Restart reconciliation and cancellation propagation still need implementation.
- Typecheck and tests must run against the full repository before this branch is considered verified.

## Next milestones

1. Validate this package with the repository's Bun typecheck and unit-test commands.
2. Add result collection and task state transitions.
3. Implement developer → reviewer → coordinator review/revision loops.
4. Add dependency-aware scheduling, recovery, cancellation, and audit views.
5. Add separate Desktop GUI and TUI adapters.
