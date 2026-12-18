# `@reseed/cli`

Command-line interface (`reseed`) for validating manifests, planning deterministic seeding DAGs, reconciling ledger state via Stellar RPC, detecting network resets, and running safe execution operations without directly importing `@stellar/stellar-sdk`.

## Supported Commands

All commands target `quickstart`, `testnet`, and `futurenet` exclusively (mainnet is refused) and never log, print, or persist root seeds or Stellar `S...` secret keys.

### `reseed validate <manifest.json>`

Validates v1 and v2 JSON syntax, schema rules, mainnet refusal, and cross-resource references offline. Version 2 supports [offer declarations](../../docs/manifest-specification.md#413-offers-v2-only) for validation only. A nonempty `offers` list blocks the entire plan with exit `3`.

```bash
reseed validate manifest.json
reseed validate --manifest manifest.json --json
```

### `reseed plan <manifest.json>`

Builds a deterministic dependency-ordered DAG execution plan (waves + dependencies) offline. Passing `--checkpoint <path>` optionally inspects live RPC metadata (`getNetwork`, `getLatestLedger`, `getHealth`) for reset detection.

```bash
reseed plan manifest.json
reseed plan manifest.json --checkpoint baseline.json --rpc-url http://localhost:8000/rpc --json
```

### `reseed verify <manifest.json>`

Reconciles desired manifest resources against live Stellar RPC ledger state (`getAccountEntry`, `getTrustlineEntry`, `getContractDataEntry`), optionally comparing a prior `--checkpoint <path>` and saving an updated non-sensitive checkpoint via `--write-checkpoint <path>`. Never signs or submits transactions.

- Handles RPC failures and missing `env` seeds conservatively (`unknown`, never `missing`).
- Classifies manifest `payments[]` conservatively as `unknown` (`PAYMENT_UNVERIFIABLE`), exiting non-zero until verified transaction-history or idempotency support exists.
- Never overwrites `--write-checkpoint` when a network reset conflict, inconclusive reset check, incomplete RPC observation, or unknown reconciliation state occurs. Writes checkpoints atomically via temporary file + rename.

```bash
reseed verify manifest.json --rpc-url http://localhost:8000/rpc --checkpoint baseline.json --write-checkpoint baseline.json --json
```

### `reseed apply <manifest.json>` (canonical; `reseed seed` is a deprecated alias with identical behavior plus a `SEED_DEPRECATED` warning)

1. Validates, resolves, plans, and reconciles ledger state (aborting cleanly on reset signals or RPC/seed failures).
2. With `--dry-run`, builds unsigned, unsubmitted Base64 `TransactionEnvelope` XDRs (`signed: false`, `submitted: false`) via `@reseed/stellar` for pending non-Friendbot operations, distinguishing legitimate precursor-pending deferrals from explicit builder failures (`UNSIGNED_TX_BUILD_FAILED`). Dry-run never opens the evidence store. Exits `0` only when no blocking unresolved/unknown states, reset signals, RPC/seed errors, or builder failures exist.
3. Without `--dry-run` (live mode; requires `--evidence-store <path>`), funds missing Friendbot accounts (`FriendbotClient` with Quickstart 502/503 warmup retry) and verifies both the Friendbot response and returned on-ledger `AccountEntry.accountId` match the requested public key via RPC `getAccountEntry`. Every funding must reach `funded_and_verified` or execution halts before composing. After re-reconciling, scheduled steps execute sequentially through the executor composition (in-memory signing, durable intent-first evidence, exactly-once submit, one observation when needed, halt on first non-success), then fresh post-run reconciliation verifies non-payment resources. Payment steps require `--allow-payments` and remain canonically `unknown` — exit `0` means successful execution with terminal payment evidence, not ledger convergence (`ledgerConverged` stays `false` for payment manifests). For checkpoint promotion only (ADR-0007 D6.4), every payment step must have verified terminal-success evidence for its exact current identity — from this run or prior recorded lineage in the same evidence store — and every non-payment step must verify `present` in the fresh post-execution report; otherwise the existing checkpoint is preserved byte-for-byte with a `CHECKPOINT_WRITE_SKIPPED` diagnostic naming the failed condition. SAC deployment and multi-request steps halt as unsupported (exit `7`). Friendbot funding is not recorded as executor attempt evidence (the service returns no source/sequence; see the CLI Usage Guide boundary note).
4. With `--accept-reset` (live `apply`/`seed` only; requires `--checkpoint <path>`; incompatible with `--dry-run`), a blocking reset detection (`conflicting_history_detected` or `suspected_reset`) is explicitly accepted and recovery proceeds against live RPC state, emitting a `RESET_ACCEPTED` warning and `resetAccepted: true` while preserving the original reset evidence; without the flag the safe-abort default (exit `6`, checkpoint unchanged) applies. `inconclusive` results are never accepted and continue to block checkpoint promotion. `--accept-reset` never writes a checkpoint by itself — promotion still requires an explicit `--write-checkpoint <path>` after successful execution and verification (for payment manifests, the ADR-0007 D6.4 discharge gate above) — and the same `--evidence-store` path should be reused across recovery to preserve prior transaction lineage, which is also what allows a previously succeeded payment to be recognized by exact identity instead of resubmitted.

```bash
reseed apply manifest.json --dry-run --json
reseed apply manifest.json --evidence-store ./evidence.json --friendbot-url http://localhost:8000/friendbot --write-checkpoint baseline.json --json
```

## Stable Exit Codes

| Code | Name | Meaning |
|---|---|---|
| `0` | `SUCCESS` | Validation/plan/dry-run/verification succeeded; for live seed execution, all scheduled steps succeeded with terminal evidence and post-run verification passed (payment steps remain canonically `unknown`) |
| `1` | `INTERNAL_ERROR` | Unexpected runtime error (sanitized) |
| `2` | `USAGE_ERROR` | Invalid CLI syntax, unknown command/flag, or missing manifest path |
| `3` | `VALIDATION_ERROR` | Invalid JSON syntax, manifest schema/reference error, mainnet refusal, or DAG cycle |
| `4` | `RPC_OR_IO_ERROR` | File I/O failure, invalid checkpoint JSON, RPC/Friendbot failure, network mismatch, or missing `env` seed |
| `5` | `RECONCILIATION_MISMATCH` | Verification found `missing`, `drifted`, or `unknown` resources (including unverifiable payments) |
| `6` | `RESET_DETECTED` | Conflicting history or suspected reset detected against `--checkpoint` |
| `7` | `UNSUPPORTED_EXECUTION` | A scheduled step requires an unsupported operation (SAC deployment, multi-request steps) |

## Detailed Documentation

- [CLI Usage Guide](../../docs/cli-usage.md)
- [Manifest Specification](../../docs/manifest-specification.md)
- [Quickstart & CI Guide](../../docs/quickstart-ci.md)
