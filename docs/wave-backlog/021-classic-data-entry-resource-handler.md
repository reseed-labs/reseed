# 021: Add Classic `accounts[].data` (`manageData`) Manifest, Reconciler & Executor Resource Handler (Post-P2-3)

## Goal / why it matters
Protocols frequently bootstrap on-chain metadata via Stellar account data entries (`MANAGE_DATA`), which require idempotent set/update/delete convergence against live RPC `LedgerKey.data` state. Once P2-3 merges the core executor architecture and `020` provides the `@reseed-labs/stellar` `DataEntry` codecs and `manageData` builders, adding a clean `DataEntry` resource handler lets manifests declare and converge `accounts[].data` deterministically.

## Context (links to ADRs, docs, source files)
- Stellar boundary prerequisites: Issue `020` (`packages/stellar/src/xdr.ts`, `transactions.ts`)
- Governance rules: [AGENTS.md](../../AGENTS.md), [ADR-0007](../adr/0007-ledger-as-source-of-truth.md)
- Existing account/reconciler structure: [packages/core/src/manifest.ts](../../packages/core/src/manifest.ts), [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts)
- `UNVERIFIED`: Exact P2-3 resource-handler extension hook (`packages/core/src/handlers/data-entry.ts` vs executor module path) cannot be verified until P2-3 merges on `main`.
- Behavior source: [Stellar `ManageData` Operation & `DataEntry` XDR](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-data)

## Acceptance criteria (testable, checkbox list)
- [ ] Authors `docs/adr/0008-classic-data-entries.md` specifying `accounts[].data` representation (key UTF-8 `<= 64` bytes, value UTF-8 / base64 `<= 64` bytes or `null` deletion, Ledger-as-Truth drift checks, and secret redaction).
- [ ] Implements `packages/core/src/handlers/data-entry.ts` (`UNVERIFIED` post-P2-3 handler interface path) handling `present` (matching value), `missing`, `drifted` (changed value or unexpected presence when deleted via `null`), and `unknown` (incomplete RPC observation — never silently assumed `missing`).
- [ ] Verifies zero `@stellar/stellar-sdk` imports in `packages/core` (`test/governance-boundaries.test.ts`) and wires into P2-3's handler registration cleanly (or documents follow-up schema/planner wiring if P2-3 keeps them centralized).
- [ ] `packages/core/test/data-entry-handler.test.ts` covers creation, idempotent update, `null` deletion, drift detection, RPC error -> `unknown`, dependency ordering after account funding, and secret redaction offline.
- [ ] `npm run check` and `npm run build` pass offline.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/core/src/handlers/data-entry.ts` *(UNVERIFIED post-P2-3 path)*
- `packages/core/test/data-entry-handler.test.ts`
- `docs/adr/0008-classic-data-entries.md`

**Must NOT touch:**
- `packages/core/src/schema.ts`, `packages/core/src/resolver.ts`, `packages/core/src/reconciler.ts`, `packages/stellar/**`, `apps/cli/**`

## Independent? (yes/no; if no, name the dependency issue)
no — Blocked until P2-3 (`packages/core` executor and `reseed apply`) merges into `main`, and depends on Issue `020` (`@reseed-labs/stellar` `DataEntry` codecs & `manageData` builders).

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/core/test/data-entry-handler.test.ts test/governance-boundaries.test.ts
npm run check
npm run build
```

## Out of scope
- Mutating `packages/core/src/schema.ts` or `packages/core/src/reconciler.ts` directly if owned by `001`/`023` (coordinate handler registration cleanly at post-P2-3 integration)
- Supporting Horizon endpoints for account data inspection

## Complexity: High, with a one-line rationale
Designs and implements a new Ledger-as-Truth classic resource handler with ADR specification, edge cases (`null` delete vs empty bytes), and offline integration tests (~1–2 days).

## Suggested labels
`documentation`, `complexity: high`, `area: core`, `area: testing`
