# OpenCode Super Tools

OpenCode Super Tools is an experimental team-orchestration extension for OpenCode 2.2.7.

The project adds a coordinated team of AI participants to an OpenCode workspace. Each participant has a role (stored separately from model configuration), can use an explicitly selected OpenCode model or inherit the active session model, and works through its own OpenCode session.

## Project goals

- Create, inspect, pause, resume, and stop named agent teams.
- Define participants with editable role instructions in `soul.md` files.
- Select a model per participant, with an `inherit-current` option.
- Run participants in separate OpenCode sessions and preserve session provenance.
- Coordinate work through explicit tasks, dependencies, and completion criteria.
- Support implementation, independent review, revision, and verification cycles.
- Persist team state, task state, checkpoints, and an append-only event history.
- Provide a shared activity feed, initially through the most stable available plugin interface.
- Keep the server-side orchestration core independent from Desktop GUI and TUI presentation layers.

## Compatibility baseline

- OpenCode version: **2.2.7** (the repository branch this work is based on).
- Runtime: Bun / TypeScript, following the host repository conventions.
- Target operating systems: Windows, macOS, and Linux. Windows compatibility is a first-class requirement; do not make tmux or a POSIX shell a runtime dependency.
- Existing OpenCode sessions and model/provider configuration remain the source of truth for model availability and participant execution.

## Design principles

1. **Role and model are separate.** A role describes behavior and responsibilities; a model describes the execution engine.
2. **One participant, one session.** Participant messages and results must retain their originating session and task identifiers.
3. **Orchestration is explicit.** Tasks have states, owners, dependencies, acceptance criteria, and bounded retry/iteration policies.
4. **Recoverability is durable.** Persist checkpoints and events; on restart, reconcile persisted work with actual OpenCode sessions instead of assuming that a previously running task is still running.
5. **Safe by default.** Reviewers are read-only unless explicitly granted more permissions. Destructive or external side effects require policy checks.
6. **Bounded autonomy.** Teams have configurable iteration, time, and token/cost limits, plus pause, cancellation, and human approval controls.
7. **UI is replaceable.** The orchestration core must not depend on Desktop-only or TUI-only APIs. GUI and TUI are separate clients of shared core behavior.

## Planned architecture

- **Team Manager** — team and participant definitions, lifecycle, model selection.
- **Orchestrator** — task planning, assignment, dependencies, retries, completion checks.
- **Participant Runtime** — creates and drives isolated OpenCode sessions.
- **Review Engine** — independent review, findings, acceptance decisions, and revision loops.
- **Persistence** — durable team state, task state, checkpoints, and audit events.
- **Event Bus** — normalized events for activity feeds and UI clients.
- **Desktop GUI / TUI** — separate presentation adapters over stable host APIs.

## Initial milestone

The first milestone is deliberately small:

1. Register a Super Tools plugin entry point using the OpenCode 2.2.7 plugin contract.
2. Add validated configuration and role definitions.
3. Create and persist a team with a developer and a read-only reviewer.
4. Start each participant in a separate OpenCode session.
5. Send a bounded task to the developer, collect the result, and request a reviewer assessment.
6. Expose status and events through a stable interface that can be tested without the Desktop GUI.

The first end-to-end test should demonstrate a small code change, independent review, at least one revision when findings are actionable, and a final acceptance decision.

## Development rules

- Keep all Super Tools implementation in this package; avoid modifying unrelated OpenCode packages unless an integration point is demonstrably required.
- Prefer public/stable plugin APIs. Mark experimental API usage and isolate it behind adapters.
- Add tests for state transitions, recovery, task scheduling, and permission boundaries.
- Do not claim a feature is supported until it has been exercised against this repository version.
- Every implementation milestone should be typechecked and documented in its own commit or focused set of commits.
