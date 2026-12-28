# Reseed CLI Usage Guide

Reference for the `@reseed-labs/cli` (`reseed`) command-line tool implemented in [apps/cli](../apps/cli). All CLI operations wrap `@reseed-labs/core` and `@reseed-labs/stellar`, enforce strict mainnet refusal, use Stellar RPC + Friendbot only (zero Horizon), and never directly import `@stellar/stellar-sdk`.

---

## 1. Prerequisites & Setup

- **Node.js** 22.13.0 or newer for development, 22.12.0 or newer for packaged use
- **Install & build:**

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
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

Pass `--help` (`-h`) for usage help or `--version` (`-v`) to print the installed CLI version. Both use plain text even with `--json`. The [project tools](#project-tooling) and [evidence commands](#recovery-and-evidence) include forms that take no manifest.

### Flag Matrix

| Flag | Commands | Description |
|---|---|---|
| `-m, --manifest <path>` | `validate`, `resolve`, `export`, `plan`, `diff`, `apply`, `seed`, `verify`, `status` | Manifest JSON path (alternative to single positional `<manifest.json>`; specifying conflicting paths fails with exit `2`). |
| `--json` | All commands | Emits machine-readable JSON to standard output. Live timing and ledger fields vary. |
| `--profile <name>` | Manifest commands | Select a project profile explicitly. |
| `--compare <path>` | `plan`, `diff` | Compare against a standalone manifest on the same network. Optional for `plan`. |
| `--compare-profile <name>` | `diff` | Compare a second profile in the same project. Choose exactly one comparison target for `diff`. |
| `--report <path>` | `apply`, `seed` | Write a new structured report. |
| `--network <name>` | `init`, `doctor`, `inspect`, `recover` | Select an approved development network. |
| `--template <name>` | `init` | Select a [fixture template](#guided-fixtures) without prompting. |
| `--interactive` | `init` | Choose a fixture template in a terminal. Use `--template` for automated or JSON output. |
| `--export` | `inspect` | Include public evidence with `--json`. |
| `--migrate`, `--resolve` | `recover` | Upgrade local evidence or look up its transactions over RPC. Choose exactly one of these modes or `--dry-run`. |
| `--rpc-url <url>` | `plan` and `diff` with `--checkpoint`, `apply`, `seed`, `verify`, `status`, network `doctor`, `recover --resolve` | Overrides the default Stellar RPC URL (`http://localhost:8000/rpc`, `https://soroban-testnet.stellar.org`, `https://rpc-futurenet.stellar.org`). Redacted in output. |
| `--friendbot-url <url>` | `apply`, `seed` | Overrides the Friendbot faucet URL (`http://localhost:8000/friendbot`, `https://friendbot.stellar.org/`, `https://friendbot-futurenet.stellar.org/`). Redacted in output. |
| `--checkpoint <path>` | `plan`, `diff`, `apply`, `seed`, `verify`, `status` | Path to a prior `LedgerCheckpoint` JSON file for reset detection. |
| `--write-checkpoint <path>` | `apply`, `seed`, `verify` | Atomically saves the observed non-sensitive `LedgerCheckpoint` JSON after clean verification/seeding. |
| `--dry-run` | `apply`, `seed`, `recover` | Recovery previews evidence. For fixture execution, reconciles and builds unsigned Base64 `TransactionEnvelope` XDRs without funding, signing, submission or checkpoint promotion. An explicitly requested report is still written. |
| `--allow-payments` | `apply`, `seed` | Explicitly authorizes payment execution (ADR-0007 D3.1). Without it, payment steps are blocked by scheduler policy and never prepared or submitted (exit `5`). |
| `--accept-reset` | `apply`, `seed` (live only) | Explicitly accept a detected network reset (`conflicting_history_detected` or `suspected_reset` against `--checkpoint`) and recover against live RPC state (ADR-0007 D5.2). Requires `--checkpoint <path>`; cannot be combined with `--dry-run`; rejected (exit `2`) for `validate`, `plan`, and `verify`. Never converts an `inconclusive` reset result into an accepted reset. |
| `--evidence-store <path>` | `apply`, `seed`, `status`, `verify`, `inspect`, `recover` | Durable executor evidence-store file. **Required for live execution** (exit `2` if absent); no implicit default. The parent directory must already exist; a missing file is valid first-run empty history. Corrupt, inaccessible, or locked stores fail closed (exit `4`) before any mutation. |

Incompatible flags (for example `--dry-run` on `validate`/`verify`, or `--rpc-url` without `--checkpoint` on `plan`) fail immediately with exit `2` (`USAGE_ERROR`).

**Windows / cross-platform path notes:** In PowerShell and CMD, wrap paths that contain spaces in quotes (for example `--manifest "C:\my fixtures\manifest.json"`). Pass file paths, not directories, to `--manifest`, `--checkpoint`, `--write-checkpoint`, and `--evidence-store`; on Windows the filesystem accepts both `\` and `/` separators. `--checkpoint` names an existing baseline checkpoint file, while `--write-checkpoint` names the file promoted only after a clean run — both are plain file paths on every platform.

---

## 3. Command Reference & Examples

### 3.1 `reseed validate`

Performs offline JSON parsing, schema validation, mainnet refusal, and cross-resource reference resolution without touching environment secrets or RPC.

Both manifest versions are supported. Version 2 adds [offers](./manifest-specification.md#413-offers-v2-only), clawbacks, sponsorship windows, revocations and liquidity pools. Validation checks references offline. It cannot establish live authorization.

```bash
node apps/cli/dist/bin.js validate manifest.json
node apps/cli/dist/bin.js validate --manifest manifest.json --json
node apps/cli/dist/bin.js validate examples/manifests/valid-offers.json --json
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
- `--write-checkpoint` skips writing (`CHECKPOINT_WRITE_SKIPPED`) whenever RPC observations failed, root seeds were unavailable, any step is `unknown`, reconciliation reports `SIGNER_LOCKOUT_RISK` or `INVALID_RESULTING_ACCOUNT_FLAGS`, or reset status is `conflicting_history_detected`, `suspected_reset`, or `inconclusive`.

### 3.4 `reseed apply` / `reseed seed` (deprecated alias)

`reseed apply` is the canonical execution command. `reseed seed` is a deprecated alias delegating to the exact same pipeline, flags, safety guards, and exit codes; every `seed` invocation (JSON and human output, including early errors) carries a `SEED_DEPRECATED` warning diagnostic recommending `reseed apply`.

**Network reset recovery (`--accept-reset`, ADR-0007 D5.2–D5.4):** Reset detection keeps its safe-abort default: without `--accept-reset`, a `conflicting_history_detected` or `suspected_reset` result against `--checkpoint <path>` aborts `apply`/`seed` with exit `6` before any Friendbot funding, signing, or transaction submission, and the checkpoint file is left unchanged. Passing `--accept-reset` (live `apply`/`seed` only; requires `--checkpoint`; incompatible with `--dry-run`) is the explicit operator opt-in to proceed: the initial live reconciliation's blocking reset status is bypassed at the initial gate, the post-Friendbot Gate F check, and the post-execution exit-code calculation — and nowhere else. Recovery then executes against *actual live RPC state* (partially pre-funded resources are discovered by reconciliation, never assumed empty), emits a `RESET_ACCEPTED` warning diagnostic carrying only the reset status and reason code, includes the additive `resetAccepted: true` JSON field, and preserves the original reset-detection evidence in the output. Every other gate (RPC/seed errors, evidence-store preflight before funding, Friendbot verification, blocking unresolved resources, unresolved attempts, non-payment convergence) applies exactly as without the flag. An `inconclusive` reset result is **never** an accepted reset: the flag does not bypass it for checkpoint promotion, current execution behavior for `inconclusive` is unchanged, and RPC observation failures continue to abort through the existing RPC-error gate (exit `4`). `not_detected` + `--accept-reset` is a normal run with no `RESET_ACCEPTED` diagnostic.

`--accept-reset` by itself never writes a checkpoint. `--checkpoint <path>` (input: the prior baseline used for reset detection) and `--write-checkpoint <path>` (output: promoted only after successful execution and fresh post-execution verification) are separate roles and may name the same or different files; the original checkpoint bytes are not deleted, truncated, or modified before the final atomic rename. Reuse the **same `--evidence-store` path** across reset recovery so prior transaction lineage is preserved and previously recorded payments/attempts are never silently re-executed. Payment-manifest checkpoint promotion follows ADR-0007 D6.4 (below): payments stay canonically `unknown`, and promotion additionally requires exact terminal-success evidence for every current payment identity.

1. Validates, resolves references, builds the DAG plan, and reconciles against live Stellar RPC.
2. Aborts safely with exit `6` (`RESET_DETECTED`) on `conflicting_history_detected` or `suspected_reset` — unless live `--accept-reset` explicitly accepts that detected reset (see above) — and exit `4` (`RPC_OR_IO_ERROR`) on RPC or root-seed failures.
3. In `--dry-run` mode, calls `@reseed-labs/stellar` transaction builders to generate unsigned, unsubmitted Base64 `TransactionEnvelope` XDRs (`signed: false`, `submitted: false`) for pending non-Friendbot actions (`createAccount`, `setOptions`, `changeTrust`, `manageData`, `createClaimableBalance`, `claimClaimableBalance`, `deploySac`):
   - Precursor-blocked builds (`SourceAccountNotFoundError` when an upstream `fund`/`create` step is still pending) are recorded cleanly as `status: "deferred"`.
   - Validation, RPC, or unexpected builder failures are recorded as `status: "failed"`, emit `UNSIGNED_TX_BUILD_FAILED`, and exit non-zero (`3` or `4`).
4. **In `--dry-run` mode:** Never executes Friendbot HTTP calls and never writes checkpoint files. Exits `0` only if there are no reset conflicts, RPC/seed errors, builder failures, `unknown` resources, or unactionable non-asset `missing`/`drifted` resources (`action === "none"`).
5. **In live mode** (requires `--evidence-store <path>`; exit `2` before any funding if absent):
   - Executes `FriendbotClient.fundAccount` for each `missing` account with `funding.method === "friendbot"` (automatically handling Quickstart HTTP `502`/`503` warmup retries).
   - Verifies both `FriendbotFundingResult.accountId` and post-funding on-ledger `AccountEntry.accountId` via RPC `getAccountEntry`. **Every** Friendbot operation must reach `funded_and_verified`; any `failed`/`funded_unverified` result halts before execution composition (exit `4`).
   - Re-reconciles ledger state cleanly and re-applies the reset/RPC/seed/blocking gates to the refreshed report (an accepted reset bypasses only the reset-status check). Payment steps reconciling `unknown` (balance-unverifiable by design) pass this gate to scheduler policy; unknown non-payment steps and unactionable `missing`/`drifted` steps still block.
   - Executes scheduled steps sequentially with durable intent before submission and a bounded wait for fresh pending hashes. Supported operations include account creation, atomic option changes, trustlines, data entries, claimable creation and receipt, bump sequence, trustline flags, payments, explicit strict paths, offers, clawbacks, sponsored reserves, revocations, pool share limits, deposits and withdrawals. See [classic operation boundaries](roadmap/audits/phase-9-completion-audit.md).
   - Use `--allow-payments` only after reviewing payments, strict paths, claimable creation, offers, clawbacks, sponsorships, revocations and pool operations. A path transfer can settle with a nonzero CLI exit. Reconciliation stays unknown and path attempts do not discharge ordinary payment checkpoints. Inspect the transaction before taking further action. SAC deployment and steps requiring several transactions stop with exit 7. Earlier work may already have succeeded.
   - Re-verifies against live RPC after execution and reloads validated evidence. Exit `0` means every scheduled step succeeded with terminal evidence, non-payment resources verify `present`, and every payment has exact terminal-success evidence for its current identity — it does **not** mean universal ledger convergence: payment steps remain canonically `unknown`, and `ledgerConverged` stays `false` for payment manifests.
   - **Checkpoint promotion with payments (ADR-0007 D6.4):** `--write-checkpoint` promotes only when *all* of the following hold: exit `0`; a fresh post-execution report with a current checkpoint exists; no RPC/root-seed errors; no unaccepted blocking reset and reset status not `inconclusive`; every non-payment step verifies `present` and every payment step remains canonically `unknown`; `evaluatePaymentDischarge()` over the reloaded validated evidence reports `applicable === true` and `discharged === true` (terminal success — stage/outcome/`getStatus`/`resultCode` agreeing, exact logical intent + occurrence + payload fingerprint — for *every* payment step, from this run or prior recorded lineage in the same evidence store); and no unresolved attempts remain. Discharge affects checkpoint eligibility only: it never rewrites a payment's reconciliation status and never makes `ledgerConverged` true. Any failed condition preserves the existing checkpoint bytes exactly and emits `CHECKPOINT_WRITE_SKIPPED` naming the actual failed condition. Reuse the same `--evidence-store` path across runs/reset recovery so prior lineage is recognized and previously succeeded payments are never resubmitted. `verify` cannot discharge payments (it does not use the executor evidence store), so payment manifests always exit non-zero under `verify` and never promote there. For non-payment manifests the same gate applies with the discharge conditions vacuous (zero `unknown` steps required).
   - **Friendbot evidence.** The funding journal records intent before the external request. An account read proves existence only. A faucet request has no locally signed executor transaction.

**Issuer flags.** If the combined changes would leave clawback enabled without revocability, reconciliation reports `INVALID_RESULTING_ACCOUNT_FLAGS`. For an existing account, `verify`, dry-run and live `apply` exit 5 after other prerequisites pass. The step has no update, signature, send or attempt record. A later safety failure on a fresh read stops the build or submission with exit 4. Reseed never adds revocability implicitly.

**Changing signers.** For an existing account, `verify`, `apply --dry-run` and live `apply` return exit 5 on a reconciliation `SIGNER_LOCKOUT_RISK` after other prerequisites pass. Even at zero thresholds, the account must retain positive signing weight. The blocked step produces no unsigned preview, signature, submission or attempt record. The prior checkpoint stays intact. Reseed cannot restore an account that already has no signing weight.

Preview and preparation read the source again. An unsafe or already converged change stops the build. A missing account with pending funding or creation defers preview. If the account sequence, signers, thresholds, flags, domain or inflation destination change after signing, live execution blocks the prepared transaction before recording intent or sending it. These later failures normally return exit 4. The JSON result can show `signed: true` and `submitted: false` for a single blocked step.

Before retiring a signer, verify that the replacement can authorize a new transaction. On a stale-state refusal, check the current account with `verify` and preview again. Keep the same evidence store for the same intent. Avoid concurrent changes because the ledger can advance after the [final authorization read](adr/0010-signer-convergence.md).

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
- **`--json`** writes a result object to `stdout` for command successes and handled errors. Read `ok` and `exitCode` first. Errors can occur before a command is selected, so `command` can be absent. Use `error.code` when present and check `diagnostics` for other failures.

Fields vary by command. For example, `doctor` returns `checks`, while a successful `plan` includes `steps`, `waveCount` and `preview`. A comparison adds `comparison`. Live commands can include a redacted `rpcUrl`, reconciliation `summary`, `currentCheckpoint` and `resetDetection`. Only read fields applicable to the selected command and outcome.

---

## 5. Stable Exit Codes

| Code | Constant | Meaning |
|---|---|---|
| `0` | `SUCCESS` | Validation, plan, clean dry-run, converged verification, or converged Friendbot seed succeeded. |
| `1` | `INTERNAL_ERROR` | Unexpected internal error (sanitized). |
| `2` | `USAGE_ERROR` | Invalid CLI syntax, unknown command/flag, incompatible flag combination, or missing manifest path. |
| `3` | `VALIDATION_ERROR` | Invalid manifest JSON syntax, schema error, mainnet refusal, reference error, unsupported plan resource, DAG cycle/prerequisite error, or unsigned builder `VALIDATION_ERROR`. |
| `4` | `RPC_OR_IO_ERROR` | Manifest/checkpoint file I/O failure, invalid checkpoint JSON/schema, RPC or Friendbot failure, network mismatch, missing/invalid `env` root seed, or builder `RPC_ERROR`. |
| `5` | `RECONCILIATION_MISMATCH` | `verify` (or `apply`/`seed`) encountered `missing`, `drifted`, or `unknown` resources (including `PAYMENT_UNVERIFIABLE` and unactionable external accounts). |
| `6` | `RESET_DETECTED` | `conflicting_history_detected` or `suspected_reset` detected against `--checkpoint`. |
| `7` | `UNSUPPORTED_EXECUTION` | A scheduled step requires an operation the executor does not support (SAC deployment, multi-request steps). |

---

## 6. Atomic Checkpoints & Reset Detection

- **Atomic writes:** `writeCheckpointJsonFile` refuses directory/symlink targets, creates an exclusive `0600` temp file in the destination directory, flushes (`fsync`), atomically `rename()`s onto the target path, and deletes temp files on failure. File fsync + atomic rename does **not** by itself guarantee parent-directory metadata durability after power loss (the rename's directory entry may not persist); directory synchronization remains a separate hardening task and is not claimed here. Payment-manifest promotion additionally requires the full ADR-0007 D6.4 discharge gate described in §3.4; `--write-checkpoint` remains explicit in all cases.
- **Reset states ([reset-detector.ts](../packages/core/src/reset-detector.ts)):**
  - `conflicting_history_detected`: same `(network, passphrase)` and sequence, but `ledgerId` changed (`LEDGER_HASH_DIVERGENCE`).
  - `suspected_reset`: sequence regressed while `closeTime` moved forward (`SEQUENCE_REGRESSION_FORWARD_TIME`) — strong indicator, not absolute proof.
  - `not_detected`: identical `(sequence, id)` checkpoint or normal forward sequence progression.
  - `inconclusive`: missing baseline, network mismatch, sequence regression without forward `closeTime` (possible RPC replica lag), non-monotonic `closeTime`, or failed essential RPC calls (`RPC_OBSERVATION_INCOMPLETE`). Missing accounts/contracts alone never trigger a reset (`MISSING_RESOURCES_NOT_PROOF`).
  - Only `conflicting_history_detected` and `suspected_reset` can be accepted via `--accept-reset` (live `apply`/`seed` with `--checkpoint`); `inconclusive` is never converted into an accepted reset and continues to block checkpoint promotion. The prior checkpoint file stays byte-for-byte intact until a fully verified run atomically promotes its replacement via `--write-checkpoint`.

---

## 7. Security & Troubleshooting

- **Secret redaction:** Both human and JSON output pass through `sanitizeCliText` / `sanitizeCliOutput`, stripping `RESEED_TEST_SEED` values, Stellar `S...` strings, Bearer tokens, URL userinfo credentials, and URL query strings/fragments.
- **Common exit codes when starting out:**
  - **Exit `4` with `MISSING_ROOT_SEED`:** Export your manifest's declared `seed.envVar` (for example `export RESEED_TEST_SEED="..."` with >= 16 UTF-8 bytes, never an `S...` key) before `verify` or `seed`.
  - **Exit `4` on `getHealth` / `getLatestLedger` / unreachable RPC:** Ensure Quickstart/RPC is running (`--rpc-url` uses HTTP only for loopback `quickstart`, HTTPS required for `testnet` / `futurenet`).
  - **Exit `7` (`UNSUPPORTED_OPERATION` / `MULTI_REQUEST_STEP`):** Expected in live `apply`/`seed` when a scheduled step needs SAC deployment or maps to multiple transactions; supported steps before it may already have executed and been recorded in the evidence store. In `--dry-run`, inspect `unsignedTransactions[].transactions[].transactionXdr` for the generated unsigned Base64 envelopes.

## Offer evidence

For v2 manifests with offers, use the same `--evidence-store <path>` for
`apply` and `verify`. Live offer operations require `--allow-payments`.
The store binds each intent to its transaction result and exact seller/offer ID.
An update or cancellation requires a new offer alias and a previously recorded
standing offer. Replace the original declaration with the targeted change after
creation. If an outcome is pending, rerun `apply` with the same store to
observe it before any further submission. A missing or partially filled offer
cannot be recreated automatically. Retain the evidence store across runs.

## Project profiles

Pass a [project file](../examples/projects/basic/reseed.json) and select a profile explicitly:

```bash
reseed resolve examples/projects/basic/reseed.json --profile local --json
reseed plan examples/projects/basic/reseed.json --profile test
```

`resolve` validates the selected profile offline and prints the resulting manifest. The same selection is available to `validate`, `plan`, `verify` and `apply`. See [ADR-0013](adr/0013-project-profiles.md) for import, overlay and variable rules.

## Waiting for a newly submitted transaction

After a fresh RPC `PENDING` or `DUPLICATE` response, the CLI observes the
same hash. If RPC reports `NOT_FOUND` while that attempt is pending, the
CLI waits one second between reads and starts at most 30 reads within
30 seconds. An in-flight RPC can take longer. Each observation is journaled.
There is no additional send. A failed or unknown result, hash mismatch or
exhausted wait stops execution. Earlier unresolved attempts still get one
read per recovery pass. Retain the evidence file and inspect it before
resuming. RPC history can expire.

## Execution previews

`plan --json` includes a `preview` with step descriptions, dependencies, risk reasons, grouping, funding and transaction upper bounds. Terminal output renders the same information. Plain planning is offline. `apply --dry-run --json` includes the reconciled preview alongside unsigned transactions.

The preview distinguishes intended work from observed state. Payment settlement requires evidence and SAC deployment is unsupported in live execution. Counts exclude Friendbot and may change after reconciliation. An atomic account-options transaction has a ledger-dependent operation count. Funding totals cover declared starting balances only, excluding fees, reserves, liabilities and existing balances. See [ADR-0014](./adr/0014-execution-preview.md).

Use `plan manifest.json --compare other-manifest.json` to compare two validated standalone manifests on the same network. The comparison reports added, removed and changed step identities, dependencies and execution waves. Repeated value-moving intents are reported for review and remain distinct actions. Manifest validation rejects conflicting resource declarations.

Pool comparisons use the resolved pair of reserves even if aliases stay the same. Sponsored creation counts one transaction and three operations (begin, target and end). Its requested starting balance appears separately from reserves. An unsupported SAC deployment is blocked and contributes no executable transaction to the estimate.

The preview includes a partial base-fee estimate for known classic operations. Atomic account options and SAC deployment are excluded when their costs cannot be determined. Actual fees depend on network conditions. See the [Stellar fee documentation](https://developers.stellar.org/docs/learn/fundamentals/fees-resource-limits-metering).

A profile can inherit another profile on the same network with `"extends": "local"`. Child variables and overlays override inherited values. Try `--profile local-dev` with the example project. Cycles, missing parents and network changes are rejected.

## Recovery and evidence

Use the original evidence store for each run. Inspection never submits transactions.

```bash
reseed inspect --network testnet --evidence-store evidence.json --export --json
reseed recover --network testnet --evidence-store evidence.json --dry-run --json
reseed recover --network testnet --evidence-store evidence.json --migrate --json
reseed recover --network testnet --evidence-store evidence.json --resolve --rpc-url "$RPC_URL" --json
```

Choose exactly one recovery mode. `recover --dry-run` only inspects. Use `inspect` for a standalone read. `--migrate` atomically upgrades the local store to v2. `--resolve` queries RPC and records only matching terminal outcomes. It can also confirm the existence of a previously requested Friendbot account. Neither operation submits transactions. The commands return 0 on a successful inspection or update, 2 for invalid arguments, and 4 for file, integrity or RPC errors. An unresolved attempt can remain after a successful inspection. Inspect the report before resuming with `apply` and the same store.

A checksum detects accidental corruption and does not authenticate the store. Keep backups and protect exported public metadata. If RPC retention has expired or evidence is contradictory, investigate manually. Do not delete the journal to force a replay. A confirmed claimable balance that is no longer present is not recreated. Predicate checks use the latest observed ledger close time, which may advance before transaction inclusion. See [ADR-0015](adr/0015-recovery-evidence.md).

## Project tooling

```bash
reseed init my-project --network quickstart
reseed validate my-project/reseed.json --profile default
reseed export my-project/reseed.json --profile default
reseed diff my-project/reseed.json --profile default --compare other-manifest.json
reseed diff examples/projects/basic/reseed.json --profile local --compare-profile local-dev --json
reseed status my-project/reseed.json --profile default --rpc-url "$RPC_URL" --json
reseed doctor
reseed doctor --network quickstart --rpc-url "$RPC_URL" --json
```

| Command | Input and output | Exit behavior |
|---|---|---|
| `init` | A new directory and supported `--network`. Creates a manifest and project file with an explicit `default` profile and an environment seed reference. | 0 on creation, 2 for invalid arguments, 4 for filesystem failure. Existing directories are never overwritten. |
| `diff` | A manifest or selected project profile and exactly one of `--compare <manifest>` or `--compare-profile <name>`. Reports added, removed and changed steps on the same network. | 0 on comparison, 2 for invalid flags, 3 for invalid or incompatible plans, 4 for file errors. |
| `status` | A manifest or selected profile and optional RPC URL. Reads live ledger state and reports step status and reasons. | Uses the same codes as `verify`, including 5 for nonconvergence, 6 for detected reset and 4 for RPC errors. |
| `export` | A manifest or selected profile. Prints the validated resolved manifest; `--json` wraps it in a result object. Inline test seeds are refused. | 0 on success, 2 for invalid flags, 3 for validation errors, 4 for file errors. |
| `doctor` | Checks the Node runtime. With `--network` and `--rpc-url`, also checks RPC network identity. | 0 when checks pass, 2 for invalid arguments, 4 when a check fails. |

Project files require explicit profile selection. Comparisons never submit transactions. `status` is read-only and cannot write a checkpoint. For evidence export, use `inspect --export --json` as described in the recovery section. A failed initialization can leave a partially created directory for inspection.

### Guided fixtures

Run `reseed init demo --network quickstart --interactive` to choose a
template in a terminal. For automation, use
`reseed init demo --network quickstart --template trustline --json`.
The original invocation without either option still generates one account.
The files contain public fixture settings and a test-only environment
variable reference. Edit the manifest for custom limits, amounts and asset
codes, then validate and plan the `default` profile before applying.

| Template | Scenario |
|---|---|
| `account` | Fund one derived test account. |
| `trustline` | Set up an issued asset and a holder trustline. |
| `payment` | Transfer one native unit between two disposable accounts. |
| `authorized-asset` | Require issuer authorization and then authorize the holder. |
| `insufficient-limit` | Demonstrate a deliberate issued payment failure at the holder's trust limit. Use preview first and expect a failed payment if run on a disposable network. |
| `missing-account` | Inspect a deliberately unfunded derived account. Verification should report missing state. |
| `signer-change` | Add a secondary signer while keeping the master signer. |
| `path-payment` | Transfer one native unit using an explicitly declared direct path payment. |
| `reset-recovery` | Use a trustline and data entry to exercise explicit recovery on disposable Quickstart. |

Live payment-family operations still require explicit `--allow-payments`.
Follow the [local tutorial](tutorial-local-fixture.md) for Docker, RPC
and Friendbot readiness, or follow the [Testnet evidence walkthrough](testnet-trustline-evidence.md)
for a reviewed disposable run.

## Execution reports

```bash
reseed apply manifest.json --evidence-store evidence.json --report run-001.json --json
reseed apply manifest.json --dry-run --report preview-001.json --json
```

`--report` creates a new file with owner-only permissions where supported. Existing files and paths that conflict with the manifest, evidence store or checkpoints are refused before execution. The JSON response includes the same `executionReport` object. Human output includes elapsed time and the exit code. Reports are written for failed runs as well. The command retains its normal exit code when report writing succeeds.

The report records elapsed wall duration, network and observed ledger metadata when available, operation statuses, public transaction hashes, funding and recovery observations, and diagnostic codes. It omits raw messages, seeds, endpoints and transaction envelopes. A hash alone does not prove submission or success. See the [report schema](../schemas/execution-report-v1.schema.json).

If writing fails after execution, exit 4 is returned. Inspect the evidence store before resuming. A process interruption can leave a partial report file. Reports can contain public transaction metadata and should be retained with appropriate access controls.
