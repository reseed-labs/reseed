# Phase 20 audit — Stable release preparation

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Verdict** — Release candidate prepared on the feature branch on 2026-12-18. Stable release approval and publication remain pending.

The workspace is synchronized at `1.0.0-rc.1`. The [candidate guide](../../stable-release-candidate.md) describes the public package entry points, CLI and manifest contracts, security limitations, migration policy and release gates. The [contract snapshot](../../../release/contract-snapshot.json) detects changes to built declarations, CLI help and exit codes. It conservatively includes internal declarations and comments.

## Verification

- `npm run release:check` passed, including typecheck, lint, 945 unit tests, examples, documentation links, API and contract checks, archive reproducibility and an isolated consumer installation.
- `npm run test:e2e` passed on disposable Quickstart with 19 tests across 7 files.
- `npm audit --audit-level=high` reported zero vulnerabilities.
- `npm run security:verify -- --output <new-directory>` generated unsigned build-input and SBOM evidence. The local candidate tree was dirty at verification time.
- A deliberate CLI snapshot change caused the contract check to fail. The snapshot was restored.

## Remaining gates

Review the exact committed candidate and its hosted checks. Record a maintainer security and compatibility review, confirm the copyright holder and registry ownership, and approve the release and supported-version window. The security evidence is unsigned. Public testnet operation, registry publication and signed provenance have not been verified. No tag or publication was performed.

The extended track starts after Phase 20 under the master roadmap. Its scope must respect the repository's prohibition on custom smart contracts.
