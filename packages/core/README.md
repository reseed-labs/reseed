# `@reseed/core`

Pure manifest schema, validation, cross-resource reference resolution, deterministic DAG planning, Ledger-as-Truth reconciliation, and network reset detection layer for **Reseed** (`zero @stellar/stellar-sdk` imports).

## Manifest Format

- **Versions** — The parser preserves integer versions `1` and `2`. `RESEED_MANIFEST_VERSION` identifies the latest version (`2`).
- **Supported networks:** `quickstart`, `testnet`, and `futurenet` exclusively (refuses `mainnet` / `pubnet` / `public`).
- **Schema entrypoint:** `validateManifestSchema(raw)` / `parseManifestSchema(raw)`.
- **Reference resolver entrypoint:** `resolveManifestReferences(manifest)` / `validateAndResolveManifest(raw)`.
- **DAG planner entrypoint:** `buildExecutionPlan(resolved)` / `validateAndBuildExecutionPlan(raw)`.
- **Reconciler entrypoint:** `reconcileExecutionPlan(plan, reader, options?)`.
- **Reset detection entrypoint:** `detectNetworkReset(input)` / `inspectNetworkForReset(reader, network, previousCheckpoint?, observedMissingCount?)`.

## Account option safety

Resolve every signer and inflation destination alias before calling `computeDifferentialSetOptionsOperations(observed, options, addresses)`. The low-level planner skips unresolved aliases. Pass the ordered operations and a decoded account entry to `assessSetOptionsSafety(observed, operations)`.

The returned `SetOptionsSafetyAssessment` includes `activeSignerCount` (excluding the master), `requiredWeight`, `reachableProtocolWeight` and `reachableEd25519Weight`. When `safe` is false, `code` identifies `SIGNER_LOCKOUT_RISK` or `INVALID_RESULTING_ACCOUNT_FLAGS` and `reason` explains the refusal. The pure check covers the final signer set, thresholds and clawback’s revocability requirement after each flag operation. Execution must also verify local authorization and use the exact prepared operations for any [fresh-state check](../../docs/adr/0010-signer-convergence.md).

## Resource Types & Reference Syntax

1. **`seed` (test-only root entropy):**
   - Environment reference (`recommended`): `{ mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true }` — schema layer never reads `process.env` or files.
   - Inline test seed: `{ mode: "inlineTestSeed", value: "...", testOnly: true }` (minimum 16 UTF-8 bytes; rejects Stellar `S...` secret keys).
   - Required when any account uses `source: "derived"`.
2. **`accounts[]`:**
   - Derived (`{ alias, source: "derived" }`) or external (`{ alias, source: "external", publicKey }`).
   - Alias must match `^[a-z][a-z0-9-]{0,63}$` (`RESEED_KDF_ALIAS_PATTERN`) and cannot be `"native"` (reserved for XLM in payment/SAC asset targets).
   - Optional `funding`: `{ method: "friendbot" }` or `{ method: "createAccount", from: "<account-alias>", startingBalance: "<decimal>" }`.
   - Optional `options`: `inflationDest` (account alias), `setFlags` / `clearFlags` (`required`, `revocable`, `immutable`, `clawbackEnabled`), `thresholds` (`masterWeight`, `low`, `medium`, `high` in `0..255`), `homeDomain` (<= 32 UTF-8 bytes), `signers` (`account`, `ed25519PublicKey`, `sha256Hash`, `preAuthTx`, `signedPayload`, weight `0..255`).
3. **`assets[]`:**
   - `{ alias, code, issuer }` (`code`: 1–12 ASCII alphanumeric chars; `issuer`: declared account alias).
4. **`trustlines[]`:**
   - `{ alias?, account: "<account-alias>", asset: "<asset-alias>", limit?: "<decimal>" }` (`"0"` limit deletes zero-balance trustlines; native trustlines rejected).
5. **`payments[]`:**
   - `{ alias?, from: "<account-alias>", to: "<account-alias>", asset: "native" | "<asset-alias>", amount: "<positive-decimal>" }`.
6. **`sacs[]`:**
   - `{ alias?, asset: "native" | "<asset-alias>", source?: "<account-alias>" }` (protocol-native Stellar Asset Contracts only).
