# Reseed Phase Progress

This ledger records phase status for the [Master Roadmap](MASTER_ROADMAP.md). A
phase is marked **Complete** only after its implementation has merged and its
completion audit has recorded evidence. Phase status is not inferred from
committed code alone.

**Last verified:** 2026-12-19

## Independent verification

The [engineering audit](audits/phase-1-20/README.md) separates established functionality, historical labels, pending owner decisions and live coverage. Use its [phase matrix](audits/phase-1-20/03-phase-by-phase-audit.md) and [verification update](audits/phase-1-20/FOLLOW-UP.md) when evaluating release readiness. Phase 20 remains at `1.0.0-rc.1`. The original audits capture the status at the time they were written.

## Historical baseline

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

## Integrated feature stack

The feature stack landed on `main` at `b8c22e34ceca7162152fd736a497173fdc999ca0` via [#195](https://github.com/reseed-labs/reseed/pull/195). PRs #192–194 and #196–216 were squash merged through their original base branches. #190 and #191 merged into main. The integrated tree matched the reviewed release candidate.

The integration PR passed Linux, Windows, Quickstart, CodeQL, dependency review and runtime checks. The [main CI run](https://github.com/reseed-labs/reseed/actions/runs/50425521588) passed. The [main Quickstart run](https://github.com/reseed-labs/reseed/actions/runs/50425521670) passed.

The earlier #202 Quickstart failure was a fixed sequence target that could be below the current ledger sequence. The integrated test now uses a higher target. #211's package verification cache failure was fixed by allowing registry fallback. #208's timestamp assertion was made deterministic in the later stack. Windows checkout failures on #212 and #213 passed on retry. Intermediate runs cancelled after merging used the same reviewed tree as #216.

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
| 9 | Classic operation coverage | Complete with exceptions | [#230](https://github.com/reseed-labs/reseed/pull/230), `ffccf05` | [Completion audit](audits/phase-9-completion-audit.md) records offers, path payments, bump, trustline flags, sponsorship, clawbacks and pools. Deprecated AllowTrust and account merge remain excluded. |
| 10 | Manifest profiles and environments | Complete | [#204](https://github.com/reseed-labs/reseed/pull/204), [#207](https://github.com/reseed-labs/reseed/pull/207) | [Phase 10 audit](audits/phase-10-audit.md) covers profiles, overlays and inheritance. |
| 11 | Advanced planning and preview | Complete | [#205](https://github.com/reseed-labs/reseed/pull/205) | [Phase 11 audit](audits/phase-11-audit.md) covers previews, comparisons and estimated costs. |
| 12 | Recovery and evidence management | Complete | [#208](https://github.com/reseed-labs/reseed/pull/208) | [Phase 12 audit](audits/phase-12-audit.md) covers durable identities, inspection and recovery. |
| 13 | Project tooling | Complete | [#209](https://github.com/reseed-labs/reseed/pull/209) | [Phase 13 audit](audits/phase-13-audit.md) covers init, diff, status, export and doctor. |
| 14 | GitHub Actions integration | Complete with exceptions | [#210](https://github.com/reseed-labs/reseed/pull/210) | [Phase 14 audit](audits/phase-14-audit.md) covers reusable workflows. Live public testnet execution remains unverified. |
| 15 | Package distribution | Complete with exceptions | [#211](https://github.com/reseed-labs/reseed/pull/211) | [Phase 15 audit](audits/phase-15-audit.md) covers archives and consumer verification. Publication remains gated. |
| 16 | Compatibility and supply-chain security | Complete with exceptions | [#212](https://github.com/reseed-labs/reseed/pull/212) | [Phase 16 audit](audits/phase-16-audit.md) covers runtime checks, SBOM and unsigned build inputs. Signed provenance remains a publication gate. |
| 17 | Execution reporting | Complete | [#213](https://github.com/reseed-labs/reseed/pull/213) | [Phase 17 audit](audits/phase-17-audit.md) covers versioned execution reports. |
| 18 | Ecosystem adoption | Complete | [#214](https://github.com/reseed-labs/reseed/pull/214) | [Phase 18 audit](audits/phase-18-audit.md) covers tutorial and integration guides. |
| 19 | Governance and sustainability | Complete | [#215](https://github.com/reseed-labs/reseed/pull/215) | [Phase 19 audit](audits/phase-19-audit.md) covers solo led maintenance policies. |
| 20 | Reseed 1.0 | Release candidate | [#216](https://github.com/reseed-labs/reseed/pull/216) | [Phase 20 audit](audits/phase-20-audit.md) covers candidate verification. Stable release approval and publication remain pending. |
| 21 | Stellar wallet ecosystem kit | Planned exploration | — | Requires the Phase 20 gate and review of supported wallet APIs. |
| 22 | Soroban developer toolkit | Planned exploration | — | Custom smart contracts remain outside repository scope. |
| 23 | Smart accounts and passkeys | Planned exploration | — | Requires a security design and scope review. |
| 24 | Stellar asset and payment developer kit | Partial | — | Classic asset and payment primitives exist. Additional lifecycle and simulation workflows remain. |
| 25 | SDK and integration ecosystem | Partial | — | Typed package APIs and archive verification exist. Stable compatibility and optional integrations remain. |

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
