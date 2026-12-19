# ADR-0011: Classic Operation Coverage (Phase 9)

**Status:** Proposed
**Date:** 2026-12-16
**Scope:** Phase 9 (Classic Operation Coverage)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md), [ADR-0006: Deterministic Identity and In-Memory Signing](./0006-deterministic-identity.md), [ADR-0007: Ledger as Source of Truth and Safe Execution](./0007-ledger-as-source-of-truth.md), ADR-0008 (DataEntry), ADR-0009 (Claimable Balances), ADR-0010 (Signer Convergence)

---

## 1. Context

Phases 1–8 (`main@e02551f`) shipped createAccount, setOptions (incl. atomic multi-op convergence), changeTrust, payment, manageData, createClaimableBalance, claimClaimableBalance, and SAC deployment. Roadmap §12 requires each additional operation to meet all ten support requirements (manifest representation, validation, ledger inspection, deterministic planning, execution policy, transaction construction, submission handling, recovery behavior, regression tests, documentation) before it may be advertised as supported; SDK capability alone does not establish product support.

Official semantics verified against the [List of Operations](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) and [Signatures and Multisig](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig):

- **Path payments** (strict send/receive): Medium threshold; explicit intermediate asset path in the operation (no pathfinding service); payment-family value movement.
- **Offers** (manage buy/sell, passive sell): Medium; `offerId = 0` creates, existing ID updates/deletes (`amount = 0` deletes); Reseed takes standing offer IDs from successful transaction results. A create need not leave an offer on the ledger.
- **AllowTrust** is **deprecated since Protocol 17** in favor of **SetTrustlineFlags** (Low; operates on trustline authorization/clawback flags 1/2/4). Issuer-only.
- **BumpSequence**: Low; absolute `bumpTo` sequence (0..int64 max); stateless.
- **Sponsored reserves**: begin (Medium) must be paired with end (Medium) in the **same transaction**; revoke (Medium) targets a ledger key or signer of an existing entry.
- **Clawback / clawback claimable balance**: Medium, issuer-only; clawback requires the trustline clawback-enabled flag state; claimable clawback consumes the entry by BalanceID.
- **Liquidity pool deposit/withdraw**: Medium; pool shares are trustline assets keyed by pool ID; deposit amounts are pool-reserve-determined within min/max price bounds.

Arithmetic/identity constraints that drive the tranche order below:

- Stateless or directly observable operations (bump sequence, trustline flags) can reuse existing reconciliation patterns cheaply.
- Path payments share payment semantics (no persistent state to inspect) and the payment authorization boundary.
- Offers have **result-derived identity**: reconciliation by offer ID is only possible after extraction from transaction evidence, mirroring claimable balances' double anchor but without prediction.
- Sponsoring is a cross-operation atomicity constraint (begin+end in one envelope) and changes who pays reserves — it interacts with account creation/funding economics.
- Clawback is destructive and issuer-privileged; burned amounts are not directly observable after the fact.
- LP positions are observable only as pool-share trustline balances, with amounts determined by live pool reserves.

## 2. Decisions

### D1: Tranche order by identity feasibility and safety

Implementation proceeds in tranches, each following the established layer pattern (stellar codec/builders → core contract → planner/reconciler → CLI wiring → E2E slice), one scoped issue/branch/PR per layer item:

- **T1 — BumpSequence + SetTrustlineFlags** (stateless/observable; smallest step).
- **T2 — Path payments** strict send/receive (payment-family).
- **T3 — Offers** manage buy, manage sell, passive sell (evidence-derived ID identity).
- **T4 — Sponsored reserves** begin/end/revoke.
- **T5 — Clawback + clawback claimable balance** (issuer-only, destructive).
- **T6 — Liquidity pool** deposit/withdraw (pool-share assets).

A tranche may be deferred with a recorded reason (e.g. identity model unresolved) without blocking later independent tranches only where dependencies allow; the phase audit records per-operation support honestly against the §12 ten requirements.

### D2: Explicit exclusions

- **AllowTrust is not implemented** (deprecated Protocol 17; SetTrustlineFlags supersedes it, including authorization flags 1/2 and clawback-disable flag 4).
- **Account Merge is excluded** (irreversible/destructive; requires its own future ADR if ever).
- Soroban host-function/footprint operations belong to Phase 22, not classic coverage.

### D3: Path payments are payment-family

Path payment steps get their own step kinds but inherit payment policy: Medium threshold, `--allow-payments` opt-in at scheduler and mapper (value-moving, like claimable creates), reconciler status `unknown` by design (balances cannot prove a path payment settled — ADR-0007 payment semantics), evidence via the existing intent-first machinery with attempt fingerprints covering the full path parameters. The asset path is explicit manifest data (list of asset aliases); Reseed performs **no pathfinding** and makes no routing guarantees — the ledger executes the given path or fails terminally. Destination-minimum / send-maximum bounds are manifest-required fields (no implicit slippage defaults invented by Reseed).