7. **[`offers[]`](../../docs/manifest-specification.md#413-offers-v2-only) (v2 only)** — Validates, resolves and plans managed buy, managed sell and passive sell declarations. Read-only reconciliation accepts results bound to recorded attempts through `verifiedOfferResults` and reads the exact standing entry. Missing, changed or filled offers remain unknown and produce no action. The CLI blocks execution of manifests containing offers.

## Validation & Reference Resolution Rules

- **Strict schema validation:** Runtime-neutral (`TextEncoder` UTF-8 byte checks, no Node `Buffer` dependency); rejects missing required fields, unknown fields, type mismatches, non-canonical decimal amounts (max 7 decimal places, `<= 922337203685.4775807`, never floating-point), invalid `G...` / `P...` StrKeys, overlapping flags, reserved `"native"` aliases, and `S...` / whitespace-padded seed values without silently coercing values or echoing secrets in diagnostics.
- **Cross-resource reference resolver (`resolver.ts`):** Validates runtime inputs via `validateManifestSchema` when invoked directly through `resolveManifestReferences`, then resolves references using canonical ledger identities (`account:<G...>` for `external` or `inlineTestSeed` derived accounts; `derived:<network>:<alias>` for `env` seeds). Detects missing references, wrong resource types, ambiguous cross-namespace collisions, duplicate aliases, duplicate external/derived public keys, duplicate canonical asset identities, canonical trustline duplicates/self-issuance, duplicate SAC targets/signers, and prohibited self-references while preserving original declaration order.

## Examples

### Valid Minimal Manifest

```json
{
  "version": 1,
  "network": "quickstart",
  "seed": { "mode": "env", "envVar": "RESEED_TEST_SEED", "testOnly": true },
  "accounts": [
    { "alias": "deployer", "source": "derived", "funding": { "method": "friendbot" } }
  ]
}
```

### Invalid Manifest & Structured Diagnostics

```json
{
  "version": 3,
  "network": "mainnet",
  "accounts": [{ "alias": "BadAlias", "source": "derived" }]
}
```

Produces deterministic `ManifestDiagnostic` entries for `[schema:UNSUPPORTED_VERSION] version`, `[schema:MAINNET_REFUSED] network`, `[schema:INVALID_ALIAS] accounts[0].alias`, and (once schema passes without `seed`) `[resolver:MISSING_SEED_CONFIG] seed`.

## DAG Planning, Reconciliation & Reset Detection (`Task 9`)

- **Deterministic DAG planner (`planner.ts`):** Splits accounts into creation/funding (`account:<alias>`) and configuration (`account-options:<alias>`), models asset -> trustline -> issued payment and SAC dependencies, enforces active trustline prerequisites for non-issuer issued-asset senders and recipients (issuer exempt), detects dependency cycles (`PLAN_DEPENDENCY_CYCLE`) and missing dependencies (`PLAN_MISSING_DEPENDENCY`), and computes a stable Kahn topological order breaking ties deterministically by resource stage, declaration index, and step ID.
- **Ledger-as-Truth reconciler (`reconciler.ts`):** Consumes a read-only `LedgerStateReader` (satisfied structurally by `@reseed/stellar`'s `StellarRpcClient`) and classifies each plan step as `present`, `missing`, `drifted`, or `unknown` without ever signing or submitting transactions (`signed: false`, `submitted: false`).
  - Missing `env` root seeds or failing/incomplete RPC lookups (including `getNetwork`, `getLatestLedger`, or `getHealth`) always produce `unknown` rather than `missing`.
  - Both native XLM and issued-asset `payments[]` are classified as `unknown` with `PAYMENT_UNVERIFIABLE` and never emit automatic `payment` actions, because current ledger entry balances cannot prove whether specific transfers occurred without transaction history or a durable idempotency mechanism.
  - `account.options.inflationDest` is reported as `unknown` with diagnostic `UNOBSERVABLE_INFLATION_DEST` because drift comparison for `inflationDest` is not yet implemented in the reconciler (see backlog item 023), even though the `@reseed/stellar` DTO decodes the field.
- **Network reset detection (`reset-detector.ts`):** Compares optional `previousCheckpoint` against current `getNetwork`, `getLatestLedger`, and `getHealth` observations (`detectNetworkReset` / `inspectNetworkForReset`).
  - Returns `conflicting_history_detected` on same-sequence ledger hash divergence (`LEDGER_HASH_DIVERGENCE`) and `suspected_reset` on sequence regression with forward `closeTime` (`SEQUENCE_REGRESSION_FORWARD_TIME`), while keeping absent baselines, minor lag regressions without forward `closeTime`, failed essential RPC observations (`RPC_OBSERVATION_INCOMPLETE`), and missing accounts/contracts `inconclusive` / `not_detected`.
  - Optional `getHealth` failures do not discard usable `getNetwork` and `getLatestLedger` observations (`RPC_HEALTH_UNAVAILABLE` warning).
  - Limitations: RPC replica lag, `ledgerRetentionWindow` pruning, clock skew, and distinct instances sharing a network passphrase mean `getLatestLedger` checkpoints cannot provide absolute proof across long-gap resets.

## Explicit Exclusions

- Custom smart contracts / `.wasm` deployment and initialization
- Mainnet support and Horizon APIs
- Signing and transaction submission **inside `@reseed/core` itself**: this package stays pure (schema, planning, reconciliation, reset detection, scheduling/policy). In-memory signing and RPC submission live in `@reseed/stellar` and are executed by the CLI's executor composition in `apps/cli` (canonical `reseed apply`, deprecated `seed` alias), under ADR-0007 opt-in, evidence, and no-auto-retry rules. SAC deployment and multi-request steps are unsupported there and halt safely (exit `7`).

## Detailed Documentation

- [Manifest Specification](../../docs/manifest-specification.md)
- [CLI Usage Guide](../../docs/cli-usage.md)
