# Reseed Phase Progress

This ledger records phase status for the [Master Roadmap](MASTER_ROADMAP.md). A
phase is marked **Complete** only after its implementation has merged and its
completion audit has recorded evidence. Phase status is not inferred from
committed code alone.

**Last verified:** 2026-12-15

## Verified baseline

| Check | Result |
|---|---|
| `main` SHA | `e5ce91d767dca768fda6f80a27a9635989a26c27` |
| Working tree | Clean; `HEAD == origin/main` |
| `npm run check` | Passed — 54 test files / 687 tests |
| `npm run build` | Passed |
| `npm run validate:examples` | Passed — 5 example manifest files |
| `node scripts/check-docs-drift.mjs` | Passed — 52 files / 459 relative links |
| `npm audit --audit-level=high` | 0 vulnerabilities |
| Linux CI | Passed on `e5ce91d` |
| Windows CI | Passed on `e5ce91d` |
| Quickstart E2E (CI) | Passed on `e5ce91d` |
| CodeQL | Passed on `e5ce91d` |
| Open pull requests | 2 automated Dependabot PRs (`#154`, `#155`); 0 pending Phase 1–7 PRs |
| License | Apache-2.0 (`LICENSE` + `package.json`, merged via PR `#69`) |

## Phase ledger

| Phase | Name | Status | Tracking | Evidence |
|---|---|---|---|---|
| 1 | Initial architecture | Complete | — | Approved roadmap baseline; three-package boundaries defined in [AGENTS.md](../../AGENTS.md) and [ADR-0001](../adr/0001-phase1-plan.md). |
| 2 | Execution engine | Complete | — | Execution engine, evidence store, checkpoint handling, reset recovery, and canonical `reseed apply` merged before phase tracking. Verified at `9e9686a` by 23 test files / 425 tests, build, Linux and Windows CI, and Quickstart E2E. |
| 3 | Engineering hardening | Complete | [#63](https://github.com/reseed-labs/reseed/issues/63) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-3-audit](audits/phase-3-audit.md)). Merged 2026-12-12 via PRs #65, #67, #69–#75, #77, #79, #81, #83–#85, #87, #89; integrated `main` verified after merges (39 test files / 561 tests). |
| 4 | Manifest schema and validation | Complete | [#90](https://github.com/reseed-labs/reseed/issues/90) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-4-audit](audits/phase-4-audit.md)), under the documented Phase 3-gate exception in #90. Merged 2026-12-12 via PRs #91, #92, #94, #96, #98, #100, #102. |
| 5 | Contributor and CI experience | Complete | [#103](https://github.com/reseed-labs/reseed/issues/103) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-5-audit](audits/phase-5-audit.md)). Merged 2026-12-12 via PRs #105–#107, #109, #111, #113, #115, #117, #119, #121. Deferred non-critical follow-ups remain documented in §5 (`validate:examples` CI composition decision). |
| 6 | Account data management | Complete | [#122](https://github.com/reseed-labs/reseed/issues/122) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-6-audit](audits/phase-6-audit.md)), under the documented Phase 5-gate exception in #122. Merged 2026-12-12 via PRs #124, #126, #128, #130, #132, #134, #136, #138 (`ADR-0008` `dataEntries[]` end-to-end). |
| 7 | Claimable balance management | Complete | [#139](https://github.com/reseed-labs/reseed/issues/139) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-7-audit](audits/phase-7-audit.md)), under the documented Phase 6-gate exception in #139. Merged 2026-12-12 via PRs #141, #143, #145, #147, #149, #151, #153 (`ADR-0009` `claimableBalances[]` / `claimableClaims[]` end-to-end). |
| 8 | Signer and threshold convergence | Complete | [#164](https://github.com/reseed-labs/reseed/issues/164) | Completion audit verdict: `COMPLETE_WITH_EXCEPTIONS` ([phase-8-audit](audits/phase-8-audit.md)), under ADR-0010 (#157). Merged 2026-12-15 via PRs #157, #159, #161, #163, #165; integrated `main` verified after merges (57 test files / 740 tests, signer-convergence E2E green on GitHub). Deferred non-critical follow-ups remain documented in the audit §5/E4. |
| 9 | Classic operation coverage | In progress | [#167](https://github.com/reseed-labs/reseed/issues/167) | Scoped by ADR-0011 (tranche-ordered: bump sequence + set trustline flags, path payments, offers, sponsored reserves, clawback, liquidity pools). No operation is advertised as supported until it meets all ten §12 requirements. [Phase 9 audit](audits/phase-9-audit.md) is ready for review; merge and scope exceptions remain recorded there. |
| 10 | Manifest profiles and environments | In progress | — | [ADR-0013](../adr/0013-project-profiles.md) and [Phase 10 audit](audits/phase-10-audit.md) cover the implementation. Merge verification remains pending. |
| 11 | Advanced planning and preview | In progress | — | [ADR-0014](../adr/0014-execution-preview.md) and [Phase 11 audit](audits/phase-11-audit.md) cover the implementation. Merge verification remains pending. |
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
