# Release Readiness & Maintenance

Gates that must be true before any Reseed tag, release, or package publication, plus the routine maintenance procedures used between releases. This document records readiness requirements only — it never authorizes publishing. Phase 15 prepares review archives and compatibility checks. Publication governance remains a separate release gate.

The 1.0 release candidate is under review. Until a maintainer explicitly approves a release, nothing is tagged, released, or published.

The [historical release assessment](roadmap/audits/phase-1-20/12-release-readiness.md) records earlier builds. Its package names and archive digests predate the [scope migration](package-distribution.md#migration). Repeat verification on the reviewed commit before relying on release evidence.

## 1. Release-readiness checklist

### License and package metadata

- [x] Apache-2.0 `LICENSE` present at the repository root. The root manifest, all three workspace manifests and their lockfile entries declare `Apache-2.0`.
- [x] The maintainer confirmed `Copyright 2026 Reseed Labs` on 19 December 2026. Recheck the notice and licenses when preparing release archives.
- [ ] Target version decided; root and workspace `version` fields in sync (workspace dependencies pin exact sibling versions).
- [ ] Source manifests retain `private: true`. Inspect the three allowlisted archives and verify that only their generated package manifests omit `private`, with the intended names, versions, metadata and license.
- [ ] Confirm the intended npm owner with `npm whoami` and `npm org ls reseed-labs "$(npm whoami)" --json` on the public registry. Verify the exact names `@reseed-labs/stellar`, `@reseed-labs/core` and `@reseed-labs/cli` and publishing rights for each. A missing package response alone cannot establish availability.
- [ ] Get explicit approval for the first registry operation. [npm staging](https://docs.npmjs.com/staged-publishing/) creates a public `0.0.0-stage` placeholder for each new package. Use local archives for rehearsals. Before enabling [trusted publishing](https://docs.npmjs.com/trusted-publishers/), review the exact workflow and environment and verify each package's permissions. The existing archive preparation workflow has no publishing role.

### Verification

- [ ] `npm run check` and `npm run build` pass locally from a clean `npm ci`.
- [ ] CI green: Linux **and** Windows jobs (`ci.yml`), Disposable Quickstart E2E (`e2e-quickstart.yml`), Dependency Review, and CodeQL.
- [ ] Verify the [governed Fetch SDK inputs](fetch-sdk-distribution.md) before installation. Audit the workspace and the [isolated archive consumer](package-distribution.md#if-the-consumer-audit-fails). Require zero production findings in both graphs and keep the high-severity workspace gate.
- [ ] `package-lock.json` committed and in sync with the manifests.

### Security and scope guardrails

- [ ] Guardrails intact: mainnet refused, Stellar RPC only (no Horizon), `@stellar/stellar-sdk` imports only in `packages/stellar`, no secrets or funded keys in the diff (governance suites green).
- [ ] Error-code registry (`error-codes.md`, once merged) updated for any new or changed codes.
- [ ] `SECURITY.md` supported-versions and reporting process still accurate.

### Documentation

- [ ] README and guides describe the shipped behavior only (commands, flags, exit codes, limitations); no stale pending claims or brittle hardcoded counts.
- [ ] Documentation ownership respected: files owned by active issues are coordinated, not rewritten opportunistically (see `CONTRIBUTING.md`).

### Approval

- [ ] Explicit maintainer approval recorded on the release issue or pull request before any tag or publication step.
- [ ] No self-merge: the releasing change is reviewed and merged by a maintainer.
- [ ] Check the release record for earlier author merges. Preserve the original findings and link the [independent retrospective and owner response](maintainer-guide.md#independent-review-and-past-merges) for each affected change, including unresolved risks and retests.

## 2. Maintenance procedures

### Issue triage

- One concern per issue. Check `AGENTS.md` guardrails and documentation ownership (`docs/wave-backlog/INDEX.md`) before scoping work.
- Record dependencies and blocked-on items in the issue body. Changes to guardrails, CLI contracts, manifest schema, or evidence formats require an ADR first (`AGENTS.md`).
- Map work to the relevant phase tracking issue. Apply the phase/priority/type label taxonomy once the maintainer approves it (decision pending in the Phase 3 tracking issue, #63); until then, tracking-issue checklists are the record.
- Close issues via the merging pull request (`Closes #n`) or a maintainer note when superseded.

### Pull request review

- Branch per issue (`phase-<N>/<issue#>-<slug>`), Conventional Commits, one concern per PR, kept small.
- Complete the pull request template: what changed, how it was tested, commands run, `UNVERIFIED` items, and AI-assistance disclosure.
- Behavioral tests must show a mutation or failure mode proving they fail when the behavior is deliberately broken (see `CONTRIBUTING.md`).
- Required checks (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review) green before merge. Adding new required checks needs explicit maintainer approval.
- Authors do not self-merge; a maintainer reviews and merges.

### Security reports

- Report vulnerabilities only via GitHub private vulnerability reporting, per [SECURITY.md](../SECURITY.md) — never in a public issue, and only with test-only keys/values.
- Maintainer acknowledgement/assessment targets are stated in `SECURITY.md`; fixes land on `main` only (pre-1.0 tags and branches are unsupported).

### Dependency updates

- Dependabot proposes weekly npm and GitHub Actions updates (`.github/dependabot.yml`, limit 5 open PRs each). Review the manifest **and** lockfile diff; never merge a lockfile-skipping bump.
- `@stellar/stellar-sdk` is exact-pinned in `packages/stellar` (the sole SDK boundary). Treat SDK bumps as boundary changes: full `npm run check`, build, and Quickstart E2E must pass.
- `typescript` major bumps (blocked on `typescript-eslint` peer support) and `@types/node` major bumps (must stay aligned with the `node >=22.13.0` baseline) are deliberate toolchain migrations, not automatic updates — see the ignore rationale in `.github/dependabot.yml`.
- After any update: `npm ci`, `npm run check`, `npm run build`, and `npm audit` clean (or exceptions recorded).

## 3. Out of scope here

Registry accounts and credentials, artifact signing/provenance, and supported-version policy beyond `SECURITY.md` require the publication governance gates. See [package distribution](package-distribution.md) for the preparation workflow.

For the triage, roadmap and deprecation workflow, see the [maintainer guide](maintainer-guide.md).
