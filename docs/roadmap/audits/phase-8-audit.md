# Phase 8 Completion Audit — Signer and Threshold Convergence

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-15
**Tracking:** ADR-0010 (PR #157); PR2 issue #158, PR3 issue #160, PR4 issue #162, PR5 issue #164
**Baseline:** `main@e5ce91d` (Phases 1–7 merged); implemented on `main` through PRs #159/#161/#163, this audit in PR5
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Phase 8 proceeded under ADR-0010 (accepted via PR #157 on 2026-12-15), which pinned signer/threshold convergence semantics from official Stellar documentation before any code changed. All five ADR-0010 §3 items are implemented: core reconciliation of `inflationDest` plus signer-cap and lockout guards (PR2, #159), the pure differential `setOptions` planner plus downstream planner guard (PR3, #161, including a review fix aligning planner reachability with PR #159's two-tier model), atomic multi-operation CLI execution with sequential authorization simulation and minimal derived signer selection (PR4, #163, including review fixes for pending-precursor previews and existing-signer selection), and disposable-Quickstart E2E signer scenarios plus this audit (PR5). PR5 also carries one production fix discovered by those E2E scenarios: signer selection now searches for the smallest subset satisfying Stellar's per-stage exact-consumption rule (with true byte-wise signer-hint ordering), after live Quickstart rejected the greedy selection with `txBadAuthExtra` (see §3 PR5 row).

Two review rounds materially improved correctness before merge: (1) protocol reachability must count **every** signer type (sha256Hash/preAuthTx/signedPayload contribute weight when proven — escrow-style configurations are protocol-valid), with Reseed's ed25519-only signing limitation surfaced separately (`NON_ED25519_AUTHORIZATION_REQUIRED`) and enforced fail-closed at execution; (2) signer selection must consider existing derived signers already on ledger, not only redeclarations in desired options. No Phase 8 PR had merged at audit writing beyond #157/#159/#161/#163 landing in sequence (E1).

`docs/roadmap/PROGRESS.md` keeps Phase 8 **In progress** until this audit PR merges, per its merge-before-complete policy; the ledger row now links here.

## 2. Completion criteria (ADR-0010 D1–D6)

| Decision | Status | Evidence |
|---|---|---|
| D1 `inflationDest` reconciled against decoded entry | Met in implementation (merge pending for PR5 only, E1) | Strict comparison when target resolves (converged/drifted); `unknown` + retained `UNOBSERVABLE_INFLATION_DEST` only when unresolvable (PR2 #159; E2E convergence scenario PR5). |
| D2 Additive signers, explicit `weight: 0` removals, 20-signer cap | Met in implementation (E1) | Schema cap on unique positive-weight declarations (`INVALID_SIGNER`); reconciler resulting-set count guard; unlisted signers preserved + `UNLISTED_SIGNER_PRESENT` info (PR2). E2E removal scenario (PR5). |
| D3 Minimal differential planning, lockout-safe ordering | Met in implementation (E1) | Pure staged helper (additions → bundled medium fields → thresholds/reductions → master decrease last; zero ops when converged) consumed by CLI (PR3 #161, PR4 #163). |
| D4 Lockout/reachability guards | Met in implementation (E1) | Ledger-aware satisfiability + count guard in reconciler (`SIGNER_LOCKOUT_RISK`, no action); manifest-only provable-only downstream guard in planner (PR2/PR3, protocol tier counting all signer types after review fix). |
| D5 Atomic multi-op execution + sequential authorization | Met in implementation (E1) | One `buildClassicOperationsTransaction` envelope per convergence step; sequential simulation in `ledger-authorization`; minimal derived signer selection incl. existing derived signers, refined in PR5 to exact per-stage sorted-consumption subsets with byte-wise signer-hint ordering after live `txBadAuthExtra` failures; dry-run single-tx preview (PR4 #163 + review fixes, PR5 fix). |
| D6 Evidence, ambiguity, exclusions | Met in implementation (E1) | Single attempt per atomic convergence on existing intent-first machinery; ambiguous outcomes stay unresolved; recovery is read-only re-reconciliation (differential recomputes remaining deltas); external co-signing remains out of scope per ADR-0006 D2. |

## 3. Per-item evidence (ADR-0010 §3)

All PRs were `CLEAN` with every branch check successful (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review) at merge time. Test counts are per-branch from their bases.

| Item | Issue | PR (head) | Base | Evidence summary |
|---|---|---|---|---|
| PR1 ADR-0010 | — (branch `phase-8/adr-0010-signer-convergence`) | #157 (`f073c79`) | `main@e5ce91d` | D1–D6 design pinned from official multisig/SetOptions docs; five-PR breakdown. |
| PR2 Core reconciliation + guards | #158 | #159 (`fec0aaa` + review fix `77e12e4`) | `main` | inflationDest matrix, signer cap, lockout guard, unlisted notice; lockout-disable mutation caught (2 failures). Branch: 55 files / 700 tests. |
| PR3 Differential planning + downstream guard | #160 | #161 (`88ce715` + review fix `7617e45`) | `main` | Staged differential helper (15 tests) + planner guard; guard-disable mutation (3 failures) and ed25519-only-counting mutation (4 failures) caught. Branch: 56 / 726. |
| PR4 CLI multi-op execution | #162 | #163 (`34a9257` + fixes `3e9bb44`, `3bcc315`, `04a1702`) | `main` | Atomic convergence execution, sequential authorization, minimal signer selection, dry-run preview; simulation-freeze mutation (1 failure) and candidate-drop mutation (2 failures) caught. Branch: 57 / 738. |
| PR5 E2E + completion audit | #164 | this PR | `main` | Quickstart signer scenarios (convergence, master removal, co-signer-only execution, removal, idempotent re-apply) + this audit + ledger row + production signer-selection fix in `executor-transaction-adapter.ts` discovered by the E2E scenarios (`txBadAuthExtra` → exact-consumption subset search with byte-wise hint ordering; mutations: consumption-bypass 2 failures, candidate-drop 2, initial-positive removal 1, string-ordering revert 1 — all caught). |

Review-fix discoveries during Phase 8 (all fixed before merge): planner protocol-reachability must count all signer types (#161 review); existing derived signers must be selection candidates even when undeclared (#163 review); signer-removal authorization needs an exact-bytes minimality pin (#163 final review, test-only); pending-precursor dry-run deferral (#163 CI); Windows wall-clock flakes in builder-hash cross-checks (frozen clocks, PR4 and cherry-picked `44ebdec` lineage).

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Mainnet refused everywhere | Hold | No network surfaces changed; schema/planner/builder/client refusals untouched; governance suite green. |
| RPC only, SDK boundary | Hold | No new SDK imports outside `packages/stellar`; core helper is SDK-free (decoded DTO in, plain DTOs out); CLI consumes public stellar APIs. |
| Official semantics honored | Hold | Threshold categories (high for signer/threshold/master changes, medium otherwise), 20-signer cap, weight ranges, and per-type authorization contribution verified against official multisig/SetOptions docs and pinned by tests (PR2–PR4). |
| No lockout by construction | Hold | Staged ordering + sequential simulation + two-tier reachability guards (reconciler ledger-aware, planner provable-only) — a proposed sequence that would strand the account fails closed before submission. |
| No auto-resubmission; unknown never success | Hold | Executor/evidence machinery reused unchanged; atomic envelope means convergence either lands whole or not at all; ambiguous outcomes stay unresolved. |
| Secrets hygiene | Hold | No signing material in evidence/logs; derived signers resolved only through existing seed boundary; sanitized errors retained. |
| Backward compatibility | Hold | Default single-signer and no-signer options flows produce equivalent transactions (existing suites updated only where per-signer emission was intentionally replaced by atomic convergence); evidence format unchanged. |

## 5. Drift findings

**Resolved during Phase 8:** `inflationDest` permanently `unknown` despite decoded field (now compared); multi-signer options unexecutable (`MULTI_REQUEST_STEP`); unsafe first-request ordering (thresholds/master before signers); blind re-application of all declared fields (now differential); no signer cap or lockout detection at any layer.

**Deferred observations (documented, non-critical):**

- Planner downstream guard is manifest-only upper-bound (no observed weights at plan time); the reconciler guard (PR2) is the ledger-aware check and PR4's simulation is the execution backstop.
- Dry-run differential preview requires an observed-entry-capable provider; accounts not yet on ledger defer instead of previewing.
- External (non-derived) co-signer authorization remains unsupported end-to-end (ADR-0006 D2): configurations reachable only via external ed25519 signers fail closed at signer resolution, by design.
- Stellar README / CLI usage guide signer-convergence notes are docs follow-ups (manifest spec §4.2 + ADR-0010 already document the contract).
- Carryovers unchanged: durable BalanceID evidence fields (Phase 7 E5), manual registry maintenance, schema-expressiveness limits.

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** PRs #154/#155 (Dependabot dev bumps) remain open and independent. Phase 8 implementation is complete as reviewed work product once this audit PR merges; `PROGRESS.md` flips Phase 8 to Complete only after that merge (per ledger policy, a bookkeeping update like #156's).
- **E2 — Stacking order.** PR2→PR3→PR4→PR5 landed sequentially on `main` (each based on the merged predecessor); no stacking remains after this PR merges.
- **E3 — Local E2E limitation.** `test/e2e/quickstart-signer-convergence.e2e.ts` was attempted locally for this audit and blocked before any test ran by the persistent Docker Desktop containerd blob/metadata I/O fault (4 skipped), same as prior phases. E2E evidence of record is the GitHub Disposable Quickstart E2E workflow on this PR (signer scenarios included).
- **E4 — Deferred follow-ups.** §5 items, plus: Phase 9 (classic operation coverage) remains gated until Phase 8 completes on `main` or an explicit exception is approved; `validate:examples` CI composition decision remains a maintainer build-order call (Phase 5 E5 carryover).

Residual risk is ordinary review risk over the Phase 8 chain, mitigated by per-PR mutation evidence, two independent review rounds on the reachability semantics, and disjoint layer ownership (core planning/reconciliation, CLI execution).

## 7. Verification performed for this audit

- Local (this branch): `npm run check` passed (57 files / 740 tests); `npm run build` passed; docs-drift clean (54 files, 480 links); typecheck/lint clean.
- Local Quickstart E2E (new signer file): re-attempted; blocked by the Docker daemon fault in E3 (0 tests executed locally, 4 skipped).
- GitHub: PRs #157/#159/#161/#163 merged with all checks green (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review); this PR's checks recorded in its body at merge time.
- Per-PR mutation evidence: PR2 lockout-disable (2 failures), PR3 guard-disable (3) + ed25519-only-counting revert (4), PR4 simulation-freeze (1) + candidate-drop (2) + all-candidates-signed XDR mismatch (1) — all restored green.

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: every ADR-0010 decision is implemented and test-pinned — `inflationDest` converges against the decoded ledger field, signer sets are capped and lockout-guarded at schema, planner, reconciler, and execution-simulation layers, options converge via a minimal staged differential executed as one atomic transaction with minimal derived signer selection, and ambiguous outcomes remain fail-closed — exercised end-to-end on disposable Quickstart (GitHub E2E). Exceptions are merge-gated landing (E1/E2), one evidence limitation (E3), and documented deferrals (E4); no incomplete implementation was found.

To reach plain `COMPLETE` on `main`: merge this audit PR, update `PROGRESS.md` Phase 8 row to Complete with merge SHAs (bookkeeping like #156), and close the Phase 8 tracking items. Phase 9 remains gated until then or an explicit maintainer exception.
