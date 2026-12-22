# Super Tools Changelog

All notable changes to the standalone `opencode-super-tools` package are documented here.

This package has not been published. The entries below describe the current release candidate and are not a claim of an npm release.

## [Unreleased]

- Follow-up fixes and compatibility updates after the initial beta.

## [0.1.0-beta.0] - 2026-12-22

- Preserve durable team/task/audit state and crash-safe participant session reservations.
- Support independent task scheduling, dependency gating, Developer → Reviewer revision loops, Coordinator synthesis and bounded follow-ups.
- Require explicit human approval for tasks configured with `requireHumanApproval`.
- Enforce Reviewer read-only OpenCode permissions and reject stale session decisions/results.
- Support safe pause/resume/cancel, restart reconciliation, diagnostics and optional per-participant Git Worktree isolation.
- Provide server, RPC, TUI and experimental Psychoscript GUI entry points from one standalone tarball.
- Target OpenCode 2.6.6, `@opencode/plugin@2.6.6` and GUI contract 1.22. The workspace development package remains on SDK 2.2.7.
- Run standalone package verification and clean-profile OpenCode 2.6.6 activation checks on Windows 2025.
- Document the tested Windows release candidate and distinguish package smoke checks from interactive host activation.

## Release notes

For a versioned release, link the corresponding Git tag. Do not mark a version as released until the npm publication workflow completes successfully.
