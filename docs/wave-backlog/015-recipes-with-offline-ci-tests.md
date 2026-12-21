# 015: Add Reusable Manifest Recipes with Offline CI Validation Suite

## Goal / why it matters
New users and outside contributors lack ready-to-run, copy-pasteable recipe manifests (`examples/recipes/` does not exist yet — `UNVERIFIED` target path) illustrating realistic multi-account, issued-asset, trustline, and SAC setups. Adding canonical recipe manifests backed by offline CI verification ensures every documented example continuously compiles cleanly through `@reseed-labs/core`'s validator, resolver, and DAG planner.

## Context (links to ADRs, docs, source files)
- Manifest schema & planning entrypoints: [packages/core/src/index.ts](../../packages/core/src/index.ts) (`validateAndBuildExecutionPlan`)
- Manifest specification: [docs/manifest-specification.md](../manifest-specification.md)
- KDF derivation spec: [ADR-0001: Phase 1 Plan](../adr/0001-phase1-plan.md)
- `UNVERIFIED`: No `examples/` or `examples/recipes/` directory exists yet on `main`.
- Behavior source: [Stellar Asset Contract (SAC) & Issued Assets](https://developers.stellar.org/docs/tokens/stellar-asset-contract)

## Acceptance criteria (testable, checkbox list)
- [ ] `examples/recipes/asset-and-sac.manifest.json` declares a realistic `quickstart` fixture (`env` root seed `RESEED_TEST_SEED` with `testOnly: true`, `deployer` + `issuer` accounts, `USDC` issued asset, trustline, and `sacs[]`) using zero real secrets or mainnet references.
- [ ] `examples/recipes/README.md` documents how to validate, plan, and preview each recipe offline (strictly keeping `reseed apply` marked as pending P2-3 or optional post-P2-3 integration in issue `024`).
- [ ] `test/recipes-ci.test.ts` automatically loads every `*.manifest.json` under `examples/recipes/`, asserts `validateAndBuildExecutionPlan()` succeeds, asserts deterministic topological wave ordering, and verifies `reseed-kdf-v1` derives non-empty `G...` addresses (via `@reseed-labs/stellar`'s `deriveAccountPublicKey` or `inlineTestSeed` resolution in `resolveManifestReferences`) without secret leakage.
- [ ] The new tests must fail when the behavior under test is deliberately broken; the PR description shows the mutation used and the failing output.
- [ ] `npm run check` passes completely offline.

## Files owned by this issue (and files it must NOT touch)
**Owned:**
- `examples/recipes/asset-and-sac.manifest.json`
- `examples/recipes/README.md`
- `test/recipes-ci.test.ts`

**Must NOT touch:**
- `examples/manifests/**`, `packages/core/**`, `apps/cli/**`, `test/e2e/**`

## Independent? (yes/no; if no, name the dependency issue)
yes

## How to test (exact commands; must pass offline unless marked Quickstart)
```bash
npx vitest run test/recipes-ci.test.ts test/governance-boundaries.test.ts
npm run check
```

## Out of scope
- Live Docker Quickstart execution of `reseed apply` on recipes (covered by blocked post-P2-3 Quickstart issue `024`)
- Custom `.wasm` smart contract deployment recipes

## Complexity: Medium, with a one-line rationale
Creates a documented recipe manifest directory and automated offline CI manifest/DAG verification suite across 3 new files (~0.5 day).

## Suggested labels
`documentation`, `complexity: medium`, `area: testing`, `area: examples`
