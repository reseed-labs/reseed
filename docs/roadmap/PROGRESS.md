# Reseed Phase Progress

This ledger records phase status for the [Master Roadmap](MASTER_ROADMAP.md). A
phase is marked **Complete** only after its implementation has merged and its
completion audit has recorded evidence. Phase status is not inferred from
committed code alone.

**Last verified:** 2026-12-12

## Verified baseline

| Check | Result |
|---|---|
| `main` SHA | `9e9686af423a73490c1bb6f5266e6bcdc4f8d3e2` |
| Working tree | Clean; `HEAD == origin/main` |
| `npm run check` | Passed — 23 test files / 425 tests |
| `npm run build` | Passed |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| Linux CI | Passed on `9e9686a` |
| Windows CI | Passed on `9e9686a` |
| Quickstart E2E | Passed on `9e9686a` |
| Open pull requests | 0 |
| License | Pending — no `LICENSE` file; Apache-2.0 selected in Phase 3 |

## Phase ledger

| Phase | Name | Status | Tracking | Evidence |
|---|---|---|---|---|
| 1 | Initial architecture | Complete | — | Approved roadmap baseline; three-package boundaries defined in [AGENTS.md](../../AGENTS.md) and [ADR-0001](../adr/0001-phase1-plan.md). |
| 2 | Execution engine | Complete | — | Execution engine, evidence store, checkpoint handling, reset recovery, and canonical `reseed apply` merged before phase tracking. Verified at `9e9686a` by 23 test files / 425 tests, build, Linux and Windows CI, and Quickstart E2E. |
| 3 | Engineering hardening | Complete | [#63](https://github.com/reseed-labs/reseed/issues/63) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-3-audit](audits/phase-3-audit.md)). Merged 2026-12-12 via PRs #65, #67, #69–#75, #77, #79, #81, #83–#85, #87, #89; integrated `main` verified after merges (39 test files / 561 tests). |
| 4 | Manifest schema and validation | Complete | [#90](https://github.com/reseed-labs/reseed/issues/90) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-4-audit](audits/phase-4-audit.md)), under the documented Phase 3-gate exception in #90. Merged 2026-12-12 via PRs #91, #92, #94, #96, #98, #100, #102. |
| 5 | Contributor and CI experience | In progress — implementation complete, merges pending | [#103](https://github.com/reseed-labs/reseed/issues/103) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-5-audit](audits/phase-5-audit.md)). P5-00–P5-08 implemented; #105/#106/#107 merged, #109/#111/#113/#115/#117/#119 open awaiting maintainer merge. Per the update policy below, Phase 5 is not marked Complete until its implementation has merged. |
| 6 | Account data management | In progress — implementation complete, merges pending | [#122](https://github.com/reseed-labs/reseed/issues/122) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-6-audit](audits/phase-6-audit.md)), under the documented Phase 5-gate exception in #122. P6-01–P6-07 implemented as stacked, CI-green PRs awaiting maintainer merge; per the update policy below, Phase 6 is not marked Complete until its implementation has merged. |
| 7 | Claimable balance management | In progress — implementation complete, merges pending | [#139](https://github.com/reseed-labs/reseed/issues/139) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-7-audit](audits/phase-7-audit.md)), under the documented Phase 6-gate exception in #139. P7-01–P7-07 implemented as stacked, CI-green PRs awaiting maintainer merge; per the update policy below, Phase 7 is not marked Complete until its implementation has merged. |
| 8 | Signer and threshold convergence | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 9 | Classic operation coverage | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 10 | Manifest profiles and environments | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 11 | Advanced planning and preview | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 12 | Recovery and evidence management | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 13 | Project tooling | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 14 | GitHub Actions integration | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 15 | Package distribution | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 16 | Compatibility and supply-chain security | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 17 | Execution reporting | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 18 | Ecosystem adoption | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 19 | Governance and sustainability | Planned | — | Requires scoped issue(s) and an ADR before implementation. Blocked until Phase 3 completes or an exception is approved. |
| 20 | Reseed 1.0 | Planned | — | Requires Phase 1–19 completion and the release requirements in the roadmap. |

## Phase 3 checklist

Phase 3 scope and acceptance criteria are tracked in
[#63](https://github.com/reseed-labs/reseed/issues/63). The completion audit
must attach evidence for each criterion before Phase 3 is marked complete.

- [x] Verify the current baseline and CI state.
- [x] Add the approved roadmap and this progress ledger.
- [x] Resolve and apply the repository license.
- [x] Reconcile the backlog and open issues with the verified baseline.
- [x] Complete the Phase 3 security and regression test work.
- [x] Synchronize public documentation with implemented behavior.
- [x] Record release-readiness and maintenance procedures.
- [x] Produce and merge the Phase 3 completion audit.

## Update policy

- Update this ledger in the pull request that changes a phase status.
- Record the merged PR number and merge SHA when a phase or child issue closes.
- Never mark a phase complete because a branch exists or a pull request is
  open.
- Phase 4 or later work remains blocked until Phase 3 completion criteria are
  met or a documented exception is approved.
