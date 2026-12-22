# Super Tools Changelog

All notable changes to the standalone `opencode-super-tools` package are documented here.

This package has not been published. The entries below describe the current release candidate and are not a claim of an npm release.

## [Unreleased]

- Preserve durable team/task/audit state and crash-safe participant session reservations.
- Support independent task scheduling, dependency gating, Developer → Reviewer revision loops, Coordinator synthesis and bounded follow-ups.
- Require explicit human approval for tasks configured with `requireHumanApproval`.
- Enforce Reviewer read-only OpenCode permissions and reject stale session decisions/results.
- Support safe pause/resume/cancel, restart reconciliation, diagnostics and optional per-participant Git Worktree isolation.
- Provide server, RPC, TUI and experimental Psychoscript GUI entry points from one standalone tarball.
- Target OpenCode 2.6.6, `@opencode/plugin@2.6.6` and GUI contract 1.22. The workspace development package remains on SDK 2.2.7.
- Verify clean npm installation, runtime exports and server/TUI/GUI typechecks on Ubuntu, Windows and macOS; verify clean-profile OpenCode 2.6.6 server/GUI activation on Ubuntu and Windows, plus interactive TUI reconciliation on Ubuntu.
- Document the tested OS matrix and distinguish package smoke checks from interactive host activation.

## Release notes

For a versioned release, move the relevant Unreleased entries under a dated version heading and link the corresponding Git tag. Do not mark a version as released until the npm publication workflow completes successfully.
