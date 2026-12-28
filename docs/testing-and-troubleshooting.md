# Testing & Troubleshooting

How to run Reseed's test suites, interpret failures, and recover from the
common local problems. For contributor policy (scope, PR rules, test-quality
expectations) see [CONTRIBUTING.md](../CONTRIBUTING.md); for the Docker
Quickstart harness and CI workflows in depth see the
[Quickstart & CI Guide](quickstart-ci.md).

## 1. Test suites at a glance

| Command | Docker required | What it runs |
|---|---|---|
| `npm run check` | No | TypeScript typecheck (`tsc -b` + test tsconfig), ESLint, and the full offline Vitest suite (unit + governance). This is the pre-PR gate. |
| `npm run build` | No | `tsc -b tsconfig.json` — emits `dist/` for every workspace package. Workspace packages are consumed via built output, so rebuild after changing package sources. |
| `npm run validate:examples` | No | Built-CLI `validate --json` over every shipped example (valid + invalid fixtures + recipes) with pinned expected exits/codes. Run `npm run build` first. |
| `npm run test:e2e` | **Yes** | Disposable pinned Quickstart containers (`vitest.e2e.config.ts`): real RPC/Friendbot/reset flows. Details in the [Quickstart & CI Guide](quickstart-ci.md). |

Individual pieces of `check` are also available: `npm run typecheck`,
`npm run lint`, `npm test`.

Run the generated fixtures and expected failure scenarios on disposable
Quickstart with
`npm run test:e2e -- test/e2e/quickstart-generated-fixtures.e2e.ts`.
This includes a trustline reserve failure and a payment above the holder's
trust limit.

Keep generated release and review files under the root `artifacts/` directory.
Git and ESLint both exclude that directory, so generated scripts stay outside
the source checks.

## 2. Running less than everything

```bash
# One test file
npx vitest run packages/core/test/manifest.test.ts

# One test by name pattern
npx vitest run packages/core/test/manifest.test.ts -t mainnet

# One package's suite
npx vitest run packages/stellar/test
npx vitest run apps/cli/test
```

Notes:

- Offline suites (`vitest.config.ts`) never need Docker or network access.
  If a run asks for a Docker daemon or a live RPC endpoint, you are running
  the E2E config (`npm run test:e2e`), not the offline suite.
- CLI tests construct the CLI in-process with fake RPC clients; manual CLI
  runs against Quickstart use the built binary, e.g.
  `node apps/cli/dist/bin.js validate <manifest>`.
- Tests that exercise env-seeded manifests set the seed through injected
  dependencies; for manual CLI runs, export a **test-only** value first:
  `export RESEED_TEST_SEED="local-test-only-seed-for-quickstart"`.
- A time bound is part of a transaction's hash. Tests that rebuild an
  envelope for hash comparison need deterministic time bounds.

## 3. Interpreting failures

- **Vitest failures** name the file and test; re-run that single file/test
  (above) to iterate faster.
- **CLI failures** exit with the stable codes documented in the
  [CLI Usage Guide](cli-usage.md) exit-code table (`0` success, `1` internal,
  `2` usage, `3` validation, `4` RPC/IO, `5` reconciliation mismatch,
  `6` reset detected, `7` unsupported execution). Human output for failures
  goes to stderr; add `--json` for machine-readable payloads with stable
  diagnostic `code`s.
- **Diagnostic codes** (owner package, severity, exit mapping, meaning) are
  registered in the [Error-Code Registry](error-codes.md).
- **Schema rejections** include the JSON path of the offending field; start
  from the [Manifest Specification](manifest-specification.md) section for
  that field (see its Schema Evolution section before proposing contract
  changes).

## 4. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `Cannot find module '@reseed-labs/...'` or CLI/tests ignore your source edit | Built output in `dist/` is missing or stale (workspace packages are consumed via `dist`) | Run `npm run build`. For a clean rebuild: `npx tsc -b tsconfig.json --force`. |
| `validate:examples` reports the built CLI is not found | `npm run validate:examples` was run before building | Run `npm run build` first, then re-run. |
| E2E containers fail to start or readiness times out | Docker daemon not running, first-run image pull in progress, or stale containers from an interrupted run | Start Docker and confirm with `docker info`. Inspect leftovers with `docker ps -a --filter name=reseed-qs` and remove stale `reseed-qs-*` containers. The harness allocates a free loopback port automatically and polls RPC readiness (120s default); see the [Quickstart & CI Guide](quickstart-ci.md). |
| Node version/engine errors | Node older than the supported floor | Use Node `>=22.13.0` for development (`node --version`); see `engines` in `package.json`. |
| Trustline transaction reports insufficient reserve | The trustor lacks available test XLM for the additional subentry and any existing liabilities | Check the trustor's native balance and liabilities before planning a correction. A terminal failure remains in the evidence journal. See [Change Trust result codes](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#change-trust). |
| Windows path failures, especially paths with spaces | Unquoted paths or mixed separators in PowerShell/CMD | Quote paths with spaces (for example `--manifest "C:\my fixtures\manifest.json"`) and pass files, not directories. See the path notes in the [CLI Usage Guide](cli-usage.md). |
| ESLint: file “was not found by the project service” | New file sits outside every tsconfig include (and outside the `scripts/**` ignore) | Place sources/tests where existing projects already include them (`packages/*/src`, `test/**`, `packages/*/test/**`, `apps/*/test/**`) or extend the relevant tsconfig deliberately. |
| Governance test fails on a secret-shaped string | A literal `S...`-shaped value (or the refused mainnet passphrase) was embedded in source/tests/docs | Generate test keys at runtime with `deriveAccountPublicKey` and a clearly labeled test-only seed, as existing suites do. Never commit secret-shaped literals. |
| A test that should be offline tries to reach RPC/Docker | Wrong Vitest config was used | Offline suites use the default `vitest.config.ts`; reserve `npm run test:e2e` (`vitest.e2e.config.ts`) for Docker-backed runs. |
