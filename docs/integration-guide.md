# Integrate Reseed

## Plan from TypeScript or JavaScript

The core package validates and plans without signing or reading environment variables. Build the workspace and run the [planning example](../examples/integrations/plan.mjs).

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build
node examples/integrations/plan.mjs examples/tutorials/local-fixture.json
```

The example prints only network, step identifiers and waves. Consumers can import `validateAndBuildExecutionPlan` from `@reseed-labs/core` and handle validation errors at their application boundary. Package installation and compatibility are covered in the [distribution guide](package-distribution.md).

## Inspect public ledger state

The [read-only SDK example](../examples/integrations/read-trustline.mjs) works
with a holder's public address, an issued asset code, and the issuer's public
address. Select the supported network that holds the fixture.

```sh
node examples/integrations/read-trustline.mjs testnet "<holder-address>" RST "<issuer-address>"
```

The example uses `StellarRpcClient.inspectAccount`, which verifies RPC network
identity and reads the account and requested trustlines at the same observed
ledger. It reports native and issued balances and limits in stroops. A
`null` entry means the requested key was absent. The method accepts up to
199 distinct issued assets and preserves their input order. Use only an
address to read its native balance. Inputs are public and no seed is needed.
Invalid keys, network mismatches and RPC errors raise typed Stellar errors.

## Choose the integration boundary

| Task | Public API |
| --- | --- |
| Validate and plan without a connection | `validateAndResolveManifest`, `validateAndBuildExecutionPlan` from `@reseed-labs/core` |
| Read an account or specific trustlines | `StellarRpcClient.inspectAccount` from `@reseed-labs/stellar` |
| Observe a known transaction | `StellarRpcClient.getTransactionStatus` returns a `TransactionObservationResult`. Handle `NOT_FOUND` as unresolved where appropriate. |
| Reconcile a built fixture plan | `reconcileExecutionPlan` applies the core policy to a typed ledger reader. |
| Apply a complete fixture with evidence and signing checks | `runCli` from `@reseed-labs/cli` exposes the same validated command path and exit codes as the binary. |
| Inspect interrupted execution | Load a validated store with `createFilesystemExecutorEvidenceStore` and pass its history to `buildEvidenceRecoveryReport`. |

For an interrupted run, read the [recovery guide](cli-usage.md#recovery-and-evidence).
The [SDK recovery example](../examples/integrations/inspect-recovery.mjs)
loads the same journal format as the CLI. It can run offline and reports
attempt states and recovery decisions without changing the journal.

```sh
node examples/integrations/inspect-recovery.mjs quickstart local-evidence.json
```

Review the recorded transaction hash before resuming. An unknown outcome
stays unresolved until matching terminal evidence is available.

## Run in CI

Use the [GitHub Actions guide](github-actions-integration-design.md) for offline validation or the explicitly approved testnet fixture workflow. Pin reviewed revisions and protect test-only seeds using a restricted environment.

## Read execution results

Use `--json --report <new-file>` with `apply` to capture a [versioned report](../schemas/execution-report-v1.schema.json). Check the exit code and step status. Keep the evidence store for recovery. A report cannot authorize a retry.

## Compatibility

The [supply-chain guide](supply-chain.md) lists the tested runtime and SDK versions and the limits of protocol verification. The [manifest specification](manifest-specification.md) describes supported operations and constraints.
