# Super Tools Release Procedure

## Current state

- npm package: `opencode-super-tools`
- Standalone manifest: `packages/super-tools/package.standalone.json`
- Current candidate version: `0.1.0`
- Publication is intentionally disabled: the standalone manifest remains `private: true`.
- No npm token is stored in pull-request CI. Publication uses npm Trusted Publishing (OIDC) and provenance.

## Prepare a candidate

1. Run `bun run release:prepare -- <VERSION>` to update the standalone manifest version and move the accepted Unreleased entries in `CHANGELOG.md` into a dated version section. Review both changes; the command does not commit or tag.
2. Confirm the supported OpenCode host and SDK versions in `ROADMAP.md`, `README.md` and `README.ru.md`.
3. Run `bun run test`, `bun run typecheck`, `bun run check:pack`, `bun run check:standalone`, and `bun run pack:standalone` from this directory.
4. Review the generated tarball contents and install it in a clean profile.
5. Push a tag named `opencode-super-tools-v<VERSION>` only after the candidate is approved.

## Dry run

Run the **Super Tools Release** workflow manually with `publish=false`. It repeats the standalone checks and uploads the exact tarball as a workflow artifact. This path has no publication permission and does not require npm credentials.

GitHub only makes a `workflow_dispatch` workflow available after its workflow file exists on the repository's default branch. If this file is present only on a feature branch, the manual workflow will not appear in the Actions UI and cannot be dispatched yet. Do not change the default branch or merge a feature PR solely to expose the dry-run workflow. Until it is available, run the five verification/packing commands from **Prepare a candidate** locally (or in an already-approved CI environment) and retain the generated tarball and `SHA256SUMS` together. This limitation does not authorize publication.

## Publication gates

Actual publication is a separate manual action and requires all of the following:

- Explicit release authorization from the repository owner.
- `private: false` in the standalone manifest committed on the tagged revision.
- A tag exactly matching `opencode-super-tools-v<VERSION>` and the manifest version.
- A protected GitHub environment named `npm-release` with required reviewers.
- npm Trusted Publishing configured for this repository and workflow; do not add a long-lived npm token to PR or general CI.
- The workflow manually dispatched with `publish=true`.

The publish job uses npm OIDC trusted publishing and `npm publish --provenance --access public`. It is not triggered by pull requests, pushes, or tag creation alone. If any gate is missing, publication must fail closed.

## Rollback / deprecation

npm unpublish is not the normal rollback mechanism. If a published version is defective:

1. Stop further promotion and identify the affected exact version.
2. Deprecate it with `npm deprecate opencode-super-tools@<VERSION> "<reason and fixed version>"`.
3. Prepare and validate a patch release through the same clean-install and host-activation gates.
4. Publish the fixed version with provenance, then update the bilingual installation/troubleshooting notes.
5. If credentials or the trusted publisher are compromised, disable the npm trusted publisher and rotate/revoke the relevant GitHub environment access before resuming.

Keep the prior tarball artifact and workflow run as the reproducibility record. Do not delete or rewrite published versions as a routine rollback.
