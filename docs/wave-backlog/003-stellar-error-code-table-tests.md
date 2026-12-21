# 003: Add Exhaustive Error-Code & Subclass Invariant Table Tests in `@reseed-labs/stellar`

## Goal / why it matters
`packages/stellar/src/errors.ts` now defines 11 typed subclasses of `StellarBoundaryError` (including `ExternalSignerUnsupportedError` and `PaymentOptInRequiredError` added in P2-2), while `packages/stellar/test/errors.test.ts` currently covers only general `sanitizeErrorMessage`/`sanitizeErrorCause` and `RpcRequestError`. An explicit table-driven unit test locks every subclass `code`, `name`, inheritance, safe metadata, and secret redaction invariant against accidental regressions.

## Context (links to ADRs, docs, source files)
- Error classes: [packages/stellar/src/errors.ts](../../packages/stellar/src/errors.ts)
- Public exports: [packages/stellar/src/index.ts](../../packages/stellar/src/index.ts)
- Existing tests: [packages/stellar/test/errors.test.ts](../../packages/stellar/test/errors.test.ts)
- Related ADR: [ADR-0006: Deterministic Identity and In-Memory Signing](../adr/0006-deterministic-identity.md)
- Behavior source: [Stellar RPC Error Handling & Statuses](https://developers.stellar.org/docs/data/apis/rpc)

## Acceptance criteria (testable, checkbox list)
- [ ] Table test instantiates every exported `StellarBoundaryError` subclass (`MainnetRefusedError`, `UnsupportedNetworkError`, `NetworkMismatchError`, `InvalidRpcUrlError`, `InvalidInputError`, `UnsupportedLedgerEntryError`, `RpcRequestError`, `FriendbotRequestError`, `SourceAccountNotFoundError`, `ExternalSignerUnsupportedError`, `PaymentOptInRequiredError`).
- [ ] Asserts every `code` string is non-empty, uppercase snake case, and globally unique across all subclasses.
- [ ] Asserts every instance satisfies `instanceof Error`, `instanceof StellarBoundaryError`, and `err.name === err.constructor.name`.
- [ ] Asserts untrusted `S...` seeds, Bearer tokens, and URL credentials passed via constructor arguments are scrubbed from `.message` (and `.cause` where accepted).
- [ ] The new tests must fail when the behavior under test is deliberately broken; the PR description shows the mutation used and the failing output.
- [ ] `npm run check` passes completely offline.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/stellar/test/errors.test.ts`

**Must NOT touch:**
- `packages/stellar/src/errors.ts`, `packages/stellar/src/signing.ts`, `packages/core/**`, `apps/cli/**`

## Independent? (yes/no; if no, name the dependency issue)
yes

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/stellar/test/errors.test.ts
npm run check
```

## Out of scope
- Refactoring error class constructors or changing error codes
- Adding new runtime dependencies or touching `@reseed-labs/core` / `@reseed-labs/cli`

## Complexity: Trivial, with a one-line rationale
Single-file unit test expansion locking all existing `@reseed-labs/stellar` error classes (~1 hour).

## Suggested labels
`good first issue`, `complexity: trivial`, `area: stellar`, `area: testing`
