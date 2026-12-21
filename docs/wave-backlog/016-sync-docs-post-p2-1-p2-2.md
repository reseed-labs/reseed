# 016: Sync Root/Package READMEs and Core Reference Docs with P2-1 & P2-2

## Goal / why it matters
Repository audit on `main@151f1c6` shows stale Phase 1 statements across root and package docs: [README.md](../../README.md) (line 7 and § Limitations) and [packages/core/README.md](../../packages/core/README.md) still say `inflationDest` decoding, signing, and RPC submission are not yet implemented; [docs/manifest-specification.md](../manifest-specification.md) (line 210) still says `DecodedAccountEntry` does not decode `inflationDest` (completed in PR #14 / P2-1); [docs/quickstart-ci.md](../quickstart-ci.md) (line 13) still states `14 test files / 112 tests` instead of current counts (`15 test files / 123 tests`); and [packages/stellar/README.md](../../packages/stellar/README.md) should document P2-2 `TransactionResult` agreement on `SUCCESS`/`FAILED`/`ERROR` (PR #15 commit `c2b1452`) and explicit `ExternalSignerUnsupportedError.alias` scrubbing invariants. Consolidating all P2-1/P2-2 doc updates into one single-concern PR avoids mixing documentation changes into test issues.

## Context (links to ADRs, docs, source files)
- Docs to update: [README.md](../../README.md), [packages/core/README.md](../../packages/core/README.md), [packages/stellar/README.md](../../packages/stellar/README.md), [docs/manifest-specification.md](../manifest-specification.md), [docs/quickstart-ci.md](../quickstart-ci.md)
- Verified implementations: [packages/stellar/src/xdr.ts](../../packages/stellar/src/xdr.ts), [packages/stellar/src/signing.ts](../../packages/stellar/src/signing.ts), [packages/stellar/src/rpc-client.ts](../../packages/stellar/src/rpc-client.ts), [packages/stellar/src/errors.ts](../../packages/stellar/src/errors.ts)
- Related ADRs: [ADR-0006](../adr/0006-deterministic-identity.md), [ADR-0007](../adr/0007-ledger-as-source-of-truth.md)
- Behavior source: [Stellar `getTransaction` & `sendTransaction` Docs](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction)

## Acceptance criteria (testable, checkbox list)
- [ ] `README.md` updates line 7 status and § Limitations to accurately reflect P2-1 (`inflationDest` decoding, multi-op classic builder) and P2-2 (in-memory signing + bounded RPC submission merged in `@reseed-labs/stellar`), while noting CLI `apply` (P2-3) is pending.
- [ ] `packages/core/README.md` clarifies that `@reseed-labs/stellar` now decodes `inflationDest` and supports signing/submission, while `@reseed-labs/core` reconciler updates (`UNOBSERVABLE_INFLATION_DEST`) and `reseed apply` remain Phase 2 work in progress.
- [ ] `docs/manifest-specification.md` updates §7 to note `DecodedAccountEntry.inflationDest` is now decoded as `string | null` in `@reseed-labs/stellar` (deprecated since CAP-0026; reconciler drift comparison remains separate until post-P2-3 updates) and notes `@reseed-labs/stellar` supports in-memory signing + bounded RPC polling while CLI `apply` is tracked in P2-3.
- [ ] `docs/quickstart-ci.md` replaces stale hardcoded test counts (`14 test files / 112 tests`) with accurate current phrasing (`npm run check` suite description that won't drift on every added test).
- [ ] `packages/stellar/README.md` documents conservative `TransactionResult` agreement checks on `SUCCESS`/`FAILED`/`ERROR` (contradictory codes resolve to `unknown`) and explicit `ExternalSignerUnsupportedError.alias` scrubbing invariants.
- [ ] Relative links remain valid and `npm run check` passes completely offline (and passes `node scripts/check-docs-drift.mjs` once `010` merges).

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `README.md`
- `packages/core/README.md`
- `packages/stellar/README.md`
- `docs/manifest-specification.md`
- `docs/quickstart-ci.md`

**Must NOT touch:**
- `docs/cli-usage.md`, `apps/cli/README.md`, `package.json`, runtime `.ts` files, test files

## Independent? (yes/no; if no, name the dependency issue)
yes

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npm run check
npx vitest run test/governance-boundaries.test.ts
```

## Out of scope
- Updating `apps/cli/README.md` for `reseed apply` (deferred to blocked post-P2-3 issue `018`)
- Modifying Windows path usage in `docs/cli-usage.md` (owned by `011`) or any runtime code / tests

## Complexity: Medium, with a one-line rationale
Single-concern documentation synchronization across 5 Markdown reference files to align with merged P2-1 and P2-2 code (~0.5 day).

## Suggested labels
`documentation`, `complexity: medium`, `area: core`, `area: stellar`
