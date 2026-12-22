# Super Tools Release Procedure

## Current beta candidate

- npm package: `opencode-super-tools`
- Candidate version: `0.1.0-beta.0`
- Standalone manifest: `packages/super-tools/package.standalone.json`
- The standalone manifest is public-packable (`private: false`).
- Release verification and publication jobs run on `windows-2025` only.
- No long-lived npm token is stored in CI. Publication uses npm Trusted Publishing (OIDC) and provenance.

## Candidate verification

1. Run `bun run test`, `bun run typecheck`, `bun run check:pack`, `bun run check:standalone`, and `bun run pack:standalone` from this directory.
2. Verify the generated tarball and `SHA256SUMS` together.
3. Test installation in a clean profile and confirm OpenCode host activation.
4. Keep the beta version and changelog entry synchronized.

## Beta publication

1. Ensure the `Super Tools Release` workflow on the repository default branch is the Windows-only version.
2. Create the exact tag `opencode-super-tools-v0.1.0-beta.0` on the reviewed candidate commit.
3. Configure the protected GitHub environment `npm-release` with required reviewers.
4. Configure npm Trusted Publishing for this exact GitHub repository and workflow. Do not add a long-lived npm token to PR or general CI.
5. Manually dispatch **Super Tools Release** with `publish=true` from the matching tag.
6. The workflow verifies and packs the candidate, verifies the checksum, enforces the tag/version/private gates, and publishes with provenance using the npm `beta` dist-tag.

The workflow is manual-only. Pull requests, branch pushes and tag creation never publish. The workflow must complete successfully before the changelog or release status is described as published.

## Rollback / deprecation

npm unpublish is not the normal rollback mechanism. If a published version is defective:

1. Stop further promotion and identify the affected exact version.
2. Deprecate it with `npm deprecate opencode-super-tools@<VERSION> "<reason and fixed version>"`.
3. Prepare and validate a patch release through the same clean-install and host-activation gates.
4. Publish the fixed version with provenance, then update the bilingual installation/troubleshooting notes.
5. If credentials or the trusted publisher are compromised, disable the npm trusted publisher and rotate/revoke the relevant GitHub environment access before resuming.

Keep the prior tarball artifact and workflow run as the reproducibility record. Do not delete or rewrite published versions as a routine rollback.
