# Phase 6 Completion Audit — Classic Account Data Management

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-12
**Tracking issue:** [#122](https://github.com/reseed-labs/reseed/issues/122)
**Baseline:** `main@71b799e`
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Phase 6 proceeded under the documented Phase 5-gate exception recorded in #122 (maintainer-approved 2026-12-12): Phase 5 implementation was complete as open PRs but unmerged, and merges remain maintainer-only actions. Every scoped Phase 6 item (ADR-0008, stellar codec, stellar builder, core contract, planner/reconciler, RPC reader, CLI wiring) is implemented as a stacked, CI-green PR chain, and this audit (P6-08) records the evidence. No Phase 6 PR has merged yet (E1). No incomplete implementation and no critical defect was found; the audit's own gate run exposed one test-determinism flake in P6-07's adapter hash cross-check (wall-clock time bounds), fixed deterministically in this audit branch.

`docs/roadmap/PROGRESS.md` keeps Phase 6 **In progress** until merges land, per its merge-before-complete policy; the ledger row now links here.

## 2. Completion criteria (roadmap §9)

| Criterion | Status | Evidence |
|---|---|---|
| Data entries can be represented declaratively | Met in implementation (merge pending, E1) | Top-level `dataEntries[]` manifest contract: typed `ManifestDataEntry`, strict schema (name ≤64 UTF-8 bytes, value string ≤64 bytes or explicit `null`), resolver account refs + duplicate detection, published JSON Schema definition, spec §4.7 (P6-05, PR #130). |
| Existing entries are correctly inspected | Met in implementation (E1) | Stellar `LedgerKey.data` codec + `DecodedDataEntry` (canonical `valueBase64`, lossless-only `valueUtf8`) (P6-03, PR #126); `StellarRpcClient.getDataEntry` requesting the canonical data key (P6-06b, PR #134); reconciler reads through the optional reader contract (P6-06, PR #132). |
| Reconciliation is deterministic | Met in implementation (E1) | Planner `data:<index>` steps with account dependencies and stable stage ordering; byte-exact set/update/delete classification matrix (present/missing/drifted/unknown) pinned by tests (P6-06, PR #132). |
| Mutations have transaction-specific execution evidence | Met in implementation (E1) | Unsigned `manageData` builder (P6-04, PR #128) wired through mapping → adapter prepare (intent-first evidence, signing, payload fingerprint) → existing runner/evidence machinery (P6-07, PR #136); adapter hash cross-checked against independent stellar build+sign. |
| Ambiguous results remain unknown | Met in implementation (E1) | RPC failures, missing reader capability, and underivable accounts classify `unknown` (never present/missing) with `RPC_OBSERVATION_FAILED`; scheduler blocks unknown data steps before mutation (PR #132); submission remains at-most-once with no auto-retry (ADR-0007 unchanged). |

Roadmap §9 items map to: DataEntry XDR decoding (P6-03), `LedgerKey.data` support (P6-03), UTF-8 values + base64 representation (P6-03/P6-05/P6-07 encoding), creation/updates/deletion (P6-04 builder + P6-07 wiring), ledger-state reconciliation (P6-06), drift detection (P6-06 drifted classification), safe missing/incomplete observation handling (P6-06 unknown paths).

## 3. Per-item evidence (P6-01–P6-08)

All PRs were `CLEAN` with every branch check successful (Linux, Windows,
Quickstart E2E, CodeQL, Dependency Review; stacked PRs show the four
non-CodeQL checks) at audit time. Test counts are per-branch from their bases.

| Item | Issue | PR (head) | Base | Evidence summary |
|---|---|---|---|---|
| P6-01 Tracking + exception | #122 | — (issue) | — | Exception, baseline `71b799e`, child map, and ADR gate recorded. |
| P6-02 ADR-0008 | #123 | #124 (`468d7f0`) | `main` | DataEntry contract pinned from official ManageData docs (64-byte name/value, delete semantics, Medium threshold); claimable split to ADR-0009. |
| P6-03 Stellar codec | #125 | #126 (`cdd735e`) | `main` | `LedgerKey.data` builder + `DecodedDataEntry` decode (binary-safe); bound mutation caught. Branch: 42 files / 581 tests. |
| P6-04 manageData builder | #127 | #128 (`a5cd7d5`) | `main` | Unsigned set/delete builder + multi-op integration; mainnet-before-RPC pin; value-bound mutation caught. Branch: 42 / 581. |
| P6-05 Core contract | #129 | #130 (`70e743e`) | `main` | `dataEntries` types/schema/resolver + JSON Schema/spec/registry parity; name-bound mutation caught. Branch: 42 / 586. |
| P6-06 Planner/reconciler | #131 | #132 (`729f1cd`) | P6-05 branch | `data:<index>` steps, D5 classification matrix, scheduler kinds; comparison mutation caught. Stacked branch: 43 / 593. |
| P6-06b RPC reader | #133 | #134 (`22b7af1`) | P6-03 branch | `getDataEntry` canonical-key request, null/wrong-type handling; wrong-key mutation caught. Stacked branch: 43 / 587. |
| P6-07 CLI wiring | #135 | #136 (`c830e3c`) | P6-06 branch | Mapping (UTF-8→base64), adapter prepare, Medium authorization, dry-run previews; encoding mutation caught. Stacked tree: 47 / 621. |
| P6-08 Completion audit | #137 | this PR | P6-07 branch | This document + ledger row + adapter-test time-freeze fix (below). |

Audit-gate discovery: the first full-suite run on this audit branch failed one P6-07 test — the adapter hash cross-check compared two separately built transactions whose one-second time bounds straddled a clock boundary. Fixed deterministically in this branch by freezing `Date.now` inside that single test (3/3 repeat runs green); no production code was involved.

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Mainnet refused everywhere | Hold | Schema enum (Phase 4) unchanged; planner network guard; builder network validation before source resolution (RPC-spy pinned); client construction refusal pinned; codec has no network surface. |
| RPC only, base64 XDR, SDK boundary | Hold | All new XDR handling inside `packages/stellar`; core uses a structural observation DTO (no SDK types); CLI consumes public stellar APIs only; governance suite green. |
| Official bounds honored | Hold | Name and value each ≤64 bytes (UTF-8 bytes for names/values at manifest layer; decoded bytes at builder layer), per official ManageData docs cited in ADR-0008. |
| No auto-resubmission; unknown never success | Hold | Executor machinery untouched except kind/action registration; reconciler unknown paths and scheduler abort pinned by tests (P6-06). |
| Explicit authorization for mutations | Hold | Data mutations flow through the same scheduler/evidence gates as other classic ops; `manageData` classified Medium in ledger authorization (P6-07 test-pinned). No `--allow-payments` interaction (not a payment). |
| Secrets hygiene | Hold | Sanitized static errors (non-echo asserted for oversized values and secret-shaped account ids); fixtures/test-only keys; governance passphrase scan green over new JSON/MD files. |
| No publish/tag/release; three-package architecture | Hold | No manifests touched in Phase 6 PRs except none (versions/`private` unchanged); new code lives in existing packages only. |

## 5. Drift findings

**Resolved during Phase 6:** `data`/`claimableBalance` entries previously decoded as unsupported (data now supported, claimable intentionally still unsupported pending ADR-0009); no manifest representation existed (now `dataEntries[]` end-to-end); reconciler had no data-observation capability (now optional reader + client); CLI mapping fail-closed stub replaced with real wiring (P6-07).

**Deferred observations (documented, non-critical):**

- ClaimableBalance codecs/builders remain `UnsupportedLedgerEntryError`/absent until ADR-0009 (Phase 7) resolves Horizon-free `ClaimableBalanceID` reconciliation — unchanged by design.
- Stellar README does not yet mention the new codec/builder/reader; CLI usage guide does not yet document `dataEntries` execution behavior — docs follow-ups (spec §4.7 + ADR-0008 already document the contract).
- No live Quickstart E2E scenario exercises data entries (existing E2E suite unchanged); coverage is fake-RPC unit/integration tests plus generic executor E2E machinery. A dedicated E2E scenario is a possible follow-up.
- Carryovers from earlier audits unchanged: reserved reconciler `NETWORK_MISMATCH` label, `paths.ts` wiring + registry entries for its codes, legacy `Live seed execution…` diagnostic noun, manual registry maintenance, schema-expressiveness limits.

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** Fourteen PRs are open at audit time (seven Phase 5: #109, #111, #113, #115, #117, #119, #121; seven Phase 6 in the chain above); `main` remains at `71b799e`. Phase 6 is complete as reviewed work product, not yet landed code.
- **E2 — Stacking/retarget order.** Land in dependency order: ADR #124 → codec #126 / builder #128 → contract #130 → planner #132 → RPC #134 → CLI #136 → this audit. #132/#134/#136/audit are stacked on predecessor branches; retarget each to `main` after its base merges (cherry-picked prerequisite commits in #136 become no-ops once their originals land, since content is identical).
- **E3 — Exception dependency.** Phase 6 proceeded under the documented exception in #122; outstanding Phase 3/5 maintainer decisions (copyright-holder confirmation already resolved by the #69 merge, label taxonomy, Phase 5 merges) still gate plain completion of both phases.
- **E4 — Local E2E limitation.** `npm run test:e2e` was re-attempted locally for this audit and again blocked before any test ran by the persistent Docker daemon storage fault (5 skipped). E2E evidence of record is the GitHub Disposable Quickstart E2E workflow, green on the baseline and every Phase 5/6 branch PR including this one.
- **E5 — Deferred follow-ups.** §5 items, plus: wiring `validate:examples` into `check`/CI composition remains a maintainer build-order decision (Phase 5 E5 carryover); #31's claimable-balance half becomes ADR-0009 work in Phase 7.

Residual risk is ordinary review risk over the stacked chain, mitigated by per-PR mutation evidence and disjoint layer ownership (stellar codec/builder/RPC, core contract/planner/reconciler, CLI wiring).

## 7. Verification performed for this audit

- Local (this stacked branch, through P6-07): `npm run build` passed; `npm run check` passed (47 files / 621 tests) after fixing the time-boundary flake described in §3 (adapter test now freezes `Date.now`; 3/3 repeat runs green, typecheck/lint clean).
- Local Quickstart E2E: re-attempted; blocked by the Docker daemon fault in E4 (0 tests executed locally).
- GitHub: queried all open PRs at audit time — #109, #111, #113, #115, #117, #119, #121, #124, #126, #128, #130, #132, #134, #136 all `CLEAN`/`MERGEABLE` with zero failed checks (Linux, Windows, Quickstart E2E, CodeQL where reported, Dependency Review).
- Drift script on this tree: clean (see PR body link count).

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: every roadmap §9 criterion is met in implementation — data entries are represented declaratively end-to-end, existing entries are inspected via the codec/RPC reader, reconciliation is deterministic and byte-exact, mutations flow through transaction-specific evidence machinery, and ambiguous results remain `unknown` — with ADR-0008 pinning the contract before code and mutation evidence at every layer. Exceptions are merge/stacking-gated landing (E1–E3), one evidence limitation (E4), and documented deferrals (E5); no incomplete implementation was found.

To reach plain `COMPLETE` on `main`: merge the Phase 6 chain in dependency order (retargeting stacked PRs as each base lands), update `PROGRESS.md` with merge SHAs, and close #122. Phase 7 remains gated until then or an explicit maintainer exception.
