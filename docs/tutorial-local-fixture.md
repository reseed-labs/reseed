# Build a local Stellar fixture

This tutorial creates two test accounts, a trustline and a data entry on a disposable Quickstart network. The [fixture](../examples/tutorials/local-fixture.json) contains an environment reference and no seed value.

## Prepare

Use Node 22.13 or newer for repository development and a running Docker daemon. Follow the [Quickstart setup](quickstart-ci.md#3-running-e2e-tests-locally) and start the pinned container using the [README instructions](../README.md#2-start-a-local-quickstart-network). After the build, run `node scripts/wait-quickstart.mjs` before funding. The local readiness probe uses separate test-only accounts.

```bash
npm ci
npm run build
# Generate disposable test-only entropy for this shell session.
export RESEED_TEST_SEED="$(openssl rand -hex 32)"
```

Keep the same test-only seed for the lifetime of this fixture. Changing it changes the derived account identities. Avoid shell tracing and never use production keys.

## Validate and preview

```bash
node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json
node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json
node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json \
  --dry-run --rpc-url http://127.0.0.1:8000/rpc --json
```

The plan shows dependencies and waves. The dry run reads RPC state and may produce unsigned transactions. It does not fund accounts or submit transactions.

## Apply and verify

```bash
node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json \
  --rpc-url http://127.0.0.1:8000/rpc --evidence-store local-evidence.json \
  --report local-run-001.json --json
node apps/cli/dist/bin.js status examples/tutorials/local-fixture.json \
  --rpc-url http://127.0.0.1:8000/rpc --evidence-store local-evidence.json --json
```

The first command uses Friendbot for missing accounts and submits supported classic operations. Status reads the ledger. A successful repeat reports no signing or submission. The Quickstart tutorial test also changes the trustline limit and checks that one new confirmed transaction corrects the drift. Use a new report filename on every run and retain the evidence store.

If an outcome is ambiguous, inspect and resolve it before resuming.

```bash
node apps/cli/dist/bin.js inspect --network quickstart --evidence-store local-evidence.json --export --json
node apps/cli/dist/bin.js recover --network quickstart --evidence-store local-evidence.json \
  --resolve --rpc-url http://127.0.0.1:8000/rpc --json
```

Review unresolved evidence. Do not delete the store to force a retry. If the network was reset, follow the explicit reset procedure in the [CLI guide](cli-usage.md).

## Clean up

Stop the disposable container as shown in the README and unset the test seed. Retain evidence if you need to investigate the run. Remove local files only when they are no longer needed.
