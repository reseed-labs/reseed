# Reseed · Phase 1–20 engineering audit

> For the active release decision and exact `main` evidence, see [issue #252](https://github.com/reseed-labs/reseed/issues/252). See [the 19 December verification update](FOLLOW-UP.md) for the historical combined-candidate results. The assessment below preserves the earlier snapshot.

**Decision on 19 December 2026** — Keep `1.0.0-rc.1` under review. Do not start the extended roadmap.

Start with the [independent review packets](REVIEW.md), [external trial](../../../external-developer-trial.md) and [maintainer verdict](FINAL-AUDIT-REPORT.md). The sections below separate the historical baseline, observed behavior and decisions still requiring an owner.

| Review | Evidence |
|---|---|
| Scope | [Baseline](01-baseline-assessment.md) · [Requirements](02-requirements-traceability.md) · [Phase outcomes](03-phase-by-phase-audit.md) |
| Engineering | [Architecture](04-architecture-audit.md) · [Security](05-security-audit.md) · [Protocol](06-protocol-compliance.md) |
| Reproduction | [Commands and results](07-testing-verification.md) · [Live network evidence](08-live-network-evidence.md) |
| Follow-up | [Remediation](09-remediation-report.md) · [Documentation](10-documentation-audit.md) · [Repository synchronization](11-github-sync-report.md) |
| Release | [Readiness](12-release-readiness.md) · [Limitations](13-known-limitations.md) |

## Which revision the evidence covers

The assessment includes [#249](https://github.com/reseed-labs/reseed/pull/249) and [#254](https://github.com/reseed-labs/reseed/pull/254). The [GitHub snapshot](11-github-sync-report.md) identifies the smaller set integrated into main. Keep the release on hold until the outstanding reviews, integrations and release gates are complete.

## Resuming a verification

Fetch main, record its full SHA and use a clean worktree. Compare the functional tree with the source paths in the matrix. Rerun the commands for any changed area, the full candidate gates and all workflows on the actual merge. Keep each attempt's evidence with its original development network. Never copy unknown attempts into a fresh identity to force execution. The candidate package checksums apply only to their recorded source. Record later results separately so a new run cannot overwrite the historical evidence.
