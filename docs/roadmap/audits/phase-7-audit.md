# Phase 7 Completion Audit — Claimable Balance Management

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-12
**Tracking issue:** [#139](https://github.com/reseed-labs/reseed/issues/139)
**Baseline:** `main@71b799e`
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Phase 7 proceeded under the documented Phase 6-gate exception recorded in #139 (maintainer-approved 2026-12-12): Phase 6 implementation was complete as a stacked open-PR chain but unmerged, and merges remain maintainer-only actions. Every scoped Phase 7 item (ADR-0009, stellar codec, stellar builders, core contract, planner/reconciler, CLI wiring) is implemented as a stacked, CI-green PR chain addressing roadmap §10 in full — Horizon-free BalanceID identity anchored in transaction evidence (predicted ID cross-checked against the result-derived ID), immutable-entry drift handling, payment-style authorization for value-moving creates, and fail-closed ambiguity handling throughout. No Phase 7 PR has merged yet (E1). No incomplete implementation and no critical defect was found; one Windows-only test-determinism flake (wall-clock time bounds in a builder-hash cross-check, P7-07) was found during P7-07 CI and fixed deterministically in that PR, and its DataEntry sibling fix was cherry-picked into this audit branch (§3, E6).

`docs/roadmap/PROGRESS.md` keeps Phase 7 **In progress** until merges land, per its merge-before-complete policy; the ledger row now links here.

## 2. Completion criteria (roadmap §10)

| Criterion | Status | Evidence |
|---|---|---|
| Claimable balance state can be inspected | Met in implementation (merge pending, E1) | `LedgerKey.claimableBalance` codec + `DecodedClaimableBalanceEntry` with recursive predicate AST (P7-03, PR #143); Horizon-free exact-BalanceID RPC reader `getClaimableBalanceEntry` (P7-07, PR #151); reconciler classification by exact BalanceID inspection (P7-06, PR #149). No listing/search anywhere. |
| Supported operations have explicit authorization | Met in implementation (E1) | Create = Medium threshold + payment-style `--allow-payments` gating in both the core scheduler (`EXECUTOR_PAYMENT_OPT_IN_REQUIRED`) and the CLI mapper (`PAYMENT_OPT_IN_REQUIRED`); claim = Low threshold, ungated as a receipt (ADR-0009 D6; P7-06 PR #149, P7-07 PR #151, threshold classification test-pinned). |
| Duplicate or uncertain submissions are not silently retried | Met in implementation (E1) | Claimable mutations flow through the existing intent-first, at-most-once evidence machinery (no auto-retry added); attempt fingerprints cover claimable payloads; unknown resources abort the scheduler before mutation; a predicted/result BalanceID mismatch at observe time fails terminally instead of adopting a different entry (P7-07). |
| Recovery behavior is documented and tested | Met with exceptions (E1, E5) | ADR-0009 D5/D6 define recovery (read-only resolution by BalanceID/transaction hash, absent claim entry = already-claimed terminal state, ambiguous outcomes stay unresolved until transaction-specific evidence terminates); unknown/blocked/absent paths are test-pinned (P7-06/P7-07). Durable BalanceID evidence fields and cross-restart anchoring are deferred (E5). |

Roadmap §10 items map to: `ClaimableBalanceEntry` XDR decoding (P7-03), claimant/predicate representation (P7-03 DTOs, P7-05 manifest DSL), `LedgerKey` support (P7-03), BalanceID handling (P7-03 validation, P7-04 prediction, P7-07 result extraction + cross-check), creation (P7-04 builder, P7-07 wiring), claiming (P7-04 builder, P7-07 wiring), ledger verification (P7-06 reconciler, P7-07 RPC reader), transaction-specific evidence (P7-07 adapter intent/fingerprint + observe anchor; durable fields deferred, E5), recovery/ambiguity handling (P7-06 unknown/blocked semantics, P7-07 fail-closed mapping and best-effort predictions).

## 3. Per-item evidence (P7-01–P7-08)

All PRs were `CLEAN` with every branch check successful (Linux, Windows, Quickstart E2E, Dependency Review) at audit time. Test counts are per-branch from their bases.

| Item | Issue | PR (head) | Base | Evidence summary |
|---|---|---|---|---|
| P7-01 Tracking + exception | #139 | — (issue) | — | Phase 6-gate exception, baseline `71b799e`, child map, ADR gate, and §10 criteria recorded. |
| P7-02 ADR-0009 | #140 | #141 (`cfd25e1`) | `main` | Claimable contract pinned from official docs (create Medium / claim Low, 1–10 claimants, recursive predicates, v0 BalanceID prediction via SDK, exact-key inspection); D1–D6 decisions. |
| P7-03 Stellar codec | #142 | #143 (`abd5cd9`) | P6-03 branch (#126) | `LedgerKey.claimableBalance` builder + entry/predicate decoders with depth guard; predicate-depth mutation caught. Branch: 43 files / 588 tests. |
| P7-04 Stellar builders | #144 | #145 (`bab5ad7`) | P7-03 branch | Unsigned create (predicted BalanceID) + claim builders, multi-op predicted IDs; depth-cap mutation caught (claimant-count mutation masked by the SDK's own XDR limit — disclosed in PR). Branch: 44 / 594. |
| P7-05 Core contract | #146 | #147 (`27ccf8b`) | P7-04 branch (+ cherry-picked #129) | `claimableBalances[]`/`claimableClaims` types/schema/resolver + JSON Schema/spec/registry parity; claimant-bound mutation caught. Branch: 46 / 625. |
| P7-06 Planner/reconciler | #148 | #149 (`e854863`) | P7-05 branch (+ cherry-picked #131) | `claimable:<i>`/`claim:<i>` steps with dependencies, D5 classification matrix (drifted creates get no action), scheduler payment-style create gate; drifted-actionable mutation caught. Branch: 48 / 643. |
| P7-07 CLI wiring | #150 | #151 (`8c82ee4`) | P7-06 branch (+ cherry-picked #127/#133/#135) | Exact-key RPC reader, mapping (opt-in gate, predicted-ID supply), adapter prepare + observe double-anchor, Medium/Low thresholds, dry-run previews; cross-check-disable mutation caught. Stacked tree: 53 / 685. |
| P7-08 Completion audit | #152 | this PR | P7-07 branch (+ cherry-picked `44ebdec`) | This document + ledger row + DataEntry adapter-test time-freeze cherry-pick (§7, E6). |

Stacking note: P7-05–P7-07 branches cherry-pick their Phase 6 prerequisite commits (#129, #131, #127/#133/#135) so each tree carries all layers beneath it, mirroring the P6-07 approach; those cherry-picks become no-op duplicates once the Phase 6 originals merge and should be dropped on retarget (E2). The #127 cherry-pick in #151 additionally carries a conflict resolution unioning the `manageData` and claimable builder changes in `packages/stellar/src/transactions.ts`; when #128 and #145 land on `main` in either order, the second landing will need the same union resolution.

Audit-gate discovery (during P7-07): the first Windows CI run failed one adapter-prepare test — two separately built transactions straddled a one-second time-boundary, changing signed hashes. Fixed deterministically in P7-07 by freezing the system clock inside that test (amended commit; all checks green after). The identical DataEntry pattern fix from the Phase 6 audit branch (`44ebdec`) is cherry-picked here; both execution suites passed 3/3 repeat runs on this branch.

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Mainnet refused everywhere | Hold | Schema enum unchanged; planner network guard; builders validate network before any source RPC access (counting-provider pin, P7-04); RPC client construction refusal pinned (P7-07 reader suite); codec validation is network-free with sanitized non-echoing errors. |
| RPC only, base64 XDR, SDK boundary | Hold | All claimable XDR handling inside `packages/stellar`; core consumes a structural observation DTO (no SDK types); CLI consumes public stellar APIs only (result-XDR fixtures instead of SDK imports in CLI tests); governance suite green. No Horizon dependency introduced — inspection is by exact `LedgerKey.claimableBalance` only. |
| Official semantics honored | Hold | Create Medium / claim Low thresholds (authorization evaluator, test-pinned); claimants 1–10; recursive predicates with uint64 decimal-string fields; v0-only 72-hex BalanceIDs; predicted IDs via the pinned SDK's `getClaimableBalanceId`. |
| No auto-resubmission; unknown never success | Hold | Executor/evidence machinery reused unchanged except kind/action/evidence registration; reconciler `unknown` paths and scheduler abort pinned (P7-06); observe mismatch fails terminally (P7-07). |
| Explicit authorization for mutations | Hold | Creates double-gated (scheduler + mapper `--allow-payments`); claims classified Low and executed only from the reconciler's actionable drifted state; blocked claims (claimant/predicate mismatch) receive no action. |
| Secrets hygiene | Hold | BalanceIDs and predicates are public manifest/ledger data, but errors stay static and non-echoing (asserted for malformed BalanceIDs and predicate inputs); ephemeral test keys; governance passphrase scan green. |
| No publish/tag/release; three-package architecture | Hold | No package manifests changed in Phase 7 PRs; new code lives in existing packages only (`packages/stellar`, `packages/core`, `apps/cli`). |

## 5. Drift findings

**Resolved during Phase 7:** `claimableBalance` keys/entries previously threw `UnsupportedLedgerEntryError` (now decoded end-to-end, P7-03); no claimable builders existed (now unsigned create/claim + multi-op, P7-04); no manifest representation existed (now `claimableBalances[]`/`claimableClaims[]` with JSON Schema/spec/registry parity, P7-05); planner/reconciler ignored claimable declarations (now indexed steps with D5 semantics, P7-06); CLI mapping had no claimable surface (now wired with fail-closed remnants removed, P7-07).

**Deferred observations (documented, non-critical):**

- Durable evidence does not yet record BalanceIDs: `TransactionAttemptEvidence` has no claimable details field (versioned core format). Predicted/result anchoring is in-process at prepare/observe (P7-07); cross-restart recovery falls back to read-only reconciliation by BalanceID/transaction hash (ADR-0009 D6).
- Predictions supplied to reconciliation are derived at the source's current sequence (best-effort desired-state inspection). Entries created in earlier runs under different sequences will not be found by a fresh prediction, and no evidence-history discharge (analogous to payment discharge) exists for claimable creates; execution-time prepare/observe anchoring is authoritative for the current run.
- Cross-form duplicate claims (same entry referenced once by alias and once by its predicted hex ID) are undetectable at resolver stage because predicted IDs are transaction-derived; detection is within each reference form plus canonical claimant identity (P7-05).
- Predicate *time* evaluation is not attempted by the reconciler (claim actionability = claimant presence + desired-predicate equality for alias claims); on-ledger predicate evaluation happens at claim execution.
- Stellar README does not yet mention the claimable codec/builder/reader, and the CLI usage guide does not yet document `claimableBalances` execution behavior — docs follow-ups (manifest spec §4.8/§4.9 + ADR-0009 already document the contract).
- No live Quickstart E2E scenario exercises claimable balances (existing E2E suite unchanged); coverage is fake-RPC/reader unit and integration tests plus generic executor E2E machinery. A dedicated E2E scenario is a possible follow-up.
- Carryovers from earlier audits unchanged: reserved reconciler `NETWORK_MISMATCH` label, manual registry maintenance, schema-expressiveness limits (depth cap and uint64 maximum are runtime-enforced, noted in the JSON Schema).

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** Twenty-one PRs are open at audit time (seven Phase 5: #109, #111, #113, #115, #117, #119, #121; eight Phase 6: #124, #126, #128, #130, #132, #134, #136, #138; six Phase 7: #141, #143, #145, #147, #149, #151 — plus this audit PR); `main` remains at `71b799e`. Phase 7 is complete as reviewed work product, not yet landed code.
- **E2 — Stacking/retarget order.** Land in dependency order: ADR #141 → codec #143 → builders #145 → contract #147 → planner #149 → wiring #151 → this audit, interleaved with the Phase 6 chain they stack on (#143 on #126; #147/#149/#151 also carry cherry-picked Phase 6 commits #129, #131, #127/#133/#135). Retarget each PR to `main` after its base merges and drop cherry-picked duplicates; expect the `transactions.ts` union resolution (§3) when the second of #128/#145 lands.
- **E3 — Exception dependency.** Phase 7 proceeded under the documented Phase 6-gate exception in #139; outstanding Phase 5/6 merges still gate plain completion of those phases and of Phase 7 on `main`.
- **E4 — Local E2E limitation.** `npm run test:e2e` was re-attempted locally for this audit and again blocked before any test ran by the persistent Docker Desktop containerd blob/metadata I/O fault (5 skipped). E2E evidence of record is the GitHub Disposable Quickstart E2E workflow, green on the baseline and every Phase 7 branch PR including this one.
- **E5 — Deferred follow-ups.** §5 items, plus: wiring `validate:examples` into `check`/CI composition remains a maintainer build-order decision (Phase 5 E5 carryover); Phase 8 remains gated until Phase 7 merges or another documented exception is approved.
- **E6 — Test-determinism fixes.** The P7-07 Windows time-boundary flake (§3) and its cherry-picked DataEntry sibling (`44ebdec`) are test-only clock freezes; no production code was involved. Both execution suites are freeze-stable (3/3 repeat runs on this branch).

Residual risk is ordinary review risk over the stacked chain, mitigated by per-PR mutation evidence and disjoint layer ownership (stellar codec/builder/RPC, core contract/planner/reconciler/scheduler, CLI wiring), plus the double-anchored BalanceID design that never adopts an entry identity without transaction evidence.

## 7. Verification performed for this audit

- Local (this stacked branch, through P7-07 plus the `44ebdec` cherry-pick): `npm run check` passed (53 files / 685 tests); `npm run build` passed; both CLI execution suites passed 3/3 repeat runs after the clock freezes.
- Local Quickstart E2E: re-attempted; blocked by the Docker daemon fault in E4 (0 tests executed locally, 5 skipped).
- GitHub: queried all 21 open PRs at audit time — #109, #111, #113, #115, #117, #119, #121, #124, #126, #128, #130, #132, #134, #136, #138, #141, #143, #145, #147, #149, #151 all `CLEAN`/`MERGEABLE` with zero failed checks (Linux, Windows, Quickstart E2E, CodeQL where reported, Dependency Review).
- Drift script on this tree: clean (see PR body link count).

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: every roadmap §10 criterion is met in implementation — claimable-balance state is inspectable Horizon-free by exact BalanceID, supported operations carry explicit Medium/Low authorization with payment-style opt-in for value-moving creates, duplicate or uncertain submissions are never silently retried (intent-first evidence, unknown aborts, mismatch fails terminally), and recovery behavior is documented in ADR-0009 and test-pinned — with mutation evidence at every layer and ADR-0009 pinning the contract before code. Exceptions are merge/stacking-gated landing (E1–E3), one evidence limitation (E4), test-determinism fixes (E6), and documented deferrals (E5); no incomplete implementation was found.

To reach plain `COMPLETE` on `main`: merge the Phase 7 chain in dependency order (retargeting stacked PRs and resolving the `transactions.ts` union as each base lands), update `PROGRESS.md` with merge SHAs, and close #139. Phase 8 remains gated until then or an explicit maintainer exception.
