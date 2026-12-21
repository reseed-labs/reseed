# 020: [Blocked] Add `DataEntry` (`manageData`) and `ClaimableBalanceEntry` XDR Codecs & Unsigned Builders in `@reseed-labs/stellar`

> **Status: BLOCKED** — No concrete consumer exists on `main@151f1c6` or among unblocked issues (`#16`–`#30`), and no ADR or ADR amendment in `docs/adr/0000`–`0007` authorizes shipping `DataEntry` / `ClaimableBalanceEntry` codecs ahead of their consumers (`021`, `022`). Wait until P2-3 merges and ADR-0008 / ADR-0009 (or an explicit ADR-0007 amendment resolving Horizon-free `ClaimableBalanceID` reconciliation) are approved before implementing.

## Goal / why it matters
Extending Reseed to manage account data entries (`MANAGE_DATA`) and claimable balances (`CREATE_CLAIMABLE_BALANCE` / `CLAIM_CLAIMABLE_BALANCE`) after P2-3 lands will require base64 XDR `LedgerKey` builders, `LedgerEntryData` decoders, and validated unsigned transaction operation builders strictly encapsulated inside `packages/stellar` (`@stellar/stellar-sdk@17.5.0` verified: `xdr.DataEntry`, `xdr.ClaimableBalanceEntry`, `xdr.LedgerKey.data`, `xdr.LedgerKey.claimableBalance`, `Operation.manageData`, `Operation.createClaimableBalance`, `Operation.claimClaimableBalance`, `Claimant`). However, both downstream core consumers (`021`, `022`) are blocked on P2-3 and `022` still requires ADR resolution for Horizon-free `BalanceID` lookup, so shipping speculative codecs/builders now lacks both a concrete consumer and ADR approval.

## Context (links to ADRs, docs, source files)
- Existing XDR codecs: [packages/stellar/src/xdr.ts](../../packages/stellar/src/xdr.ts) (`UnsupportedLedgerEntryError` currently rejects `"data"` and `"claimableBalance"`)
- Existing classic transaction builders: [packages/stellar/src/transactions.ts](../../packages/stellar/src/transactions.ts) (`buildClassicOperationsTransaction`, BigInt stroop parsing)
- Public barrel exports: [packages/stellar/src/index.ts](../../packages/stellar/src/index.ts)
- Downstream blocked consumers: `021` (`accounts[].data`), `022` (`claimableBalances[]` — `needs-input`)
- Related ADRs: [AGENTS.md](../../AGENTS.md), [ADR-0000 § Deferrals](../adr/0000-gap-memo.md), [ADR-0001](../adr/0001-phase1-plan.md), [ADR-0007](../adr/0007-ledger-as-source-of-truth.md)
- Behavior source: [Stellar `ManageData`, `CreateClaimableBalance`, and `ClaimClaimableBalance` Ops](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations) and [RPC `getLedgerEntries`](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries)

## Acceptance criteria (testable, checkbox list)
- [ ] Unblock prerequisite: An approved ADR amendment (`ADR-0007` or `ADR-0008`/`ADR-0009`) confirms the exact DTO/codec contract needed by `021` and `022` (and P2-3 has merged on `main`).
- [ ] `packages/stellar/src/xdr.ts` adds base64 `LedgerKey` builders and `LedgerEntryData` decoders for:
  - `data`: `buildDataLedgerKeyBase64(accountId, name)` and `DecodedDataEntry` (`accountId`, `name`, `valueBase64`, `valueUtf8?`), enforcing Stellar's 64-byte UTF-8 data name and value bounds.
  - `claimableBalance`: `buildClaimableBalanceLedgerKeyBase64(balanceIdHex)` and `DecodedClaimableBalanceEntry` (`balanceId`, `asset`, `amountStroops`, decoded claimant destinations & predicate AST), validating 64-hex / `B...` StrKey rules cleanly.
- [ ] `packages/stellar/src/transactions.ts` adds unsigned, unsubmitted classic builders (`buildManageDataTransaction`, `buildCreateClaimableBalanceTransaction`, `buildClaimClaimableBalanceTransaction`) and integrates `"manageData" | "createClaimableBalance" | "claimClaimableBalance"` into `ClassicOperationInput` / `buildClassicOperationsTransaction`, preserving BigInt stroop precision and zero auto-signing/submission.
- [ ] `packages/stellar/src/index.ts` exports all new SDK-free DTOs, helpers, and builders without leaking `@stellar/stellar-sdk` types (`npm run lint` + `test/governance-boundaries.test.ts` pass).
- [ ] `packages/stellar/test/data-and-claimable.test.ts` covers canonical base64 XDR round-trips, `manageData` delete (`null`/`undefined` value), BigInt amount bounds, predicate decoding (`unconditional`, `absBefore`, `relBefore`, `and`, `or`, `not`), mainnet refusal, and secret redaction offline.
- [ ] `npm run check` and `npm run build` pass cleanly without modifying `packages/core` or `apps/cli`.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/stellar/src/xdr.ts`
- `packages/stellar/src/transactions.ts`
- `packages/stellar/src/index.ts`
- `packages/stellar/test/data-and-claimable.test.ts`

**Must NOT touch:**
- `packages/stellar/README.md` (owned by `016`), `packages/stellar/src/signing.ts`, `packages/stellar/src/rpc-client.ts`, `packages/core/**`, `apps/cli/**`

## Independent? (yes/no; if no, name the dependency issue)
no — Blocked until P2-3 merges on `main` and ADR-0008 / ADR-0009 (or an ADR-0007 amendment) approve `DataEntry` and Horizon-free `ClaimableBalanceEntry` requirements (no concrete consumer exists on `main@151f1c6`).

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/stellar/test/data-and-claimable.test.ts packages/stellar/test/xdr.test.ts packages/stellar/test/transactions.test.ts test/governance-boundaries.test.ts
npm run check
npm run build
```

## Out of scope
- Extending `packages/stellar/src/rpc-client.ts` or modifying `packages/core` manifest schema/reconciler/executor
- Horizon claimable balance listing APIs (forbidden by `AGENTS.md`)

## Complexity: High, with a one-line rationale
Touches XDR codecs, classic multi-op transaction builders, and barrel exports across `@reseed-labs/stellar` with recursive predicate XDR handling and comprehensive unit tests, blocked pending consumer ADRs (~1–2 days).

## Suggested labels
`complexity: high`, `area: stellar`, `area: xdr`, `area: transactions`
