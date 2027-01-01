# Quickstart E2E & CI Guide

This guide covers the disposable local Stellar Quickstart end-to-end (E2E) integration suite ([quickstart-reset-recovery.e2e.ts](../test/e2e/quickstart-reset-recovery.e2e.ts)), the Docker test harness ([quickstart-harness.ts](../test/e2e/quickstart-harness.ts)), and the GitHub Actions workflows ([ci.yml](../.github/workflows/ci.yml) and [e2e-quickstart.yml](../.github/workflows/e2e-quickstart.yml)).

---

The main CI checkout does not persist its GitHub token. The jobs use read-only repository permissions.

## 1. Docker-Free Checks vs. Docker-Required E2E Tests

Reseed intentionally isolates fast unit/governance tests from live Docker container tests:

| Command | Config | Requires Docker | Scope |
|---|---|---|---|
| `npm run check` | [vitest.config.ts](../vitest.config.ts) | **No** | Runs `tsc -b tsconfig.json`, `tsc -p tsconfig.test.json --noEmit`, `eslint .`, and the unit/governance suites (under `apps/cli/test`, `packages/core/test`, `packages/stellar/test`, and `test/`). |
| `npm run test:e2e` | [vitest.e2e.config.ts](../vitest.e2e.config.ts) | **Yes** | Runs `test/e2e/**/*.e2e.ts` against real disposable Stellar Quickstart containers (see §5 for the covered scenarios). |

Ordinary `npm run check` verifies strict TypeScript and ESLint boundaries across `test/e2e/**/*.ts` without starting containers, and unit-tests Quickstart image pinning rules via [quickstart-image-pinning.test.ts](../test/quickstart-image-pinning.test.ts).

---

### README Quick Start check

