# Reseed CLI Usage Guide

Reference for the `@reseed/cli` (`reseed`) command-line tool implemented in [apps/cli](../apps/cli). All CLI operations wrap `@reseed/core` and `@reseed/stellar`, enforce strict mainnet refusal, use Stellar RPC + Friendbot only (zero Horizon), and never directly import `@stellar/stellar-sdk`.

---

## 1. Prerequisites & Setup

- **Node.js:** `>= 22.12.0`
- **Install & build:**

```bash
npm ci
npm run build
```

After building, run the compiled CLI entrypoint via:

```bash
node apps/cli/dist/bin.js <command> [options] <manifest.json>
```

---

## 2. Commands & Flags

General syntax:

```bash
reseed <command> [options] <manifest.json>
reseed <command> --manifest <manifest.json> [options]
```

Pass `--help` (`-h`) for usage help or `--version` (`-v`) to print `0.1.0`.

### Flag Matrix

| Flag | Commands | Description |
|---|---|---|
| `-m, --manifest <path>` | All (`validate`, `plan`, `apply`, `seed`, `verify`) | Manifest JSON path (alternative to single positional `<manifest.json>`; specifying conflicting paths fails with exit `2`). |
| `--json` | All | Emits deterministic machine-readable JSON output to `stdout` (including on errors). |
| `--rpc-url <url>` | `plan` (with `--checkpoint`), `apply`, `seed`, `verify` | Overrides the default Stellar RPC URL (`http://localhost:8000/rpc`, `https://soroban-testnet.stellar.org`, `https://rpc-futurenet.stellar.org`). Redacted in output. |
| `--friendbot-url <url>` | `apply`, `seed` | Overrides the Friendbot faucet URL (`http://localhost:8000/friendbot`, `https://friendbot.stellar.org/`, `https://friendbot-futurenet.stellar.org/`). Redacted in output. |
| `--checkpoint <path>` | `plan`, `apply`, `seed`, `verify` | Path to a prior `LedgerCheckpoint` JSON file for reset detection. |
| `--write-checkpoint <path>` | `apply`, `seed`, `verify` | Atomically saves the observed non-sensitive `LedgerCheckpoint` JSON after clean verification/seeding. |
| `--dry-run` | `apply`, `seed` | Reconciles and builds unsigned Base64 `TransactionEnvelope` XDRs without calling Friendbot or writing files. |
| `--allow-payments` | `apply`, `seed` | Explicitly authorizes payment execution (ADR-0007 D3.1). Without it, payment steps are blocked by scheduler policy and never prepared or submitted (exit `5`). |
| `--evidence-store <path>` | `apply`, `seed` | Durable executor evidence-store file. **Required for live execution** (exit `2` if absent); no implicit default. The parent directory must already exist; a missing file is valid first-run empty history. Corrupt, inaccessible, or locked stores fail closed (exit `4`) before any mutation. |

Incompatible flags (for example `--dry-run` on `validate`/`verify`, or `--rpc-url` without `--checkpoint` on `plan`) fail immediately with exit `2` (`USAGE_ERROR`).

---

## 3. Command Reference & Examples

### 3.1 `reseed validate`

Performs offline JSON parsing, schema validation, mainnet refusal, and cross-resource reference resolution without touching environment secrets or RPC.

```bash
node apps/cli/dist/bin.js validate manifest.json
node apps/cli/dist/bin.js validate --manifest manifest.json --json
```

### 3.2 `reseed plan`

Builds the deterministic dependency DAG (`steps` and `waveCount`). Runs completely offline unless `--checkpoint <path>` is passed to check live RPC network reset continuity via `inspectNetworkForReset`.

```bash
node apps/cli/dist/bin.js plan manifest.json --json
node apps/cli/dist/bin.js plan manifest.json --checkpoint baseline.json --rpc-url http://127.0.0.1:18000/rpc --json
```

### 3.3 `reseed verify`

Reconciles the manifest against live Stellar RPC ledger entries (`getAccountEntry`, `getTrustlineEntry`, `getContractDataEntry`) and optionally evaluates reset continuity against `--checkpoint <path>`. Never signs or submits transactions.

```bash
node apps/cli/dist/bin.js verify manifest.json --rpc-url http://127.0.0.1:18000/rpc --json
node apps/cli/dist/bin.js verify manifest.json \
  --rpc-url http://127.0.0.1:18000/rpc \
  --checkpoint baseline.json \
  --write-checkpoint baseline.json \
  --json
```

