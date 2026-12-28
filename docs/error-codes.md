# Reseed Error-Code Registry

Canonical inventory of error, diagnostic, reason, and exit codes emitted by
Reseed. This file is the source of truth for code ownership, severity, CLI exit
mapping, meaning, and test coverage.

The registry is normative for **stable CLI and library surfaces**. Internal
executor evidence and step codes are recorded here so they cannot drift
silently, but they are not a compatibility promise independent of the executor
ADRs ([ADR-0006](adr/0006-deterministic-identity.md),
[ADR-0007](adr/0007-ledger-as-source-of-truth.md)).

Stellar behavior referenced by these codes follows the official
[Stellar networks](https://developers.stellar.org/docs/networks) and
[Stellar RPC](https://developers.stellar.org/docs/data/apis/rpc) documentation.

## 1. How to read this registry

- **Owner** is the package that constructs the code. A code may be re-emitted by
  a higher layer, but the owner is the defining surface.
- **Severity** is the diagnostic severity. CLI boundary errors are always
  `error`; reconciler/reset/output diagnostics vary by call site as shown.
- **Exit** is the CLI process exit code that results when the code is the
  decisive failure. `aggregate` means the command's reconciliation/reset state
  chooses the exit code; `n/a` means the code is an internal step or evidence
  code and never maps directly to a process exit.
- **Test** is the primary offline suite. Codes covered by a table-driven suite
  may also be exercised indirectly by command-level tests.

Exit-code numbers are defined in
[`apps/cli/src/exit-codes.ts`](../apps/cli/src/exit-codes.ts) and documented for
users in [`docs/cli-usage.md`](cli-usage.md) §5.

## 2. CLI exit codes

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `SUCCESS` | `@reseed-labs/cli` | n/a | `0` | Command completed successfully; for live `apply`/`seed` this means execution and post-run verification succeeded, not universal ledger convergence. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `INTERNAL_ERROR` | `@reseed-labs/cli` | error | `1` | Unexpected internal or unhandled failure; message is sanitized. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `USAGE_ERROR` | `@reseed-labs/cli` | error | `2` | Invalid syntax, unknown command/flag, incompatible flags, or missing manifest path. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `VALIDATION_ERROR` | `@reseed-labs/cli` | error | `3` | Manifest JSON/schema/reference/DAG failure, mainnet refusal, or unsigned builder validation failure. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `RPC_OR_IO_ERROR` | `@reseed-labs/cli` | error | `4` | File/checkpoint I/O, RPC/Friendbot transport, network mismatch, missing/invalid root seed, or builder RPC failure. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `RECONCILIATION_MISMATCH` | `@reseed-labs/cli` | error | `5` | Reconciliation found missing, drifted, or unknown state, including unverifiable payments and unauthorized payments. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `RESET_DETECTED` | `@reseed-labs/cli` | error | `6` | `conflicting_history_detected` or `suspected_reset` against `--checkpoint`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `UNSUPPORTED_EXECUTION` | `@reseed-labs/cli` | error | `7` | A scheduled step needs an operation the executor does not support (SAC deployment, multi-request steps). | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |

## 3. `@reseed-labs/stellar` boundary error codes

All are `error` severity and extend `StellarBoundaryError`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `MAINNET_REFUSED` | `@reseed-labs/stellar` | error | `3` | Mainnet passphrase, network ID, or endpoint supplied; refused by governance. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `UNSUPPORTED_NETWORK` | `@reseed-labs/stellar` | error | `3`/`4` | Network outside `quickstart`, `testnet`, and `futurenet`. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `NETWORK_MISMATCH` | `@reseed-labs/stellar` | error | `4` | RPC-reported passphrase disagrees with the expected network. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `INVALID_RPC_URL` | `@reseed-labs/stellar` | error | `4` | RPC URL violates protocol, Horizon-ban, loopback, or credential-hygiene rules. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `INVALID_INPUT` | `@reseed-labs/stellar` | error | `3`/`4` | Public key, XDR, or other Stellar input failed validation. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `UNSUPPORTED_LEDGER_ENTRY` | `@reseed-labs/stellar` | error | `4` | Ledger entry variant outside the supported Phase 1 scope. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `RPC_REQUEST_FAILED` | `@reseed-labs/stellar` | error | `4` | Stellar RPC request failed or returned an invalid response. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `FRIENDBOT_REQUEST_FAILED` | `@reseed-labs/stellar` | error | `4` | Friendbot request failed, timed out, exhausted warmup retries, or returned an unexpected response. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `SOURCE_ACCOUNT_NOT_FOUND` | `@reseed-labs/stellar` | error | `4` | RPC source-account loading found no account on the target ledger. | [errors.test.ts](../packages/stellar/test/errors.test.ts) |
| `EXTERNAL_SIGNER_UNSUPPORTED` | `@reseed-labs/stellar` | error | `4` | External account has no in-memory derived signer; signing cannot proceed. | [signing.test.ts](../packages/stellar/test/signing.test.ts) |
| `PAYMENT_OPT_IN_REQUIRED` | `@reseed-labs/stellar` | error | `4` | Payment or offer signing or submission attempted without `allowPayments: true`. The CLI normally blocks unauthorized payments earlier with exit `5`. | [signing.test.ts](../packages/stellar/test/signing.test.ts) |

## 4. `@reseed-labs/core` diagnostic codes

### 4.1 Manifest schema diagnostics

All are `error` severity and map to exit `3`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `INVALID_MANIFEST` | `@reseed-labs/core` | error | `3` | Manifest root is not a valid object or cannot be interpreted. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `MISSING_REQUIRED_FIELD` | `@reseed-labs/core` | error | `3` | Required field is absent. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `UNKNOWN_FIELD` | `@reseed-labs/core` | error | `3` | Field is not allowed by the strict schema. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_TYPE` | `@reseed-labs/core` | error | `3` | Field has the wrong JSON type. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_ENUM` | `@reseed-labs/core` | error | `3` | Field value is outside the allowed enum. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `UNSUPPORTED_VERSION` | `@reseed-labs/core` | error | `3` | Manifest `version` is not supported. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `MAINNET_REFUSED` | `@reseed-labs/core` | error | `3` | Manifest network or passphrase is mainnet. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `UNSUPPORTED_NETWORK` | `@reseed-labs/core` | error | `3` | Manifest network is outside the supported set. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_ALIAS` | `@reseed-labs/core` | error | `3` | Alias fails naming rules. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_SEED_CONFIG` | `@reseed-labs/core` | error | `3` | Seed mode, `envVar`, or `testOnly` configuration is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `SECRET_NOT_ALLOWED` | `@reseed-labs/core` | error | `3` | Secret-shaped value found where only public material is allowed. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_PUBLIC_KEY` | `@reseed-labs/core` | error | `3` | Stellar public key or StrKey is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_SIGNED_PAYLOAD` | `@reseed-labs/core` | error | `3` | Signed-payload StrKey is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_HASH_HEX` | `@reseed-labs/core` | error | `3` | Hash hex has the wrong length or characters. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_ASSET_CODE` | `@reseed-labs/core` | error | `3` | Asset code is invalid for the declared asset kind. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_AMOUNT` | `@reseed-labs/core` | error | `3` | Payment amount is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_LIMIT` | `@reseed-labs/core` | error | `3` | Trustline limit is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_THRESHOLD` | `@reseed-labs/core` | error | `3` | Account threshold is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_WEIGHT` | `@reseed-labs/core` | error | `3` | Signer weight is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_SIGNER` | `@reseed-labs/core` | error | `3` | Declared active (positive-weight) signers exceed the Stellar maximum of 20 (ADR-0010 D2). | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `INVALID_FLAGS` | `@reseed-labs/core` | error | `3` | Account flag value is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `OVERLAPPING_FLAGS` | `@reseed-labs/core` | error | `3` | Account flags conflict with each other. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_HOME_DOMAIN` | `@reseed-labs/core` | error | `3` | Home domain is invalid. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_DATA_ENTRY` | `@reseed-labs/core` | error | `3` | Data entry name is empty/over 64 UTF-8 bytes, or its value exceeds 64 UTF-8 bytes. | [manifest-data-entries.test.ts](../packages/core/test/manifest-data-entries.test.ts) |
| `INVALID_CLAIMABLE_BALANCE` | `@reseed-labs/core` | error | `3` | Claimable balance declaration or claim is malformed: claimant count outside 1–10, invalid claim predicate (type, uint64 time field, empty `and`/`or` list, or nesting over 10 levels), or a claim `balance` that is neither a claimable balance alias nor a 72-hex v0 BalanceID. | [manifest-claimable-balances.test.ts](../packages/core/test/manifest-claimable-balances.test.ts) |
| `INVALID_BUMP_SEQUENCE` | `@reseed-labs/core` | error | `3` | Bump-sequence `bumpTo` is not an unsigned decimal string within int64 range. | [manifest-bump-trustline-flags.test.ts](../packages/core/test/manifest-bump-trustline-flags.test.ts) |
| `INVALID_TRUSTLINE_FLAGS` | `@reseed-labs/core` | error | `3` | Trustline flag map is empty, or `authorized` and `authorizedToMaintainLiabilities` are both true (mutually exclusive). | [manifest-bump-trustline-flags.test.ts](../packages/core/test/manifest-bump-trustline-flags.test.ts) |
| `INVALID_PATH_PAYMENT` | `@reseed-labs/core` | error | `3` | Path payment `path` exceeds the protocol's 5 intermediate assets. | [manifest-path-payments.test.ts](../packages/core/test/manifest-path-payments.test.ts) |
| `INVALID_OFFER` | `@reseed-labs/core` | error | `3` | An offer has an invalid ID or price component, or uses the same asset on both sides. | [manifest-offers.test.ts](../packages/core/test/manifest-offers.test.ts) |

### 4.2 Manifest resolver diagnostics

All are `error` severity and map to exit `3`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `MISSING_SEED_CONFIG` | `@reseed-labs/core` | error | `3` | Derived account requires a seed configuration that is absent. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_ALIAS` | `@reseed-labs/core` | error | `3` | Alias is declared more than once. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_PUBLIC_KEY` | `@reseed-labs/core` | error | `3` | Public key is declared more than once where uniqueness is required. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_ASSET_IDENTITY` | `@reseed-labs/core` | error | `3` | Issued-asset identity is declared more than once. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_TRUSTLINE` | `@reseed-labs/core` | error | `3` | Trustline is declared more than once. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_SAC_ASSET` | `@reseed-labs/core` | error | `3` | SAC asset is declared more than once. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `DUPLICATE_DATA_ENTRY` | `@reseed-labs/core` | error | `3` | Data entry `(account, name)` is declared more than once (by alias or canonical identity). | [manifest-data-entries.test.ts](../packages/core/test/manifest-data-entries.test.ts) |
| `DUPLICATE_CLAIMABLE_CLAIM` | `@reseed-labs/core` | error | `3` | Claimable balance claim `(balance, claimant)` is declared more than once (by create alias/index or explicit BalanceID, and claimant alias or canonical identity). | [manifest-claimable-balances.test.ts](../packages/core/test/manifest-claimable-balances.test.ts) |
| `DUPLICATE_TRUSTLINE_FLAGS` | `@reseed-labs/core` | error | `3` | Trustline flag change `(issuer, trustor, asset)` is declared more than once (by canonical account/asset identities). | [manifest-bump-trustline-flags.test.ts](../packages/core/test/manifest-bump-trustline-flags.test.ts) |
| `DUPLICATE_OFFER_TARGET` | `@reseed-labs/core` | error | `3` | Two declarations target the same seller and positive offer ID. | [manifest-offers.test.ts](../packages/core/test/manifest-offers.test.ts) |
| `DUPLICATE_SIGNER` | `@reseed-labs/core` | error | `3` | Signer is declared more than once for an account. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `MISSING_REFERENCE` | `@reseed-labs/core` | error | `3` | Alias/reference target does not exist. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `WRONG_RESOURCE_TYPE` | `@reseed-labs/core` | error | `3` | Reference points at the wrong resource kind. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `AMBIGUOUS_REFERENCE` | `@reseed-labs/core` | error | `3` | Reference resolves to more than one candidate. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `SELF_REFERENCE` | `@reseed-labs/core` | error | `3` | Resource references itself where that is not allowed. | [manifest.test.ts](../packages/core/test/manifest.test.ts) |
| `INVALID_CLAWBACK_ISSUER` | `@reseed-labs/core` | error | `3` | The clawback source is not the issued asset's issuer, or the balance is native. | [manifest-clawbacks.test.ts](../packages/core/test/manifest-clawbacks.test.ts) |

### 4.3 Planner diagnostics

All are `error` severity and map to exit `3`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `PLAN_DEPENDENCY_CYCLE` | `@reseed-labs/core` | error | `3` | Execution DAG contains a dependency cycle. | [planner.test.ts](../packages/core/test/planner.test.ts) |
| `PLAN_MISSING_DEPENDENCY` | `@reseed-labs/core` | error | `3` | A planned step depends on a node that is absent. | [planner.test.ts](../packages/core/test/planner.test.ts) |
| `PLAN_INVALID_INPUT` | `@reseed-labs/core` | error | `3` | Planner received malformed runtime input. | [planner.test.ts](../packages/core/test/planner.test.ts) |
| `PLAN_UNSUPPORTED_RESOURCE` | `@reseed-labs/core` | error | `3` | A nonempty `offers` array prevents the planner from building any part of the plan. | [manifest-version-compatibility.test.ts](../apps/cli/test/manifest-version-compatibility.test.ts) |

### 4.4 Reconciler diagnostics

Exit is `aggregate`: `verify`/`apply`/`seed` choose `0`, `4`, `5`, or `6` from
the whole report.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `MISSING_ROOT_SEED` | `@reseed-labs/core` | warning | aggregate | `env` root seed is absent; affected resources are `unknown`, never `missing`. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `INVALID_ROOT_SEED` | `@reseed-labs/core` | error | aggregate | `env` root seed is invalid; affected resources are `unknown`. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `NETWORK_MISMATCH` | `@reseed-labs/core` | error | aggregate | Declared for reconciler diagnostics but not currently constructed; mismatches propagate as `NetworkMismatchError` and exit `4`. See §10. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `RPC_OBSERVATION_FAILED` | `@reseed-labs/core` | error/warning | aggregate | RPC query failed; affected resources are `unknown`. Severity depends on whether the failure is essential. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `MISSING_EXTERNAL_FUNDING` | `@reseed-labs/core` | warning | aggregate | External account exists but lacks expected funding. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `UNOBSERVABLE_INFLATION_DEST` | `@reseed-labs/core` | info | aggregate | Inflation destination target address cannot be resolved (e.g. env-seed derived account without root seed), so the comparison is skipped; the step reconciles `unknown` (ADR-0010 D1). | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `UNLISTED_SIGNER_PRESENT` | `@reseed-labs/core` | info | aggregate | Positive-weight on-ledger signers exist that the manifest does not declare; preserved under the additive policy (ADR-0010 D2). | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `INVALID_RESULTING_ACCOUNT_FLAGS` | `@reseed-labs/core` | error | aggregate | The requested changes leave `clawbackEnabled` without `revocable`. Reconciliation withholds the account options update and preserves the previous checkpoint. | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `SIGNER_LOCKOUT_RISK` | `@reseed-labs/core` | error | aggregate | An observed account already has no signing weight, or an intermediate state exceeds 20 additional signers, or its projected state falls below `max(1, low, medium, high)` in total weight. No update is proposed. Establish a replacement before removing a signer (ADR-0010 D4). | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `NON_ED25519_AUTHORIZATION_REQUIRED` | `@reseed-labs/core` | info | aggregate | The projected weight reaches `max(1, low, medium, high)` only when it includes non-Ed25519 signers (`preAuthTx`, `sha256Hash`, `signedPayload`). Reseed cannot produce those authorizations in-process (ADR-0010 D4). | [manifest-signers-thresholds.test.ts](../packages/core/test/manifest-signers-thresholds.test.ts) |
| `PAYMENT_UNVERIFIABLE` | `@reseed-labs/core` | info | aggregate | Payment outcome cannot be verified from the available ledger evidence. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |
| `SAC_TARGET_MISMATCH` | `@reseed-labs/core` | error | aggregate | Contract exists at the SAC address but its executable is not the Stellar Asset Contract. | [reconciler.test.ts](../packages/core/test/reconciler.test.ts) |

### 4.5 Reset diagnostics

Exit is `aggregate`: `6` for a blocking reset, `4` for incomplete RPC
observation, and `0` otherwise.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `NO_BASELINE` | `@reseed-labs/core` | info | aggregate | No prior checkpoint; continuity cannot be evaluated. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `CHECKPOINT_NETWORK_MISMATCH` | `@reseed-labs/core` | warning | aggregate | Baseline network differs from the observed network; result is `inconclusive`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `LEDGER_HASH_DIVERGENCE` | `@reseed-labs/core` | warning | `6` | Same sequence but different ledger ID; `conflicting_history_detected`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `IDENTICAL_LEDGER_CHECKPOINT` | `@reseed-labs/core` | info | `0` | Current ledger matches the baseline checkpoint. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `SEQUENCE_REGRESSION_FORWARD_TIME` | `@reseed-labs/core` | warning | `6` | Sequence regressed while close time advanced; `suspected_reset`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `SEQUENCE_REGRESSION_POSSIBLE_LAG` | `@reseed-labs/core` | warning | aggregate | Sequence regressed without advancing close time; possible replica lag, `inconclusive`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `NON_MONOTONIC_CLOSE_TIME` | `@reseed-labs/core` | warning | aggregate | Sequence advanced but close time moved backward; `inconclusive`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `LEDGER_ADVANCED` | `@reseed-labs/core` | info | `0` | Normal forward progression; no reset detected. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `RPC_HEALTH_UNAVAILABLE` | `@reseed-labs/core` | warning | aggregate | Optional `getHealth` failed; `getNetwork`/`getLatestLedger` continue. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `RPC_OBSERVATION_INCOMPLETE` | `@reseed-labs/core` | warning | `4` | Essential RPC observation failed; reset result is `inconclusive`. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |
| `MISSING_RESOURCES_NOT_PROOF` | `@reseed-labs/core` | info | aggregate | Missing accounts/contracts alone are not proof of a network reset. | [reset-detector.test.ts](../packages/core/test/reset-detector.test.ts) |

`ResetReasonCode` is the subset used in `ResetDetectionResult.reasonCode`:
`NO_BASELINE`, `CHECKPOINT_NETWORK_MISMATCH`, `LEDGER_HASH_DIVERGENCE`,
`IDENTICAL_LEDGER_CHECKPOINT`, `SEQUENCE_REGRESSION_FORWARD_TIME`,
`SEQUENCE_REGRESSION_POSSIBLE_LAG`, `NON_MONOTONIC_CLOSE_TIME`, `LEDGER_ADVANCED`,
and `RPC_OBSERVATION_INCOMPLETE`. `RPC_HEALTH_UNAVAILABLE` and
`MISSING_RESOURCES_NOT_PROOF` are diagnostic-only.

## 5. `@reseed-labs/core` executor codes

### 5.1 Scheduling diagnostics

All are `error` severity. Exit is `aggregate`; blocking payment diagnostics
normally surface as `5`, unknown/unactionable resources as `5`, and inconsistent
input as `4`/`5` depending on the command.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `EXECUTOR_INCONSISTENT_INPUT` | `@reseed-labs/core` | error | aggregate | Plan and reconciliation disagree, or a non-payment step received a payment action. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_UNKNOWN_REQUIRED_RESOURCE` | `@reseed-labs/core` | error | aggregate | Required resource is `unknown`; abort before mutation. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_UNACTIONABLE_RESOURCE` | `@reseed-labs/core` | error | aggregate | Resource is missing/drifted with no executable action. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PRIOR_ATTEMPT_UNRESOLVED` | `@reseed-labs/core` | error | aggregate | A prior attempt lacks a terminal outcome and must be resolved read-only first. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PAYMENT_OPT_IN_REQUIRED` | `@reseed-labs/core` | error | `5` | Payment step, or claimable balance create step (value-moving, ADR-0009 D6), blocked because `--allow-payments` was not supplied. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PAYMENT_IDENTITY_REQUIRED` | `@reseed-labs/core` | error | aggregate | Payment step has no three-part identity; scheduling is refused. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PAYMENT_IDENTITY_CONFLICT` | `@reseed-labs/core` | error | aggregate | Payment payload conflicts with recorded history or suggests a rename bypass. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PAYMENT_ATTEMPT_BLOCKING` | `@reseed-labs/core` | error | aggregate | Prior payment attempt is unresolved or already succeeded. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_PAYMENT_REAUTHORIZATION_REQUIRED` | `@reseed-labs/core` | error | aggregate | Terminal failure requires a deliberate later reauthorization. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `EXECUTOR_UNMATCHED_PAYMENT_HISTORY` | `@reseed-labs/core` | error | aggregate | Recorded payment history has no current identity and needs explicit authorization. | [executor.test.ts](../packages/core/test/executor.test.ts) |

### 5.2 Executor contract errors

All are `error` severity and are internal evidence-validation failures (`n/a`).

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `INVALID_EVIDENCE_RECORD` | `@reseed-labs/core` | error | n/a | Evidence record has an invalid shape or field. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `FORBIDDEN_EVIDENCE_MATERIAL` | `@reseed-labs/core` | error | n/a | Evidence contains secrets, signed/unsigned XDR, or other forbidden material. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_PAYMENT_IDENTITY_INPUT` | `@reseed-labs/core` | error | n/a | Payment identity input is malformed. | [executor.test.ts](../packages/core/test/executor.test.ts) |

### 5.3 Attempt-history issue codes

All are `error` severity and are internal store-validation failures (`n/a`).

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `INVALID_HISTORY_SHAPE` | `@reseed-labs/core` | error | n/a | Attempt history is not a valid object/shape. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `UNSUPPORTED_HISTORY_VERSION` | `@reseed-labs/core` | error | n/a | Attempt-history version is not supported. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `UNSUPPORTED_NETWORK` | `@reseed-labs/core` | error | n/a | History network is outside the supported set. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `NETWORK_MISMATCH` | `@reseed-labs/core` | error | n/a | History network differs from the expected network. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `NETWORK_PASSPHRASE_MISMATCH` | `@reseed-labs/core` | error | n/a | History passphrase differs from the expected passphrase. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `FORBIDDEN_EVIDENCE_MATERIAL` | `@reseed-labs/core` | error | n/a | History contains secrets or signed/unsigned XDR. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_ATTEMPT_RECORD` | `@reseed-labs/core` | error | n/a | Attempt record is malformed. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_ATTEMPT_ID` | `@reseed-labs/core` | error | n/a | Attempt ID is malformed. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `DUPLICATE_ATTEMPT_ID` | `@reseed-labs/core` | error | n/a | Attempt ID appears more than once. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `DUPLICATE_TX_HASH` | `@reseed-labs/core` | error | n/a | Transaction hash appears in more than one attempt. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_ATTEMPT_NUMBERING` | `@reseed-labs/core` | error | n/a | Attempt numbering is not monotonic/consistent. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INCONSISTENT_IDENTITY_FINGERPRINT` | `@reseed-labs/core` | error | n/a | Identity fingerprint disagrees with the recorded identity. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `ATTEMPT_AFTER_NON_TERMINAL_FAILURE` | `@reseed-labs/core` | error | n/a | A new attempt follows a non-terminal failure. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_STAGE_EVIDENCE` | `@reseed-labs/core` | error | n/a | Stage evidence is invalid for the recorded stage. | [executor.test.ts](../packages/core/test/executor.test.ts) |

### 5.4 Attempt-transition issue codes

All are `error` severity and are internal transition-validation failures (`n/a`).

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `STAGE_REGRESSION` | `@reseed-labs/core` | error | n/a | Attempt stage moves backward. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `TERMINAL_STAGE_IMMUTABLE` | `@reseed-labs/core` | error | n/a | A terminal stage is modified. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `POLL_ATTEMPTS_DECREASED` | `@reseed-labs/core` | error | n/a | Poll-attempt count decreases. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `UPDATED_AT_REGRESSION` | `@reseed-labs/core` | error | n/a | `updatedAt` moves backward. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `SEND_STATUS_CHANGED` | `@reseed-labs/core` | error | n/a | Send status changes in an illegal direction. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `INVALID_STAGE_EVIDENCE` | `@reseed-labs/core` | error | n/a | Stage evidence is invalid for the transition. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `FORBIDDEN_EVIDENCE_MATERIAL` | `@reseed-labs/core` | error | n/a | Transition evidence contains forbidden material. | [executor.test.ts](../packages/core/test/executor.test.ts) |

### 5.5 Evidence-integrity reasons

These lowercase reason values are attached to `ExecutorEvidenceIntegrityError`;
they are internal (`n/a`) and always `error` severity.

| Reason | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `unreadable` | `@reseed-labs/core` | error | n/a | Store cannot be read. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `invalid_format` | `@reseed-labs/core` | error | n/a | Store format is invalid. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `network_mismatch` | `@reseed-labs/core` | error | n/a | Store network differs from the current run. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `corrupt_history` | `@reseed-labs/core` | error | n/a | Stored history is internally corrupt. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `identity_conflict` | `@reseed-labs/core` | error | n/a | Stored identity conflicts with the current identity. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `forbidden_material` | `@reseed-labs/core` | error | n/a | Store contains secrets or signed/unsigned XDR. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |

### 5.6 Payment policy basis values

Lowercase values returned by `evaluateNewPaymentAttempt` and mapped to
`EXECUTOR_*` diagnostics. Internal (`n/a`).

| Basis | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `payment_opt_in_required` | `@reseed-labs/core` | error | n/a | Payments are not authorized. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `prior_attempt_unresolved` | `@reseed-labs/core` | error | n/a | Prior attempt has no terminal outcome. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `prior_attempt_succeeded` | `@reseed-labs/core` | error | n/a | Prior attempt already succeeded. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `terminal_failure_requires_deliberate_reauthorization` | `@reseed-labs/core` | error | n/a | Terminal failure needs explicit later reauthorization. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `payload_fingerprint_conflict` | `@reseed-labs/core` | error | n/a | Current payload conflicts with recorded history. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `possible_identity_rename_bypass` | `@reseed-labs/core` | error | n/a | New identity may be attempting to bypass prior intent. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `unmatched_prior_payment_history` | `@reseed-labs/core` | error | n/a | Prior history has no current identity. | [executor.test.ts](../packages/core/test/executor.test.ts) |

### 5.7 Payment identity conflict kinds

| Kind | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `payload_mismatch` | `@reseed-labs/core` | error | n/a | Recorded payload fingerprint differs from the current payload. | [executor.test.ts](../packages/core/test/executor.test.ts) |
| `possible_rename_bypass` | `@reseed-labs/core` | error | n/a | Identity rename appears to bypass prior payment history. | [executor.test.ts](../packages/core/test/executor.test.ts) |

## 6. `@reseed-labs/cli` operation codes

Emitted by the parser, manifest/checkpoint I/O, and the top-level error mapper.
All are `error` severity.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `INVALID_CLI_ARGS` | `@reseed-labs/cli` | error | `2` | `node:util.parseArgs` rejected the flags/values. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `MISSING_COMMAND` | `@reseed-labs/cli` | error | `2` | No command was supplied. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `UNKNOWN_COMMAND` | `@reseed-labs/cli` | error | `2` | Command is not one of `validate`, `plan`, `apply`, `seed`, `verify`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `UNEXPECTED_ARGUMENTS` | `@reseed-labs/cli` | error | `2` | More than one positional manifest argument was supplied. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `CONFLICTING_MANIFEST_ARG` | `@reseed-labs/cli` | error | `2` | `--manifest` and positional manifest paths conflict. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `MISSING_MANIFEST_PATH` | `@reseed-labs/cli` | error | `2` | Command has no manifest path. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `UNSUPPORTED_FLAG_FOR_COMMAND` | `@reseed-labs/cli` | error | `2` | Flag is not valid for the selected command. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `INVALID_TOOLING_COMMAND` | `@reseed-labs/cli` | error | `2` | Invalid init or doctor arguments, or no valid interactive fixture selection. | [project-tooling.test.ts](../apps/cli/test/project-tooling.test.ts) |
| `MANIFEST_READ_FAILED` | `@reseed-labs/cli` | error | `4` | Manifest file could not be read. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `MANIFEST_INVALID_JSON` | `@reseed-labs/cli` | error | `3` | Manifest file is not valid JSON. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `CHECKPOINT_READ_FAILED` | `@reseed-labs/cli` | error | `4` | Checkpoint file could not be read. | [checkpoint-io-edge-cases.test.ts](../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| `CHECKPOINT_INVALID_JSON` | `@reseed-labs/cli` | error | `4` | Checkpoint file is not valid JSON (including BOM/NaN input). | [checkpoint-io-edge-cases.test.ts](../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| `CHECKPOINT_INVALID_SCHEMA` | `@reseed-labs/cli` | error | `4` | Checkpoint fields are missing or invalid. | [checkpoint-io-edge-cases.test.ts](../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| `CHECKPOINT_INVALID_NETWORK` | `@reseed-labs/cli` | error | `4` | Checkpoint network/passphrase is unsupported or mismatched. | [checkpoint-io-edge-cases.test.ts](../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| `CHECKPOINT_WRITE_FAILED` | `@reseed-labs/cli` | error | `4` | Atomic checkpoint write/rename/fsync failed or the target is a directory/symlink. | [checkpoint-io-edge-cases.test.ts](../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| `MAINNET_REFUSED` | `@reseed-labs/cli` | error | `3` | Mainnet refusal surfaced through the CLI boundary. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `INVALID_RPC_URL` | `@reseed-labs/cli` | error | `4` | RPC URL rejected by the Stellar boundary. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `NETWORK_MISMATCH` | `@reseed-labs/cli` | error | `4` | RPC-reported network disagrees with the manifest. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `INTERNAL_ERROR` | `@reseed-labs/cli` | error | `1` | Uncaught/unclassified failure; message is sanitized. | [cli.test.ts](../apps/cli/test/cli.test.ts) |

## 7. `@reseed-labs/cli` execution-pipeline codes

### 7.1 Execution-request mapping errors

All are `error` severity and surface as exit `3` when CLI composition fails.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `MAINNET_REFUSED` | `@reseed-labs/cli` | error | `3` | Mapping refuses mainnet. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `UNSUPPORTED_NETWORK` | `@reseed-labs/cli` | error | `3` | Mapping network is unsupported. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `UNSUPPORTED_ACTION` | `@reseed-labs/cli` | error | `3` | Action kind cannot be mapped. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `INCONSISTENT_ACTION` | `@reseed-labs/cli` | error | `3` | Action and payload disagree. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `NOT_EXECUTABLE` | `@reseed-labs/cli` | error | `3` | Step/action is not executable. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `ADDRESS_UNAVAILABLE` | `@reseed-labs/cli` | error | `3` | Required address cannot be resolved. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `ADDRESS_INVALID` | `@reseed-labs/cli` | error | `3` | Resolved address is invalid. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `SOURCE_UNAVAILABLE` | `@reseed-labs/cli` | error | `3` | Source account is unavailable. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `SAC_SOURCE_UNAVAILABLE` | `@reseed-labs/cli` | error | `3` | SAC source alias/address is unavailable. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `SIGNER_ADDRESS_UNAVAILABLE` | `@reseed-labs/cli` | error | `3` | Signer address cannot be resolved. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `EMPTY_SET_OPTIONS` | `@reseed-labs/cli` | error | `3` | `setOptions` has no effective changes. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `OVERLAPPING_FLAGS` | `@reseed-labs/cli` | error | `3` | `setOptions` flags conflict. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `INVALID_AMOUNT` | `@reseed-labs/cli` | error | `3` | Payment amount is invalid. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `PAYMENT_OPT_IN_REQUIRED` | `@reseed-labs/cli` | error | `3` | Payment mapping attempted without authorization. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `PAYMENT_IDENTITY_REQUIRED` | `@reseed-labs/cli` | error | `3` | Payment identity is missing. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `PAYMENT_IDENTITY_MISMATCH` | `@reseed-labs/cli` | error | `3` | Payment identity disagrees with the plan. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `PAYMENT_IDENTITY_DERIVATION_FAILED` | `@reseed-labs/cli` | error | `3` | Payment identity derivation failed. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |
| `INVALID_INPUT` | `@reseed-labs/cli` | error | `3` | Mapping input is invalid. | [execution-requests.test.ts](../apps/cli/test/execution-requests.test.ts) |

### 7.2 Transaction-adapter errors

All are `error` severity. A halted run maps `UNSUPPORTED_OPERATION` and
`MULTI_REQUEST_STEP` to exit `7`; other adapter halts map to exit `4`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `UNSUPPORTED_OPERATION` | `@reseed-labs/cli` | error | `7` | Scheduled operation is not supported by the adapter. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `MULTI_REQUEST_STEP` | `@reseed-labs/cli` | error | `7` | Step maps to multiple transactions, which is unsupported live. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `STEP_NOT_FOUND` | `@reseed-labs/cli` | error | `4` | Requested step is absent from the plan. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `INVALID_INPUT` | `@reseed-labs/cli` | error | `4` | Adapter input is invalid. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `MAPPING_FAILED` | `@reseed-labs/cli` | error | `4` | Execution-request mapping failed. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `BUILD_FAILED` | `@reseed-labs/cli` | error | `4` | Unsigned transaction build failed, or a fresh account read prevented safe `setOptions` preparation. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `SIGNING_FAILED` | `@reseed-labs/cli` | error | `4` | In-memory signing failed. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `SUBMISSION_BLOCKED` | `@reseed-labs/cli` | error | `4` | Policy, ledger authorization, a changed `setOptions` snapshot or payment history blocked submission before sending. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `DUPLICATE_SUBMISSION` | `@reseed-labs/cli` | error | `4` | The prepared transaction was already submitted. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `UNKNOWN_PREPARED_TRANSACTION` | `@reseed-labs/cli` | error | `4` | Prepared transaction is not known to the adapter. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `ATTEMPT_NOT_FOUND` | `@reseed-labs/cli` | error | `4` | Attempt is not found in the evidence store. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `SEQUENCE_CONFLICT` | `@reseed-labs/cli` | error | `4` | Ledger sequence/source-account conflict prevented submission. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `EVIDENCE_PERSISTENCE_FAILED` | `@reseed-labs/cli` | error | `4` | Evidence could not be persisted after a state change. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |
| `TRANSITION_FAILED` | `@reseed-labs/cli` | error | `4` | Evidence transition was rejected. | [executor-transaction-adapter.test.ts](../apps/cli/test/executor-transaction-adapter.test.ts) |

Adapter-specific `blockedBasis` reason values carried by `SUBMISSION_BLOCKED`
are `source_attempt_blocking`, `prior_attempt_blocking`, and
`payment_identity_required`. Core policy bases such as
`payment_opt_in_required` and `payload_fingerprint_conflict` pass through
unchanged. These are reasons on one code, not independent error codes.

### 7.3 Evidence-store errors

All are `error` severity and map to exit `4` during preflight/composition.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `LOCK_CONTENDED` | `@reseed-labs/cli` | error | `4` | Another process holds the evidence-store lock. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `STORE_CORRUPT` | `@reseed-labs/cli` | error | `4` | Store integrity check failed. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `STORE_UNREADABLE` | `@reseed-labs/cli` | error | `4` | Store cannot be read. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `STORE_WRITE_FAILED` | `@reseed-labs/cli` | error | `4` | Atomic store write failed. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |
| `STORE_INVALID` | `@reseed-labs/cli` | error | `4` | Store content is structurally invalid. | [executor-evidence-store.test.ts](../apps/cli/test/executor-evidence-store.test.ts) |

### 7.4 Executor-composition errors

All are `error` severity and map to exit `4`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `RECONCILIATION_NETWORK_MISMATCH` | `@reseed-labs/cli` | error | `4` | Reconciliation report network differs from the plan. | [executor-composition.test.ts](../apps/cli/test/executor-composition.test.ts) |
| `MISSING_RECONCILED_STEP` | `@reseed-labs/cli` | error | `4` | Plan step has no reconciled counterpart. | [executor-composition.test.ts](../apps/cli/test/executor-composition.test.ts) |

### 7.5 Ledger-authorization failure reasons

All are `error` severity; the adapter reports them through `SUBMISSION_BLOCKED`
(exit `4`).

| Reason | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `ACCOUNT_NOT_FOUND` | `@reseed-labs/cli` | error | `4` | Authorization account is absent from the observed ledger. | [ledger-authorization.test.ts](../apps/cli/test/ledger-authorization.test.ts) |
| `ACCOUNT_MISMATCH` | `@reseed-labs/cli` | error | `4` | Observed account does not match the authorization account. | [ledger-authorization.test.ts](../apps/cli/test/ledger-authorization.test.ts) |
| `INSUFFICIENT_WEIGHT` | `@reseed-labs/cli` | error | `4` | Available signer weight is below the required threshold. | [ledger-authorization.test.ts](../apps/cli/test/ledger-authorization.test.ts) |
| `UNSUPPORTED_OPERATION_TYPE` | `@reseed-labs/cli` | error | `4` | Operation type is not supported by the authorization evaluator. | [ledger-authorization.test.ts](../apps/cli/test/ledger-authorization.test.ts) |

For `setOptions`, the adapter can also report the existing `SIGNER_LOCKOUT_RISK` as the authorization reason for `SUBMISSION_BLOCKED` if the exact prepared operations would leave insufficient weight or exceed the signer limit. A change that leaves clawback enabled without revocability produces `INVALID_RESULTING_ACCOUNT_FLAGS` instead. The [fresh-state tests](../apps/cli/test/setoptions-execution.test.ts) cover refusal before intent persistence.

### 7.6 Runner halt codes

All are `error` severity. Halts map to exit `4`; a scheduling preflight abort
maps to exit `5`.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `EXECUTOR_RUNNER_ERROR` | `@reseed-labs/cli` | error | `4` | Untyped runner failure. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `RECOVERY_HASH_MISMATCH` | `@reseed-labs/cli` | error | `4` | Recovery observation hash disagrees with the prepared/submitted hash. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `RECOVERY_TERMINAL_FAILURE` | `@reseed-labs/cli` | error | `4` | Recovery observed a terminal failure. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `RECOVERY_UNRESOLVED` | `@reseed-labs/cli` | error | `4` | Recovery cannot resolve a prior attempt read-only. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `SCHEDULING_PREFLIGHT_ABORTED` | `@reseed-labs/cli` | error | `5` | Scheduling diagnostics blocked the run before mutation. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `SCHEDULED_STEP_NOT_FOUND` | `@reseed-labs/cli` | error | `4` | Scheduled step is absent from the plan. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `PREPARED_STEP_MISMATCH` | `@reseed-labs/cli` | error | `4` | Prepared transaction does not match the scheduled step. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `SUBMIT_HASH_MISMATCH` | `@reseed-labs/cli` | error | `4` | Submitted transaction hash differs from the prepared hash. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `SUBMIT_TERMINAL_FAILURE` | `@reseed-labs/cli` | error | `4` | Submission returned a terminal failure. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `OBSERVATION_HASH_MISMATCH` | `@reseed-labs/cli` | error | `4` | Observation hash differs from the submitted hash. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |
| `OBSERVATION_NOT_TERMINAL_SUCCESS` | `@reseed-labs/cli` | error | `4` | Observation did not reach terminal success. | [executor-runner.test.ts](../apps/cli/test/executor-runner.test.ts) |

## 8. `@reseed-labs/cli` output diagnostics

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `SEED_DEPRECATED` | `@reseed-labs/cli` | warning | aggregate | `reseed seed` is a deprecated alias for `reseed apply`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `MISSING_ENV_ROOT_SEED` | `@reseed-labs/cli` | warning | `4` | Manifest `seed.envVar` is unset or empty; emitted when core did not already report `MISSING_ROOT_SEED`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `CHECKPOINT_WRITE_SKIPPED` | `@reseed-labs/cli` | warning | aggregate | `--write-checkpoint` was requested during dry-run, after incomplete observations or reset checks, or when `verify` reported `SIGNER_LOCKOUT_RISK` or `INVALID_RESULTING_ACCOUNT_FLAGS`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `RESET_ACCEPTED` | `@reseed-labs/cli` | warning | aggregate | `--accept-reset` accepted a blocking reset and recovered against live RPC. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `EVIDENCE_STORE_PATH_REQUIRED` | `@reseed-labs/cli` | error | `2` | Live `apply`/`seed` requires `--evidence-store`. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `FRIENDBOT_NOT_VERIFIED` | `@reseed-labs/cli` | error | `4` | Friendbot funding for a step was not verified; execution composition is refused. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `BLOCKING_UNRESOLVED_RESOURCES` | `@reseed-labs/cli` | error | `5` | Unknown or unactionable resources remain after funding; execution is refused. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `EXECUTOR_RPC_CAPABILITY_MISSING` | `@reseed-labs/cli` | error | `4` | RPC client lacks executor capabilities (network, account summary, send, get-transaction-status). | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `EVIDENCE_STORE_UNAVAILABLE` | `@reseed-labs/cli` | error | `4` | Evidence store was not preflighted; execution composition is refused. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `EVIDENCE_RELOAD_FAILED` | `@reseed-labs/cli` | error | `4` | Post-run evidence reload failed. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `UNSIGNED_TX_BUILD_FAILED` | `@reseed-labs/cli` | error | `3`/`4` | Unsigned transaction builder failed for a step; exit depends on the builder code. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `EXECUTOR_COMPOSITION_FAILED` | `@reseed-labs/cli` | error | `4` | Executor composition failed with an unclassified error. | [cli.test.ts](../apps/cli/test/cli.test.ts) |

## 9. `@reseed-labs/cli` unsigned-build codes

All are `error` severity and are attached to failed `BuiltUnsignedStepOutput`
entries.

| Code | Owner | Severity | Exit | Meaning | Test |
|---|---|---|---|---|---|
| `VALIDATION_ERROR` | `@reseed-labs/cli` | error | `3` | Builder rejected invalid input or an unsupported network. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `RPC_ERROR` | `@reseed-labs/cli` | error | `4` | Builder RPC/source-account failure. | [cli.test.ts](../apps/cli/test/cli.test.ts) |
| `BUILDER_ERROR` | `@reseed-labs/cli` | error | `4` | Other transaction-builder failure. | [cli.test.ts](../apps/cli/test/cli.test.ts) |

## 10. Audit findings

- **No exit-code drift found.** The `0..7` constants match
  `docs/cli-usage.md` §5 and the mappings in `apps/cli/src/cli.ts`.
- **`NETWORK_MISMATCH` is declared but not emitted by the reconciler.** Core
  network disagreement currently propagates as `NetworkMismatchError` (exit
  `4`) instead of a reconciliation diagnostic. Removing the unused union member
  would be a public type change; it is documented here as reserved and deferred
  to a separately approved cleanup rather than changed in a docs-only PR.
- **`MISSING_ENV_ROOT_SEED` and `MISSING_ROOT_SEED` are distinct.** The CLI
  emits the former as a warning only when core did not already emit the latter;
  both lead to exit `4` when they block the command.
- **Duplicate labels across domains are intentional.** For example,
  `NETWORK_MISMATCH`, `INVALID_INPUT`, and `FORBIDDEN_EVIDENCE_MATERIAL` exist
  in multiple owner-specific unions. The owning package and phase disambiguate
  them; they are not one global enum.
- **No unregistered emitted codes found** in the typed domains and CLI literal
  inventories listed above.

## 11. Maintenance rules

1. Add the code to its owning union or documented literal inventory first.
2. Add a row here with owner, severity, exit mapping, meaning, and test.
3. Add or extend an offline test that proves the code is emitted and sanitized.
4. Update `docs/cli-usage.md` only when a user-visible exit behavior changes.
5. Never reuse a label for a different meaning within the same owner/phase.
6. Never put seeds, bearer tokens, credentialed URLs, or signed/unsigned XDR in
   a code, message, diagnostic, or evidence record.