After the E2E suite, the same hosted job runs a [separate walkthrough](../test/readme-quickstart.sh) of the [Quick Start](../README.md#quick-start). The job supplies the initial installation and build. An [offline test](../test/adoption-examples.test.ts) compares the documented Bash blocks with the reviewed commands in the job and script. The script never executes Markdown.

To repeat the check, use a disposable environment with Bash, Docker, jq, port 8000 available and no container named `reseed-quickstart`. Follow the [Fetch SDK preparation and install steps](fetch-sdk-distribution.md#prepare-a-clean-checkout), then run `npm run build` and `bash test/readme-quickstart.sh` from the repository root. The script uses a fresh test-only seed with the pinned loopback network. It discards its temporary evidence on exit. No journal is uploaded.

The walkthrough runs the README commands verbatim. It checks that the journal is byte-for-byte unchanged after the second apply and that `inspect --json` reports verified funding for two distinct accounts. The [tutorial E2E test](../test/e2e/quickstart-tutorial.e2e.ts) separately checks the repeat's JSON result for `signed: false`, `submitted: false` and an empty `friendbotExecutions` array. Neither check parses human-readable output.

The shell requires Docker to return a 64-character lowercase hexadecimal container ID. If the ID is missing or malformed, the script exits before checking readiness or attempting to stop a container. Normal and failure cleanup both target that ID, even if another container has taken its name. The journal checks reject leftover lock files, hidden temporary files and account IDs with an unexpected format. A failed CLI command reports its step and exit code while keeping the command output private. It never retries a live apply automatically.

Run `bash test/readme-quickstart.test.sh` with Bash and jq to check failure handling using local stubs. The [test](../test/readme-quickstart.test.sh) uses no Docker daemon, Stellar network or installed packages. For diagnosis on a fresh disposable network, use the [manual tutorial](./tutorial-local-fixture.md) so you can retain evidence locally. Neither check establishes external developer feedback.

## 2. Pinned Quickstart Container Image

The E2E harness and CI workflow pin an immutable SHA-256 container digest (no unpinned `:latest` tag):

```text
docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b
```

- Override image via `RESEED_E2E_QUICKSTART_IMAGE` only with an explicitly versioned tag or `@sha256:<64-hex>` digest.
- `validatePinnedQuickstartImage` in `test/e2e/quickstart-harness.ts` rejects empty/whitespace strings, `:latest` tags (including before `@sha256:`), untagged references that implicitly resolve to `:latest` (such as `docker.io/stellar/quickstart` or `localhost:5000/stellar/quickstart`), and malformed digests before `docker run` is called.

---

## 3. Running E2E Tests Locally

### Prerequisites

- Node.js `>= 22.12.0`
- Running Docker daemon (container startup requires `--local --enable rpc` Quickstart image access)

### Build & Execute

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build
npm run test:e2e
```

Wait for `npm run build` first because the E2E suite invokes the compiled CLI entrypoint (`apps/cli/dist/bin.js`) in real child processes.

---

## 4. Container Isolation, Readiness & Cleanup

1. **Dynamic loopback binding:** Each `startDisposableQuickstart()` call binds Docker port `8000` to an ephemeral `127.0.0.1:<port>` loopback port with a unique container name (`reseed-qs-<label>-<hex>`).
2. **Bounded readiness polling:** `waitForReady()` polls `StellarRpcClient.verifyReady()` (`getHealth` + `getNetwork` passphrase verification against `Networks.STANDALONE`) and `getLatestLedger()` every `1_000ms` with a `120_000ms` timeout (no blind static startup sleeps).
3. **Guaranteed teardown:** `afterAll` calls `docker rm -f` on every tracked container and deletes all temporary workspaces even when assertions fail or time out.
4. **Destructive test safety:** Quickstart is the **only** network used for container resets. Testnet and Futurenet are never targeted by destructive reset tests, and mainnet is refused everywhere.

---

## 5. E2E Scenarios Covered

1. **Scenario 1 — Initial Setup & Phase 1 Limits:**
   - Validates and plans a Friendbot manifest offline (`reseed validate`, `reseed plan`), observes initial `missing` accounts via `reseed verify`, previews `reseed seed --dry-run`, executes live Friendbot funding with Quickstart HTTP `502`/`503` warmup handling, verifies ledger accounts via `StellarRpcClient.getAccountEntry`, and verifies unsigned `TransactionEnvelope` generation + `UNSUPPORTED_EXECUTION` (exit `7`) on multi-layer classic/SAC manifests.
2. **Scenario 2 — Idempotency:**
   - Repeats `reseed seed` on already-funded accounts, asserting `friendbotExecutions: []`, exit `0`, and identical pre/post ledger account entries.
3. **Scenarios 3 & 4 — Quickstart Reset Detection & Deterministic Recovery:**
   - Advances Container 1 to `ledgerSequence >= 20`, atomically writes a baseline checkpoint (`--write-checkpoint`), destroys Container 1, and starts fresh genesis Container 2.
   - Verifies `reseed verify --checkpoint baseline.json --write-checkpoint baseline.json` returns `RESET_DETECTED` (`6`), emits `CHECKPOINT_WRITE_SKIPPED`, leaves the existing baseline checkpoint file byte-for-byte intact, and confirms `reseed seed --checkpoint` aborts safely (`exit 6`).
   - Reconciles and re-seeds Container 2 cleanly (`reseed seed --write-checkpoint recovered.json`), proving deterministic `G...` addresses survive a full ledger wipe and re-verification returns `not_detected` (`exit 0`).
4. **Scenario 5 — Failure & Secret Redaction Safety:**
   - Tests unreachable RPC (`exit 4`), unreachable Friendbot (`exit 4`), malformed checkpoint JSON (`exit 4`), skipping `--write-checkpoint` on unverifiable `payments[]` (`exit 5` + `CHECKPOINT_WRITE_SKIPPED`), inconclusive lag-regression classification (`SEQUENCE_REGRESSION_POSSIBLE_LAG`), and secret redaction across human (`stderr`) and `--json` (`stdout`) output.
5. **Scenario 6 — Payment Recovery Across a Real Reset (ADR-0007 D5/D6.4):**
   - Executes a real native payment on disposable Quickstart with a scenario-dedicated evidence store (`--allow-payments`), using the established re-invocation recovery loop if the first observation is still pending. Discharge is asserted from reloaded validated evidence: the payment step remains canonically `unknown`, `ledgerConverged` stays `false`, and the checkpoint promotes only via the D6.4 gate.
   - Destroys the container and launches a fresh genesis container. Without `--accept-reset`, the payment apply aborts with `RESET_DETECTED` (exit `6`), no Friendbot funding or submission occurs, and both checkpoint and evidence bytes are unchanged.
   - With explicit `--accept-reset` (same checkpoint path for `--checkpoint` and `--write-checkpoint`, same evidence-store path), the prior successful payment is recognized by exact identity from recorded lineage and is **not** resubmitted (durable evidence still holds exactly one payment attempt with the original `attemptId`/`txHash`); non-payment accounts are Friendbot-funded on the new chain, and the promoted checkpoint provably belongs to the new chain (sequence at least the pre-invocation genesis observation, different ledger ID, follow-up `verify` → `not_detected`).
   - Post-recovery idempotency: a repeat payment apply performs no Friendbot executions and no submission, with deployer sequence and recipient balance unchanged. (`verify` still cannot discharge payments — it does not use the executor evidence store — so the payment manifest itself remains unsuitable for standalone verification.)
   - Negative leg: the scenario evidence store is rewritten with a coherent, validator-approved `ambiguous` payment attempt (never-submitted hash, confirmed `NOT_FOUND` via RPC); the recovery invocation halts read-only with exit `4`, submits nothing, and leaves checkpoint bytes SHA-256-identical with no temp files. Original evidence bytes are restored in `finally`.

### [Signer convergence](../test/e2e/quickstart-signer-convergence.e2e.ts)

Checks atomic signer, threshold, domain and inflation destination changes. After disabling the master and using the co-signer, the suite tries to remove that last signer while lowering the high threshold to zero. It checks exit 5, `SIGNER_LOCKOUT_RISK`, no signature or submission and an unchanged RPC account entry. It then restores the master, removes the co-signer and authorizes a new domain change with the master alone. Re-applying the same manifest and evidence store leaves the account sequence unchanged.

### [Issuer and trustline flags](../test/e2e/quickstart-bump-trustline-flags.e2e.ts)

The [#179](https://github.com/reseed-labs/reseed/issues/179) regression cases use seven separate Quickstart issuers. [Stellar's Set Options result table](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options) requires revocability in the resulting flags when enabling clawback. A fresh issuer can set both flags in one operation.

| Initial issuer flags | Requested flags | Expected mask |
|---|---|---|
| None | `required` alone | 1 |
| None | `required` and `revocable` in either order | 3 |
| None | `clawbackEnabled` and `revocable` in either order | 10 |
| `revocable` | `required` and `revocable` | 3 |
| `revocable` | `clawbackEnabled` and `revocable` | 10 |

Each case checks one recorded `setOptions` operation, a successful RPC result for its hash, the exact mask, and one source sequence increment. Repeating the same manifest with the same evidence file must leave both the account and the evidence unchanged. A separate scenario still tests trustline creation before issuer authorization.

An eighth issuer exercises `INVALID_RESULTING_ACCOUNT_FLAGS`. The CLI refuses to enable clawback alone on a fresh account and to clear revocability alone when both flags are enabled. Each refusal leaves the account unchanged. Clearing both flags together succeeds.

---

## 6. CI Workflows

- **[.github/workflows/ci.yml](../.github/workflows/ci.yml):** Runs on every `push` to `main` and every `pull_request` (`Typecheck, Lint, Build, and Test` -> `npm run check`, Docker-free).
- **[.github/workflows/e2e-quickstart.yml](../.github/workflows/e2e-quickstart.yml):** Dedicated `Disposable Quickstart E2E` job (`timeout-minutes: 36`) running on `ubuntu-latest`. The stub checks, E2E suite and live walkthrough have limits of 1, 20 and 6 minutes, leaving nine minutes for setup, image pull and cleanup.
  1. Checks out the repository, sets up Node `24.13.0`, runs the offline shell tests, prepares and verifies the Fetch SDK, then runs `npm ci --ignore-scripts`, `npm audit --audit-level=high` and `npm run build`.
  2. Pulls pinned `$RESEED_E2E_QUICKSTART_IMAGE`.
  3. Executes `npm run test:e2e` (`timeout-minutes: 20`).
  4. Runs the [README walkthrough](#readme-quick-start-check) on a fresh disposable network with a six-minute timeout.
  5. Runs `if: always()` cleanup removing any lingering `reseed-qs-*` Docker containers.