**Conservative verification rules:**
- Missing `env` root seeds (`MISSING_ROOT_SEED`), RPC failures (`RPC_OBSERVATION_FAILED`), `account.options.inflationDest` (`UNOBSERVABLE_INFLATION_DEST`), and `payments[]` (`PAYMENT_UNVERIFIABLE`) are always classified as `unknown`, never silently treated as `present` or `missing`.
- If `missing > 0`, `drifted > 0`, or `unknown > 0` (including manifests containing `payments[]`), `verify` exits non-zero (`5`, `RECONCILIATION_MISMATCH`).
- `--write-checkpoint` skips writing (`CHECKPOINT_WRITE_SKIPPED`) whenever RPC observations failed, root seeds were unavailable, any step is `unknown`, or reset status is `conflicting_history_detected`, `suspected_reset`, or `inconclusive`.

### 3.4 `reseed apply` / `reseed seed` (deprecated alias)

`reseed apply` is the canonical execution command. `reseed seed` is a deprecated alias delegating to the exact same pipeline, flags, safety guards, and exit codes; every `seed` invocation (JSON and human output, including early errors) carries a `SEED_DEPRECATED` warning diagnostic recommending `reseed apply`. `--accept-reset` is not implemented in this slice: the flag is unknown to both commands (exit `2`), and reset detection keeps its safe-abort default behavior.

1. Validates, resolves references, builds the DAG plan, and reconciles against live Stellar RPC.
2. Aborts safely with exit `6` (`RESET_DETECTED`) on `conflicting_history_detected` or `suspected_reset`, and exit `4` (`RPC_OR_IO_ERROR`) on RPC or root-seed failures.
3. In `--dry-run` mode, calls `@reseed/stellar` transaction builders to generate unsigned, unsubmitted Base64 `TransactionEnvelope` XDRs (`signed: false`, `submitted: false`) for pending non-Friendbot actions (`createAccount`, `setOptions`, `changeTrust`, `deploySac`):
   - Precursor-blocked builds (`SourceAccountNotFoundError` when an upstream `fund`/`create` step is still pending) are recorded cleanly as `status: "deferred"`.
   - Validation, RPC, or unexpected builder failures are recorded as `status: "failed"`, emit `UNSIGNED_TX_BUILD_FAILED`, and exit non-zero (`3` or `4`).
4. **In `--dry-run` mode:** Never executes Friendbot HTTP calls and never writes checkpoint files. Exits `0` only if there are no reset conflicts, RPC/seed errors, builder failures, `unknown` resources, or unactionable non-asset `missing`/`drifted` resources (`action === "none"`).
5. **In live mode** (requires `--evidence-store <path>`; exit `2` before any funding if absent):
   - Executes `FriendbotClient.fundAccount` for each `missing` account with `funding.method === "friendbot"` (automatically handling Quickstart HTTP `502`/`503` warmup retries).
   - Verifies both `FriendbotFundingResult.accountId` and post-funding on-ledger `AccountEntry.accountId` via RPC `getAccountEntry`. **Every** Friendbot operation must reach `funded_and_verified`; any `failed`/`funded_unverified` result halts before execution composition (exit `4`).
   - Re-reconciles ledger state cleanly and re-applies the reset/RPC/seed/blocking gates to the refreshed report. Payment steps reconciling `unknown` (balance-unverifiable by design) pass this gate to scheduler policy; unknown non-payment steps and unactionable `missing`/`drifted` steps still block.
   - Executes scheduled steps sequentially through the executor composition (sign in memory, persist intent, submit exactly once, observe once when needed, halt on the first non-success). Payment steps additionally require `--allow-payments`; SAC deployment and multi-request steps halt as unsupported (exit `7`).
   - Re-verifies against live RPC after execution and reloads validated evidence. Exit `0` means every scheduled step succeeded with terminal evidence, non-payment resources verify `present`, and every payment has exact terminal-success evidence for its current identity — it does **not** mean universal ledger convergence: payment steps remain canonically `unknown`, and `ledgerConverged` stays `false` for payment manifests. `--write-checkpoint` therefore never writes for payment manifests (`CHECKPOINT_WRITE_SKIPPED`); checkpoint promotion/discharge is a separate, later unit (ADR-0007 D5.5/D6.4).
   - **Friendbot evidence boundary:** Friendbot funding transactions are submitted by the Friendbot service, not by Reseed; the API returns no source account or sequence, so funding is **not** recorded as executor attempt evidence (no records are fabricated). Any returned `transactionHash`/`ledger` is surfaced in `friendbotExecutions`, and ledger usability is proven by the post-funding `getAccountEntry` verification. Durable Friendbot funding evidence remains an open ADR-0007 D3.4 gap.

