# 022: Add Classic `claimableBalances[]` Resource Handler & Balance-ID Reconciliation (Post-P2-3)

## Goal / why it matters
Stellar classic fixtures for vesting, escrow, and conditional distributions frequently require `CreateClaimableBalance` and `ClaimClaimableBalance` operations. However, Stellar computes a `ClaimableBalanceID` (`B...`) from the transaction envelope source account and **sequence number** (`OperationID`), creating subtle idempotency, reset-recovery, and Horizon-free RPC query questions (`UNVERIFIED` pre-P2-3 spec). This issue specifies the safe RPC-only model and implements the post-P2-3 handler once `020` and P2-3 land.

## Context (links to ADRs, docs, source files)
- Stellar boundary prerequisites: Issue `020` (`ClaimableBalanceEntry` XDR codecs & builders)
- Architecture boundaries: [AGENTS.md](../../AGENTS.md) (RPC-only; zero Horizon / zero indexer), [ADR-0007](../adr/0007-ledger-as-source-of-truth.md)
- `UNVERIFIED`: Exact P2-3 handler interface path (`packages/core/src/handlers/claimable-balance.ts`) and Manifest v1 `claimableBalances[]` schema (`claimants[]` predicate DSL and explicit `balanceId` vs non-deterministic balance tracking) require maintainer input.
- Behavior source: [Stellar `CreateClaimableBalance` & Balance ID Computation](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-claimable-balance) and [Claimable Balances Encyclopedia](https://developers.stellar.org/docs/learn/encyclopedia/transactions-specialized/claimable-balances)

## Acceptance criteria (testable, checkbox list)
- [ ] Authors `docs/adr/0009-claimable-balances.md` resolving claimant predicate syntax (`unconditional`, `beforeAbsoluteTime`, `beforeRelativeTime`, `and`, `or`, `not`), Horizon-free RPC lookup via explicit `balanceId` (or deterministic `unknown` safety when sequence-dependent `CreateClaimableBalance` has no durable ID), and non-auto-retry payment safety rules matching ADR-0007 D3.
- [ ] Implements `packages/core/src/handlers/claimable-balance.ts` (`UNVERIFIED` post-P2-3 handler path) supporting `present` / `missing` / `unknown` classification without ever querying Horizon or forging completion from source/claimant balances.
- [ ] Adds unit and integration tests in `packages/core/test/claimable-balance-handler.test.ts` verifying issued + native asset claimable balances, multi-claimant predicates, RPC failures -> `unknown`, explicit payment opt-in parity, and zero `@stellar/stellar-sdk` imports in `packages/core`.
- [ ] `npm run check` and `npm run build` pass offline.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/core/src/handlers/claimable-balance.ts` *(UNVERIFIED post-P2-3 path)*
- `packages/core/test/claimable-balance-handler.test.ts`
- `docs/adr/0009-claimable-balances.md`

**Must NOT touch:**
- `packages/stellar/**`, `packages/core/src/reconciler.ts`, `apps/cli/**`, `docs/manifest-specification.md`

## Independent? (yes/no; if no, name the dependency issue)
no — Blocked until P2-3 (`packages/core` executor and `reseed apply`) merges into `main`, and depends on Issue `020` (`@reseed-labs/stellar` `ClaimableBalance` XDR/builders).

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/core/test/claimable-balance-handler.test.ts test/governance-boundaries.test.ts
npm run check
npm run build
```

## Out of scope
- Indexing or searching unknown claimable balances via Horizon `/claimable_balances` (explicit `AGENTS.md` violation)
- Modifying `@reseed-labs/stellar` XDR/builders (owned by `020`)

## Complexity: High, with a one-line rationale
Requires an ADR resolving non-deterministic Stellar `BalanceID` reconciliation without Horizon plus handler implementation and offline tests (~1–2 days).

## Suggested labels
`documentation`, `complexity: high`, `area: core`, `area: testing`
