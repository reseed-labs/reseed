# Updated roadmap assessment — 2026-12-18

## Baseline

Remote main was `c26f55ca775a713eba79d28b3ddc2ca2f7eb16b5` at review. Main CI, CodeQL and Quickstart runs passed. The working branch includes the open stacked PRs after main. A feature on that stack is not yet released or merged.

The updated roadmap retains Phases 8–20 and adds an extended exploration track, 21–25. Historical instructions about starting Phase 8 refer to the older baseline. The repository's AGENTS.md constraints remain in force, including supported networks, RPC-only operation, SDK isolation and the exclusion of custom smart contracts.

## Phase assessment

| Phase | State on reviewed stack | Evidence and remaining work |
|---|---|---|
| 1 | Implemented | Package boundaries and architecture in [architecture](../../architecture.md). |
| 2 | Implemented | Intent-first execution and reset handling in core and CLI, [ADR-0007](../../adr/0007-ledger-as-source-of-truth.md). |
| 3 | Implemented with recorded exceptions | [Audit](phase-3-audit.md). |
| 4 | Implemented with recorded exceptions | [Audit](phase-4-audit.md). |
| 5 | Implemented with recorded exceptions | [Audit](phase-5-audit.md). |
| 6 | Implemented | Account data schema, reconciliation and execution, [audit](phase-6-audit.md). |
| 7 | Implemented | Claimable balances and claims, [audit](phase-7-audit.md). Durable BalanceID recovery still requires investigation under Phase 12. |
| 8 | Implemented on open stack | Signers, thresholds, authorization and Quickstart coverage, [audit](phase-8-audit.md), PRs #190–194. |
| 9 | Implemented with exceptions on open stack | Bump, trustline flags, path payments and offers, [audit](phase-9-audit.md), PRs #195–203. Sponsorship, clawback and pools are deferred with documented safety reasons. AllowTrust is superseded by trustline flags. |
| 10 | Implemented on open stack | [Audit](phase-10-audit.md), PR #204. Profiles, overlays, imports and variables exist. Safe profile inheritance was added in #207. |
| 11 | Implemented on open stack | [Audit](phase-11-audit.md), PR #205. Preview, comparison, validation, duplicate warnings, funding and partial fee estimates. Network costs remain estimates. |
| 12 | Implemented on feature branch | [Phase 12 audit](phase-12-audit.md) covers recovery inspection, migration, evidence export, durable identities and safe resume. Pending merge and CI. |
| 13 | Implemented on feature branch | [Phase 13 audit](phase-13-audit.md) covers project initialization, diff, status, doctor and export alongside existing commands. Pending merge and CI. |
| 14 | Implemented on feature branch | [Phase 14 audit](phase-14-audit.md) covers the composite action, reusable workflows and protected testnet fixture path. Hosted execution remains to be verified. |
| 15 | Implemented on feature branch | [Phase 15 audit](phase-15-audit.md) covers release archive preparation, versioning and consumer verification. Publication remains gated. |
| 16 | Implemented on feature branch | [Phase 16 audit](phase-16-audit.md) covers compatibility, lockfile auditing, SBOM and unsigned build-input records. Signed provenance remains a publication gate. |
| 17 | Implemented on feature branch | [Phase 17 audit](phase-17-audit.md) covers versioned execution reports, timing and recovery observations. Pending merge and CI. |
| 18 | Partial | README, CLI guides, examples and contribution guidance exist. Adoption tutorials, integration guides and feedback workflows need completion. |
| 19 | Partial | CONTRIBUTING and SECURITY exist. Release, triage, support and deprecation policies require consolidation. |
| 20 | Planned | Release gates depend on merged phases, public API decisions, security review and release verification. |
| 21 | Planned exploration | Wallet adapters and compatibility research have no implemented package. Maintain noncustodial signing boundaries. |
| 22 | Planned exploration | No Soroban developer toolkit exists. Custom smart contracts are outside current repository scope. Evaluate official tooling within that boundary. |
| 23 | Planned exploration | Smart-account and passkey research requires a separate security design and scope review. |
| 24 | Partial | Classic assets, trustlines, SAC inspection and payment building exist. Simulation, lifecycle tooling and clearly labeled mock workflows remain. |
| 25 | Partial | Core and Stellar packages expose typed APIs internally. Stable SDK distribution, integration templates and compatibility commitments remain. |

## Verification and sequencing

The reviewed Phase 11 branch passed 927 unit tests, typecheck, lint, build, example validation, documentation link checks and 17 disposable Quickstart tests. PR checks should be rechecked after each update. PR #202 has an older failed Quickstart check; later #203 contains the corrected completion work and passed its checks. At the time of this assessment, the stack remained unmerged.

Complete Phase 10 inheritance and reverify the stack, then complete Phase 12 recovery. Continue 13–20 in order. Treat 21–25 as the extended track, with individual technical designs and official documentation review before implementing features. The Full Orbit track requires a reproducible demonstration with truthful transaction evidence and clearly labeled simulations. No testnet transaction or hackathon submission is claimed by this assessment.

The roadmap uses exploratory wording for advanced operations. Any expansion of the documented Phase 9 exceptions needs a dedicated protocol and recovery design. Release and package publication require explicit release gates and maintainer authorization.

## Follow-up

The Phase 10 inheritance gap was implemented after this assessment. See the [Phase 10 audit](phase-10-audit.md). The [Phase 12 audit](phase-12-audit.md) records subsequent recovery implementation. Phase 13 is documented in its [audit](phase-13-audit.md). Phase 14 is documented in its [audit](phase-14-audit.md). Phase 15 is documented in its [audit](phase-15-audit.md). Phase 16 is documented in its [audit](phase-16-audit.md). Phase 17 is documented in its [audit](phase-17-audit.md). Phase 18 is documented in its [audit](phase-18-audit.md). Phase 19 is documented in its [audit](phase-19-audit.md). Phase 20 release preparation is documented in its [audit](phase-20-audit.md).

## Integrated status on 2026-12-19

The feature stack merged into main at `b8c22e34ceca7162152fd736a497173fdc999ca0` through [#195](https://github.com/reseed-labs/reseed/pull/195). The integrated tree passed the PR’s Linux, Windows, Quickstart, CodeQL, dependency and runtime checks. See the [phase ledger](../PROGRESS.md) for the remaining exceptions.

Phase 20 provides a versioned release candidate. Stable release approval and publication remain outstanding. Phases 21–25 remain extended work subject to the Phase 20 gate and repository scope. The assessment table above preserves the original review state.