```bash
# Dry-run unsigned preview
node apps/cli/dist/bin.js apply manifest.json --dry-run --rpc-url http://127.0.0.1:18000/rpc --json

# Live execution (evidence store required; payments need --allow-payments)
node apps/cli/dist/bin.js apply manifest.json \
  --evidence-store ./evidence.json \
  --rpc-url http://127.0.0.1:18000/rpc \
  --friendbot-url http://127.0.0.1:18000/friendbot \
  --write-checkpoint baseline.json \
  --json
```

---

## 4. Output Formats

- **Human-readable (default):** Writes normal reports to `stdout` and errors/failure diagnostics to `stderr`.
- **`--json`:** Always writes structured JSON to `stdout` (even on non-zero exit codes) containing `ok`, `command`, `exitCode`, redacted `rpcUrl`, `summary`, `steps`, `diagnostics`, and optional `unsignedTransactions`, `friendbotExecutions`, `currentCheckpoint`, `resetDetection`, `checkpointWrittenTo`, or `error`.

---

## 5. Stable Exit Codes

| Code | Constant | Meaning |
|---|---|---|
| `0` | `SUCCESS` | Validation, plan, clean dry-run, converged verification, or converged Friendbot seed succeeded. |
| `1` | `INTERNAL_ERROR` | Unexpected internal error (sanitized). |
| `2` | `USAGE_ERROR` | Invalid CLI syntax, unknown command/flag, incompatible flag combination, or missing manifest path. |
| `3` | `VALIDATION_ERROR` | Invalid manifest JSON syntax, schema error, mainnet refusal, reference error, DAG cycle/prerequisite error, or unsigned builder `VALIDATION_ERROR`. |
| `4` | `RPC_OR_IO_ERROR` | Manifest/checkpoint file I/O failure, invalid checkpoint JSON/schema, RPC or Friendbot failure, network mismatch, missing/invalid `env` root seed, or builder `RPC_ERROR`. |
| `5` | `RECONCILIATION_MISMATCH` | `verify` (or `apply`/`seed`) encountered `missing`, `drifted`, or `unknown` resources (including `PAYMENT_UNVERIFIABLE` and unactionable external accounts). |
| `6` | `RESET_DETECTED` | `conflicting_history_detected` or `suspected_reset` detected against `--checkpoint`. |
| `7` | `UNSUPPORTED_EXECUTION` | A scheduled step requires an operation the executor does not support (SAC deployment, multi-request steps). |

---

## 6. Atomic Checkpoints & Reset Detection

- **Atomic writes:** `writeCheckpointJsonFile` refuses directory/symlink targets, creates an exclusive `0600` temp file in the destination directory, flushes (`fsync`), atomically `rename()`s onto the target path, and deletes temp files on failure.
- **Reset states ([reset-detector.ts](../packages/core/src/reset-detector.ts)):**
  - `conflicting_history_detected`: same `(network, passphrase)` and sequence, but `ledgerId` changed (`LEDGER_HASH_DIVERGENCE`).
  - `suspected_reset`: sequence regressed while `closeTime` moved forward (`SEQUENCE_REGRESSION_FORWARD_TIME`) — strong indicator, not absolute proof.
  - `not_detected`: identical `(sequence, id)` checkpoint or normal forward sequence progression.
  - `inconclusive`: missing baseline, network mismatch, sequence regression without forward `closeTime` (possible RPC replica lag), non-monotonic `closeTime`, or failed essential RPC calls (`RPC_OBSERVATION_INCOMPLETE`). Missing accounts/contracts alone never trigger a reset (`MISSING_RESOURCES_NOT_PROOF`).

---

## 7. Security & Troubleshooting

- **Secret redaction:** Both human and JSON output pass through `sanitizeCliText` / `sanitizeCliOutput`, stripping `RESEED_TEST_SEED` values, Stellar `S...` strings, Bearer tokens, URL userinfo credentials, and URL query strings/fragments.
- **Common exit codes when starting out:**
  - **Exit `4` with `MISSING_ROOT_SEED`:** Export your manifest's declared `seed.envVar` (for example `export RESEED_TEST_SEED="..."` with >= 16 UTF-8 bytes, never an `S...` key) before `verify` or `seed`.
  - **Exit `4` on `getHealth` / `getLatestLedger` / unreachable RPC:** Ensure Quickstart/RPC is running (`--rpc-url` uses HTTP only for loopback `quickstart`, HTTPS required for `testnet` / `futurenet`).
  - **Exit `7` (`UNSUPPORTED_OPERATION` / `MULTI_REQUEST_STEP`):** Expected in live `apply`/`seed` when a scheduled step needs SAC deployment or maps to multiple transactions; supported steps before it may already have executed and been recorded in the evidence store. In `--dry-run`, inspect `unsignedTransactions[].transactions[].transactionXdr` for the generated unsigned Base64 envelopes.
