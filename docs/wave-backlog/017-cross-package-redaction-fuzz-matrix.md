# 017: Add Cross-Package Secret Redaction Matrix Tests (`core`, `stellar`, `cli`)

## Goal / why it matters
Secret hygiene across Reseed depends on defense-in-depth at three independent boundaries (`@reseed-labs/stellar`, `@reseed-labs/core`, and `@reseed-labs/cli`), yet existing redaction tests live scattered across individual feature specs. Adding focused redaction-matrix suites across all three workspaces systematically tests URL-encoded secrets, multi-token strings, `inlineTestSeed` rejection paths, and JSON error payloads offline.

## Context (links to ADRs, docs, source files)
- Sanitizer & error classes: [packages/stellar/src/errors.ts](../../packages/stellar/src/errors.ts), [packages/core/src/errors.ts](../../packages/core/src/errors.ts), [apps/cli/src/io.ts](../../apps/cli/src/io.ts)
- Related ADR: [ADR-0006 §3.3 & §6 Acceptance Criterion #2](../adr/0006-deterministic-identity.md)
- Governance rules: [AGENTS.md](../../AGENTS.md)
- Behavior source: [Stellar Keypair & Secret Seed StrKey Rules](https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/accounts)

## Acceptance criteria (testable, checkbox list)
- [ ] `packages/stellar/test/rpc-redaction.test.ts` fuzzes `StellarRpcClient` (`getHealth`, `getNetwork`, `getLatestLedger`, `getAccountEntry`, `sendSignedTransaction`, `getTransactionStatus`) with injected transport errors carrying test-only `S...` keys, `Bearer ...` tokens, `https://user:pass@host/rpc?secret=1#frag` URLs, and verifies zero leaks in thrown errors or `TransactionExecutionResult.diagnostic`.
- [ ] `packages/core/test/redaction-matrix.test.ts` tests `ManifestValidationError`, `PlanBuildError`, and `reconcileExecutionPlan` with invalid whitespace-padded `S...` seeds, Bearer tokens in `homeDomain`, and credentialed RPC error details, verifying every diagnostic and thrown `.message` scrubs secrets.
- [ ] `apps/cli/test/cli-redaction.test.ts` runs `validate`, `plan`, `verify`, and `seed --dry-run` in both `--json` and human output modes with synthetic `RESEED_TEST_SEED` and injected RPC failures carrying that exact seed, proving zero seed substrings appear in `stdout` or `stderr`.
- [ ] Uses test-only ephemeral keys/seeds exclusively and passes `npm run check` completely offline.
- [ ] The new tests must fail when the behavior under test is deliberately broken; the PR description shows the mutation used and the failing output.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `packages/stellar/test/rpc-redaction.test.ts`
- `packages/core/test/redaction-matrix.test.ts`
- `apps/cli/test/cli-redaction.test.ts`

**Must NOT touch:**
- Any production `src/**` files across `packages/stellar`, `packages/core`, or `apps/cli`, `packages/stellar/test/errors.test.ts`, `packages/core/test/reset-detector.test.ts`

## Independent? (yes/no; if no, name the dependency issue)
yes

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run packages/stellar/test/rpc-redaction.test.ts packages/core/test/redaction-matrix.test.ts apps/cli/test/cli-redaction.test.ts
npm run check
```

## Out of scope
- Refactoring sanitizer implementations unless a real leak bug is discovered and approved separately
- Testing real live network secrets or production credentials

## Complexity: Medium, with a one-line rationale
Creates 3 cross-package security regression test suites covering fuzz/adversarial secret leak vectors completely offline (~0.5–1 day).

## Suggested labels
`complexity: medium`, `area: security`, `area: testing`