### D4: Offer identity is evidence-derived, never predicted

Use [transaction result XDR](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction) to identify a standing offer. Decode the exact operation index in a successful classic transaction and bind it to the recorded attempt. A created or updated effect supplies the seller and ID for an [exact ledger read](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries). A deleted effect supplies no standing entry. It can also follow an immediate fill. Never infer a new ID, assume a cancellation, or retry creation based on absence alone. Malformed, failed or mismatched results cannot establish identity.

- A pending create stays `unknown` until there is matching transaction evidence. A confirmed deletion effect has no standing ID. Keep that outcome distinct from missing evidence.
- The package builder requires an explicit ID for managed offers. Only `"0"` requests creation. Existing positive IDs accept zero amount for cancellation. Passive creation rejects any ID. The application must bind updates and cancellations to evidence before using this low-level builder.
- Offers can move value immediately. Apply the existing `allowPayments` policy to batches containing offers and independently to signing and submission, including cancellation. This introduces no CLI flag or manifest support.
- The signed operation determines intent. A passive create can return a `manageSellOffer` result arm on Quickstart. Check the passive flag on any resulting standing entry and verify the seller. The result arm alone cannot establish the originating operation.
- Reconciliation after execution consumes an evidence-derived ID map (step id → result offer ID) supplied by the CLI, inspecting the exact `LedgerKeyOffer` entry Horizon-free — the same caller-supplied-map pattern as claimable predicted IDs, but anchored in *result* evidence rather than prediction.
- Duplicate creation is prevented by attempt-identity fingerprints (changed-payload protection), not by ledger inspection; updates/deletes require a recorded offer ID and fail closed without one.
- Prices are manifest `{numerator, denominator}` decimal strings (lossless rational representation; no float or decimal-string conversion invention).

### D5: Sponsoring is one atomic manifest intent

Begin-sponsoring and end-sponsoring are modeled as a single manifest intent (sponsored account creation/entries inside the sponsorship window), executed as one classic multi-operation transaction (begin → sponsored ops → end) reusing the PR4 convergence multi-op machinery. Revoke-sponsorship is a separate issuer/sponsor step keyed by exact ledger key or signer, inspected via the affected entry. Reserve-accounting effects on reconciliation (sponsor pays base reserves) are modeled explicitly in the tranche design; no silent reserve transfers.

### D6: Clawback is issuer-only and destructive-by-design

Clawback steps require the source account to be the asset issuer (planner/resolver-enforced from manifest asset declarations), Medium threshold, and explicit value-moving authorization treatment. Clawback (account balances) reconciles `unknown` after execution (a burn is indistinguishable from other balance decreases without evidence; evidence attempt + post-state balance bound the claim honestly). Clawback claimable balance consumes the entry by BalanceID (absence = done, mirroring claim semantics) and reuses the Phase 7 BalanceID evidence path.

### D7: Liquidity pools close the phase

LP deposit/withdraw are implemented last: pool-share positions are observable as trustline balances on the pool-share asset (codec support for `LedgerKeyLiquidityPool` trustline assets required), deposits reconcile by share-balance delta bounds (min/max price slippage parameters are manifest-required), withdrawals by share-balance decrease. If the tranche's identity model cannot be made deterministic Horizon-free, it is deferred with the reason recorded in the phase audit rather than shipped partially.

### D8: Safety invariants carry over unchanged

RPC-only exact-key inspection (no Horizon, no offer/pool listing or search APIs); mainnet refusal at every layer; intent-first evidence, at-most-once submission, no auto-retry; secrets never in evidence (offer IDs, pool IDs, and BalanceIDs are public ledger data); SDK confined to `packages/stellar`; core remains SDK-free via structural DTOs.

## 3. PR breakdown & acceptance criteria

Per tranche, in order (each PR independently reviewable; implementation PRs require maintainer approval to merge):

1. **ADR-0011 (this document)** + Phase 9 tracking issue.
2. **T1**: BumpSequence + SetTrustlineFlags (codec/builders → contract → planner/reconciler → CLI → E2E slice).
3. **T2**: Path payments strict send/receive (same layer pattern).
4. **T3**: Offers — codec (`LedgerKeyOffer`, offer entry decode, result-ID extraction) → builders → contract → planner/reconciler (evidence-ID map) → CLI → E2E.
5. **T4**: Sponsored reserves (begin/end atomic intent, revoke by key/signer).
6. **T5**: Clawback + clawback claimable balance.
7. **T6**: Liquidity pool deposit/withdraw (or recorded deferral).
8. **Phase 9 completion audit** + ledger flip, mapping every operation against the §12 ten requirements; unsupported operations listed explicitly.

Every tranche PR must preserve strict `@stellar/stellar-sdk` encapsulation inside `packages/stellar`, mainnet refusal across all boundaries, zero Horizon dependencies, mutation evidence for behavioral changes, and honest supported/unsupported labeling in the manifest spec.
