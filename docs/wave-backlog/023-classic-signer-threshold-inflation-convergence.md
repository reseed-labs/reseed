# 023: Complete Signer Rotation, Threshold Ordering & `inflationDest` Drift Convergence (Post-P2-3)

## Goal / why it matters
P2-1 completed `AccountEntry.inflationDest` decoding in `@reseed-labs/stellar` (`DecodedAccountEntry.inflationDest: string | null`), yet [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts) still intentionally treats `account.options.inflationDest` as `UNOBSERVABLE_INFLATION_DEST` (`unknown`). Additionally, applying multi-signer + threshold + `masterWeight: 0` updates safely requires ordering signer additions **before** lowering `masterWeight` or raising thresholds so an account never locks itself out mid-execution. Completing this after P2-3 merges enables full classic `accountOptions` convergence.

## Context (links to ADRs, docs, source files)
- Existing reconciler (untouched during P2-1/P2-2): [packages/core/src/reconciler.ts](../../packages/core/src/reconciler.ts) (`evaluateAccountOptions`, `UNOBSERVABLE_INFLATION_DEST`)
- P2-1 decoded field: [packages/stellar/src/xdr.ts](../../packages/stellar/src/xdr.ts) (`DecodedAccountEntry.inflationDest`)
- Related ADRs: [ADR-0006](../adr/0006-deterministic-identity.md), [ADR-0007](../adr/0007-ledger-as-source-of-truth.md)
- Behavior source: [Stellar Signatures, Multisig & Account Thresholds](https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-and-multisig) and [CAP-0026 Inflation Deprecation](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options)

## Acceptance criteria (testable, checkbox list)
- [ ] Authors `docs/adr/0010-signer-convergence.md` defining safe `setOptions` ordering (add non-zero signers before threshold increases / `masterWeight` reductions, delete `weight: 0` signers safely, warn on CAP-0026 `inflationDest` no-op semantics, and enforce ADR-0006 D2 fail-fast on `external` signers).
- [ ] Updates `packages/core/src/reconciler.ts` so `options.inflationDest` compares against `DecodedAccountEntry.inflationDest` (`present` vs `drifted`, keeping `unknown` only if destination public key cannot be derived due to missing `env` seed), removing unnecessary `UNOBSERVABLE_INFLATION_DEST` false-`unknown` states.
- [ ] `packages/core/test/signer-threshold-convergence.test.ts` covers `inflationDest` present/null drift detection, multi-signer add/update/weight-0 removal, self-lockout ordering guards, `external` signer error boundaries, and zero `@stellar/stellar-sdk` imports in `packages/core`.
- [ ] Updates existing `UNOBSERVABLE_INFLATION_DEST` test expectations cleanly without weakening payment/reset safety rules (`npm run check` and `npm run build` pass offline).

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/core/src/reconciler.ts`
- `packages/core/test/reconciler.test.ts`
- `packages/core/test/signer-threshold-convergence.test.ts`
- `docs/adr/0010-signer-convergence.md`

**Must NOT touch:**
- `packages/core/src/schema.ts`, `packages/core/src/resolver.ts`, `packages/core/src/planner.ts`, `packages/stellar/**`, `apps/cli/**`

## Independent? (yes/no; if no, name the dependency issue)
no — Blocked until P2-3 (`packages/core` executor and `reseed apply`) merges into `main` (P2-3 modifies `packages/core/src/reconciler.ts` / executor).

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/core/test/signer-threshold-convergence.test.ts test/governance-boundaries.test.ts
npm run check
npm run build
```

## Out of scope
- Interactive hardware wallet / KMS / external account signing (explicitly excluded in Phase 2 per ADR-0006 D2)
- Custom `.wasm` smart contract auth handlers

## Complexity: High, with a one-line rationale
Updates live reconciler behavior (`inflationDest` drift + multi-signer safety ordering) with an ADR specification and adversarial lockout-prevention tests (~1–2 days).

## Suggested labels
`documentation`, `complexity: high`, `area: core`, `area: testing`
