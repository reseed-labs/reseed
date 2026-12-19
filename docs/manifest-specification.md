# Reseed Manifest Specification (`version: 1`)

This document specifies the declarative JSON manifest format implemented by `@reseed/core` ([manifest.ts](../packages/core/src/manifest.ts), [schema.ts](../packages/core/src/schema.ts), [resolver.ts](../packages/core/src/resolver.ts), and [planner.ts](../packages/core/src/planner.ts)).

---

## 1. Overview & Supported Networks

Reseed manifests are strict JSON documents (`version: 1`) describing classic Stellar fixtures and protocol-native Stellar Asset Contracts (SACs). Schema parsing never reads environment variables (`process.env`), files, or network endpoints, never coerces invalid types, and rejects unknown properties at every level.

- **Supported networks (`network`):**
  - `quickstart` — Local Docker Stellar Quickstart (`Networks.STANDALONE`)
  - `testnet` — Stellar Testnet (`Networks.TESTNET`)
  - `futurenet` — Stellar Futurenet (`Networks.FUTURENET`)
- **Mainnet refusal:** `"mainnet"`, `"pubnet"`, `"public"`, mainnet passphrases, and mainnet network ID hashes (`7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979`) are explicitly refused (`MAINNET_REFUSED`).

---

## 2. Top-Level Structure

Root JSON value must be a plain object containing only the following keys:

| Field | Type | Required | Description |
|---|---|---|---|
| `version` | integer literal `1` | Yes | Schema version (`RESEED_MANIFEST_VERSION`). See §8 for evolution rules. |
| `network` | `"quickstart" \| "testnet" \| "futurenet"` | Yes | Target non-mainnet Stellar network. |
| `seed` | `ManifestTestSeedConfig` | Conditional | Test-only root entropy (`reseed-kdf-v1`). Required when any account uses `source: "derived"`. |
| `accounts` | `ManifestAccount[]` | Yes | Non-empty array (`>= 1`) of declared Stellar accounts (`G...`). |
| `assets` | `ManifestIssuedAsset[]` | No | Declared classic issued assets (defaults to `[]`). |
| `trustlines` | `ManifestTrustline[]` | No | Declared issued-asset trustlines (defaults to `[]`). |
| `payments` | `ManifestPayment[]` | No | Declared native XLM or issued-asset payments (defaults to `[]`). |
| `sacs` | `ManifestSacDeclaration[]` | No | Declared protocol-native Stellar Asset Contracts (defaults to `[]`). |
| `dataEntries` | `ManifestDataEntry[]` | No | Declared account data entries (defaults to `[]`). See §4.7. |
| `claimableBalances` | `ManifestClaimableBalance[]` | No | Declared claimable balance creates (defaults to `[]`). See §4.8. |
| `claimableClaims` | `ManifestClaimableClaim[]` | No | Declared claimable balance claims (defaults to `[]`). See §4.9. |
| `bumpSequences` | `ManifestBumpSequence[]` | No | Declared bump-sequence operations (defaults to `[]`). See §4.10. |
| `trustlineFlags` | `ManifestTrustlineFlagChange[]` | No | Declared trustline flag changes (defaults to `[]`). See §4.11. |
| `pathPayments` | `ManifestPathPayment[]` | No | Declared path payments (defaults to `[]`). See §4.12. |

Unknown top-level or nested keys produce `[schema:UNKNOWN_FIELD]`.

**Version compatibility:** Only integer `1` is supported. A missing `version` fails with `MISSING_REQUIRED_FIELD`; non-integer values (including `"1"`, `1.5`, and `null`) fail with `INVALID_TYPE` — values are never coerced. Any other integer, including future versions such as `2`, fails closed with `UNSUPPORTED_VERSION`; a newer manifest is never partially accepted by this build. Supporting a new version requires updating the runtime validator, the published JSON Schema, and this specification together.

---

## 3. Alias Rules & Global Namespace

All resource `alias` fields (and resource references) must satisfy:

- **Pattern:** `^[a-z][a-z0-9-]{0,63}$` (`RESEED_KDF_ALIAS_PATTERN`; lowercase ASCII letter followed by up to 63 lowercase letters, digits, or hyphens — `:` is disallowed so `reseed-kdf-v1` HKDF domain boundaries remain unambiguous).
- **Reserved alias:** `"native"` cannot be declared as any account, asset, trustline, payment, SAC, or claimable balance alias (`INVALID_ALIAS`); `"native"` is reserved exclusively for native XLM references in `payments[].asset`, `sacs[].asset`, and `claimableBalances[].asset`.
- **Global uniqueness:** Every declared alias (`accounts[].alias`, `assets[].alias`, optional `trustlines[].alias`, `payments[].alias`, `sacs[].alias`, optional `claimableBalances[].alias`) shares a single manifest symbol table. Reusing an alias across the same or different resource kinds emits `DUPLICATE_ALIAS` and causes references to that alias to fail with `AMBIGUOUS_REFERENCE` instead of silently resolving to another resource type. Referencing a valid unambiguous alias of the wrong kind (for example, an asset alias where an account alias is expected) emits `WRONG_RESOURCE_TYPE`.

---

## 4. Field Reference

### 4.1 `seed` (Test-Only Root Entropy)

Used with deterministic HKDF-SHA256 derivation (`reseed-kdf-v1` inside `@reseed/stellar`) for `accounts[]` with `source: "derived"`. Both variants require literal `testOnly: true` (`false` or omitted fails validation):

1. **`mode: "env"` (recommended):**
   - `mode`: `"env"`
   - `envVar`: string matching `^[A-Z][A-Z0-9_]{0,63}$` (environment variable read only at CLI execution time for `verify` / `apply` / `seed`, never by `@reseed/core`).
   - `testOnly`: literal boolean `true`
2. **`mode: "inlineTestSeed"`:**
   - `mode`: `"inlineTestSeed"`
   - `value`: non-empty UTF-8 string with at least `16` UTF-8 bytes (`utf8ByteLength` measured via `TextEncoder`). Must not be whitespace-only or shaped like a Stellar secret seed (`^S[A-Z2-7]{55}$`, even with surrounding whitespace -> `SECRET_NOT_ALLOWED`).
   - `testOnly`: literal boolean `true`

### 4.2 `accounts[]`

At least one account is required (`accounts.length >= 1`):

- `alias` (required): valid alias string (`^[a-z][a-z0-9-]{0,63}$`, not `"native"`).
- `source` (required):
  - `"derived"`: derives an Ed25519 keypair in memory from `seed` + `(network, alias)` using `reseed-kdf-v1`. Requires `seed` to be present (`MISSING_SEED_CONFIG` otherwise). Does not accept `publicKey`.
  - `"external"`: requires `publicKey`, a valid Stellar Ed25519 StrKey (`G...`). Rejects Stellar `S...` secret shapes (`SECRET_NOT_ALLOWED`).
- `funding` (optional):
  - `{ "method": "friendbot" }`
  - `{ "method": "createAccount", "from": "<account-alias>", "startingBalance": "<decimal>" }` (`startingBalance` must be strictly `> 0`, canonical decimal string, max 7 decimals, `<= 922337203685.4775807`).
- `options` (optional — at least one option key must be present when `options` is specified):
  - `inflationDest`: declared account alias (cannot self-reference the same account/canonical identity). Reconciled strictly against `DecodedAccountEntry.inflationDest` when the target alias resolves to a public key; an unresolvable target (e.g. env-seed derived account without a root seed) leaves the step `unknown` with `UNOBSERVABLE_INFLATION_DEST` (ADR-0010 D1).
  - `setFlags`: array of unique strings from `"required" | "revocable" | "immutable" | "clawbackEnabled"`. An issuer can enable `required` alone. For `clawbackEnabled`, the resulting flags must include `revocable`. Both can be enabled in one operation in either declaration order. See the [Stellar Set Options result table](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options).
  - `clearFlags`: array of unique strings from `"required" | "revocable" | "immutable" | "clawbackEnabled"`. Cannot overlap with `setFlags` (`OVERLAPPING_FLAGS`).
  - `thresholds`: object specifying at least one of `masterWeight`, `low`, `medium`, `high` as integers in `0..255`. Omitted fields retain their observed values. With `masterWeight: 0`, the master key cannot authorize a transaction, even at zero thresholds.
  - `homeDomain`: string with at most `32` UTF-8 bytes (`INVALID_HOME_DOMAIN`).
  - `signers` accepts up to 20 active signers beyond the master (`INVALID_SIGNER`, ADR-0010 D2). Weights are integers from 0 to 255. A zero weight removes that signer. Unlisted signers stay on the account. Reseed reports unlisted Ed25519 signers with `UNLISTED_SIGNER_PRESENT`. Each entry takes one of these forms.
    - `{ "type": "account", "alias": "<account-alias>", "weight": 0..255 }` (cannot self-reference)
    - `{ "type": "ed25519PublicKey", "publicKey": "G...", "weight": 0..255 }` (cannot match account's own known public key)
    - `{ "type": "sha256Hash", "hashHex": "<64 hex chars>", "weight": 0..255 }`
    - `{ "type": "preAuthTx", "hashHex": "<64 hex chars>", "weight": 0..255 }`
    - `{ "type": "signedPayload", "payloadStrKey": "P...", "weight": 0..255 }` (valid CRC16-verified Stellar signed payload StrKey, length `69..170`, 1–64 byte XDR payload).

**Issuer flag safety.** Reseed checks the combined effect of `setFlags` and `clearFlags` on the observed issuer. Enabling clawback alone on a fresh issuer or clearing only revocability while keeping clawback enabled returns `INVALID_RESULTING_ACCOUNT_FLAGS` and blocks the entire options update. Either set both flags together or clear both together when appropriate. Existing trustline flags are separate.

**Signer safety.** For an observed account, reconciliation applies the declared changes to the observed signer set and counts the master once. The resulting total weight must reach `max(1, low, medium, high)`. Reseed reports `SIGNER_LOCKOUT_RISK` and proposes no update if that check fails, the account already has no signing weight, or any operation would exceed 20 additional signers. Additions run before removals. At capacity, verify the remaining authorization and free a slot in a separate change before adding a signer. Weight changes on existing signers need no new slot. An unresolved account signer makes the step `unknown` and blocks the update.

All signer types count toward possible authorization. If Ed25519 weight alone falls short, `NON_ED25519_AUTHORIZATION_REQUIRED` explains that Reseed cannot produce the other authorizations in-process. Verify control of a replacement before retiring the old key.

**Later transactions.** If you declare a master weight, the planner checks declared signer weights against applicable low and medium thresholds for later steps. Preview and preparation also require the derived source master to retain enough weight for pending transactions. Only account options currently select co-signers. For example, complete any pending sequence bump before disabling its source master. For a trustline flag update, check the issuer. For a path payment, check the sender.

[ADR-0010](adr/0010-signer-convergence.md) describes the ordered `setOptions` changes and the separate planner check for downstream operations. The CLI checks the signed operations against a fresh account entry before recording intent. Ledger state can still change after that read.

### 4.3 `assets[]`

Declares classic issued Stellar assets (`AlphaNum4` or `AlphaNum12`):

- `alias` (required): valid asset alias string.
- `code` (required): ASCII alphanumeric string of 1–12 characters (`^[A-Za-z0-9]{1,12}$`).
- `issuer` (required): alias referencing a declared account (`accounts[].alias`).

Canonical asset identities (`<CODE>@<issuerIdentity>`) must be unique across `assets[]` (`DUPLICATE_ASSET_IDENTITY`), using `account:<G...>` when the issuer public key is known (`external` or `inlineTestSeed`) or `derived:<network>:<alias>` for `env` seeds.

### 4.4 `trustlines[]`

- `alias` (optional): valid unique alias.
- `account` (required): declared holder account alias. Cannot resolve to the asset's issuer (`SELF_REFERENCE`).
- `asset` (required): declared issued asset alias (`"native"` is rejected with `INVALID_ENUM`).
- `limit` (optional): non-negative decimal string (`>= 0`, max 7 decimals, `<= 922337203685.4775807`). `"0"` models removing a zero-balance trustline via `changeTrust(limit=0)`. Defaults to protocol maximum int64 stroops (`922337203685.4775807`) when omitted.

Canonical `(holderIdentity, assetIdentity)` pairs must be unique across `trustlines[]` (`DUPLICATE_TRUSTLINE`).

### 4.5 `payments[]`

- `alias` (optional): valid unique alias.
- `from` (required): declared sender account alias.
- `to` (required): declared recipient account alias (must differ in alias and canonical identity from `from`, otherwise `SELF_REFERENCE`).
- `asset` (required): `"native"` (XLM) or declared issued asset alias.
- `amount` (required): strictly positive canonical decimal string (`> 0`, max 7 decimals, `<= 922337203685.4775807`).

### 4.6 `sacs[]`

Declares protocol-native Stellar Asset Contracts only (custom `.wasm` contracts are excluded):

- `alias` (optional): valid unique alias.
- `asset` (required): `"native"` or declared issued asset alias. Canonical SAC targets must be unique across `sacs[]` (`DUPLICATE_SAC_ASSET`).
- `source` (optional): declared deployer account alias (defaults to first manifest account if needed during unsigned transaction building).

### 4.7 `dataEntries[]`

Declares account data entries managed via `manageData` (ADR-0008):

- `account` (required): declared account alias whose entry is managed.
- `name` (required): non-empty data entry name of at most 64 UTF-8 bytes (`INVALID_DATA_ENTRY`).
- `value` (required): UTF-8 string of at most 64 bytes to set/update the entry, or explicit `null` to delete it. An absent `value` key is a schema error (`MISSING_REQUIRED_FIELD`) — deletion is never implicit.
- `(account, name)` declarations must be unique, including across distinct aliases that resolve to the same canonical account identity (`DUPLICATE_DATA_ENTRY`).
- Planner step IDs are index-based (`data:<index>`); reconciliation compares canonical entry bytes (see ADR-0008 D5).

### 4.8 `claimableBalances[]`

Declares claimable balance creates managed via `createClaimableBalance` (ADR-0009 D4):

- `alias` (optional): valid unique alias in the global symbol table; claimable balance aliases may be referenced from `claimableClaims[].balance`.
- `asset` (required): `"native"` (XLM) or a declared issued asset alias.
- `amount` (required): strictly positive canonical decimal string (`> 0`, max 7 decimals, `<= 922337203685.4775807`); invalid values fail with `INVALID_AMOUNT`.
- `claimants` (required): 1–10 entries (`INVALID_CLAIMABLE_BALANCE` otherwise). Each claimant is `{ "destination": "<account-alias>", "predicate": <claimPredicate> }`; `destination` must reference a declared account alias.
- `predicate` (required): recursive claim predicate, capped at 10 nesting levels as an authoring bound (`INVALID_CLAIMABLE_BALANCE`):
  - `{ "type": "unconditional" }`
  - `{ "type": "beforeAbsoluteTime", "timeSeconds": "<uint64 decimal>" }`
  - `{ "type": "beforeRelativeTime", "seconds": "<uint64 decimal>" }`
  - `{ "type": "and" | "or", "predicates": [<claimPredicate>, ...] }` (non-empty list)
  - `{ "type": "not", "predicate": <claimPredicate> }` (inner predicate required)

Unknown predicate/claimant/balance keys produce `UNKNOWN_FIELD`; missing required keys produce `MISSING_REQUIRED_FIELD`; malformed predicate types, non-decimal or over-`uint64` time fields, empty `and`/`or` lists, and over-deep nesting produce `INVALID_CLAIMABLE_BALANCE`.

### 4.9 `claimableClaims[]`

Declares claims against claimable balances managed via `claimClaimableBalance` (ADR-0009 D4):

- `claimant` (required): declared account alias that claims when its predicate on the referenced entry holds.
- `balance` (required): either a `claimableBalances[].alias` declared in the same manifest, or an explicit 72-hex v0 BalanceID (`00000000` discriminator plus 64 hex characters) for a pre-existing entry. Explicit BalanceIDs are normalized to lowercase by schema validation; any other shape fails with `INVALID_CLAIMABLE_BALANCE`. Both keys are required — there is no implicit default balance or claimant.
- `(balance, claimant)` claim pairs must be unique (`DUPLICATE_CLAIMABLE_CLAIM`). Balance identity is the referenced create index for alias references and the explicit BalanceID for hex references; claimant identity is canonical (distinct aliases resolving to the same account identity still collide).
- Dangling or wrong-kind `claimant`/`balance` aliases fail resolution with `MISSING_REFERENCE` / `WRONG_RESOURCE_TYPE` (expected kind `"claimableBalance"` for alias balance references).

Planner step IDs are index-based (`claimable:<index>` for creates, `claim:<index>` for claims). Create steps depend on the issued asset (when issued) and every claimant account; claim steps depend on the claimant account and, for alias references, the referenced create step. Reconciliation inspects entries by exact BalanceID only: creates are inspected at the predicted BalanceID supplied by the builder layer, alias claims at their referenced create's predicted ID, and hex claims at the explicit ID. Absent by predicted ID → `missing` (create action, gated like a payment: `--allow-payments` opt-in is required because creation moves value); present and exactly equal in asset/amount/claimants → `present`; present but differing → `drifted` with no executable action (entries are immutable). For claims, an absent entry is `present` (already claimed — entry deletion is the terminal state); a present entry whose claimant/predicate cannot satisfy the claim is `drifted` with no action (blocked, never blindly submitted). Missing predictions, reader capabilities, or public keys reconcile as `unknown`.

### 4.10 `bumpSequences[]`

Declares sequence bumps managed via `bumpSequence` (ADR-0011 T1):

- `alias` (optional): valid unique alias in the global symbol table.
- `account` (required): declared account alias whose sequence number is bumped.
- `bumpTo` (required): absolute target sequence as an unsigned decimal string (`0..9223372036854775807`); malformed or out-of-range values fail with `INVALID_BUMP_SEQUENCE`.

### 4.11 `trustlineFlags[]`

Declares trustline flag changes managed via `setTrustlineFlags` (ADR-0011 T1; supersedes deprecated `allowTrust`):

- `alias` (optional): valid unique alias in the global symbol table.
- `issuer` (required): declared issuer account alias (must be the asset's issuer and the effective operation source at execution).
- `trustor` (required): declared account alias holding the trustline; must differ from `issuer` (alias and canonical identity, otherwise `SELF_REFERENCE`).
- `asset` (required): declared issued asset alias (`"native"` is rejected with `INVALID_ENUM`).
- `flags` (required): non-empty map over `authorized` (bit 1), `authorizedToMaintainLiabilities` (bit 2), and `clawbackEnabled` (bit 4), each boolean (`true` sets, `false` clears). `authorized` and `authorizedToMaintainLiabilities` are mutually exclusive (`INVALID_TRUSTLINE_FLAGS`). `(issuer, trustor, asset)` declarations must be unique (`DUPLICATE_TRUSTLINE_FLAGS`).

Planner step IDs are index-based (`bump:<index>`, `trustline-flags:<index>`). Bump steps depend on their target account. Trustline-flag steps depend on issuer, trustor, and the issued asset — and, when a `trustlines[]` declaration exists for the same trustor and issued asset, also on that matching `trustline:<index>` step. Stage ordering is only a deterministic tie-breaker, so this conditional DAG dependency is what guarantees the flags step executes in a strictly later wave than trustline creation. Reconciliation is ledger-truth based: a bump is `present` when the account sequence is already at or beyond `bumpTo` (otherwise `drifted`/`missing` with a `bumpSequence` action); trustline flags compare each declared bit against the decoded trustline entry (`present` when all declared bits match, otherwise `drifted` with a `setTrustlineFlags` action). A missing trustline reconciles as `missing`: with a planned matching trustline step it carries the `setTrustlineFlags` action (creation is ordered first by the DAG edge); with no matching creation step it carries **no executable remediation action** and an explicit create-first prerequisite reason, because `setTrustlineFlags` cannot create a trustline. Unresolvable public keys and RPC failures reconcile as `unknown`. CLI execution wiring is a follow-up T1 child and fails closed until then.

### 4.12 `pathPayments[]`

Declares path payments (ADR-0011 T2). Each entry is discriminated by `type`:

- `alias` (optional): valid unique alias in the global symbol table.
- `type` (required): `"strictSend"` or `"strictReceive"`; per-type key sets are strict (e.g. `sendMax` is rejected on `strictSend`).
- `from` (required): declared sender account alias.
- `to` (required): declared destination account alias (must differ in alias and canonical identity from `from`, otherwise `SELF_REFERENCE`).
- `sendAsset` / `destAsset` (required): `"native"` or declared issued asset aliases.
- `strictSend`: `sendAmount` (required, `> 0`) and `destMin` (required, `> 0`).
- `strictReceive`: `sendMax` (required, `> 0`) and `destAmount` (required, `> 0`).
- `path` (optional): array of `"native"` or issued asset aliases, at most 5 entries (`INVALID_PATH_PAYMENT` beyond the protocol bound). The path is explicit caller data — Reseed performs no pathfinding and makes no routing guarantees.

Planner step IDs are index-based (`path-payment:<index>`) and are payment-family: they depend on sender/recipient accounts, issued send/dest assets, and their active trustlines (intermediate path assets settle via offers and impose no trustline requirement). Reconciliation always classifies path payments `unknown` with no automatic action (`PAYMENT_UNVERIFIABLE`), because their settlement cannot be proven from balances. The scheduler blocks them without `--allow-payments` authorization and executes them from that unknown state (no three-part payment identity is required). CLI execution wiring is a follow-up T2 child and fails closed until then.

---

## 5. Dependency Resolution & Deterministic Planning

`buildExecutionPlan(resolved)` constructs a directed acyclic graph (DAG) with stable Kahn topological ordering (`(stageOrder, declarationIndex, id)`):

1. **Account split (`account:<alias>` vs `account-options:<alias>`):** Account creation/funding and `setOptions` are separate nodes so mutual configurations (such as a funder adding a funded account as a secondary signer) do not create false cycles.
2. **Stage tie-breaking order:** `account` (`0`) -> `accountOptions` (`1`) -> `bumpSequence` (`2`) -> `asset` (`3`) -> `trustline` (`4`) -> `trustlineFlags` (`5`) -> `dataEntry` (`6`) -> `sac` (`7`) -> `payment` (`8`) -> `pathPayment` (`9`) -> `claimableBalance` (`10`) -> `claimableClaim` (`11`).
3. **Issued-asset payment trustline prerequisites:** Before emitting a valid plan, every issued-asset payment requires active (`limit !== "0"`) trustlines declared in `trustlines[]` for any non-issuer sender (`payment.from`) and non-issuer recipient (`payment.to`); the asset's issuer account is exempt (`PLAN_MISSING_DEPENDENCY` if missing).
4. **Cycle & missing dependency detection:** Cyclic funding graphs (e.g. `a` funded by `b` funded by `a`) fail cleanly with `PLAN_DEPENDENCY_CYCLE` and an ordered `cyclePath`; unresolved dependencies emit `PLAN_MISSING_DEPENDENCY`.

---

## 6. Examples

### Valid Manifest (Derived Accounts + Classic Asset + Trustline + SAC)

```json
{
  "version": 1,
  "network": "quickstart",
  "seed": {
    "mode": "env",
    "envVar": "RESEED_TEST_SEED",
    "testOnly": true
  },
  "accounts": [
    {
      "alias": "deployer",
      "source": "derived",
      "funding": { "method": "friendbot" }
    },
    {
      "alias": "issuer",
      "source": "derived",
      "funding": {
        "method": "createAccount",
        "from": "deployer",
        "startingBalance": "25"
      },
      "options": {
        "homeDomain": "reseed.local",
        "setFlags": ["required"]
      }
    }
  ],
  "assets": [
    { "alias": "usdc", "code": "USDC", "issuer": "issuer" }
  ],
  "trustlines": [
    { "account": "deployer", "asset": "usdc", "limit": "1000.5" }
  ],
  "payments": [
    { "from": "issuer", "to": "deployer", "asset": "usdc", "amount": "100" }
  ],
  "sacs": [
    { "alias": "usdc-sac", "asset": "usdc", "source": "deployer" }
  ]
}
```

### Invalid Manifest & Diagnostics

```json
{
  "version": 2,
  "network": "mainnet",
  "seed": {
    "mode": "inlineTestSeed",
    "value": "short",
    "testOnly": false
  },
  "accounts": [
    { "alias": "native", "source": "derived" }
  ]
}
```

Produces deterministic schema diagnostics (`UNSUPPORTED_VERSION`, `MAINNET_REFUSED`, `INVALID_SEED_CONFIG` on `seed.testOnly` and `seed.value`, and `INVALID_ALIAS` on `accounts[0].alias`). Secret-shaped inputs and raw `seed.value` strings are never echoed in error text or diagnostics.

---

## 7. Security Considerations & Current Limitations

- **Secret hygiene:** Diagnostics and error constructors sanitize all output with `sanitizeErrorMessage`, stripping Stellar `S...` keys, Bearer tokens, URL credentials, and URL query strings.
- **No floating-point money math:** Amounts and limits validate exact base-10 decimals and convert using `BigInt` stroops inside `@reseed/core` and `@reseed/stellar`.
- **Execution limitations (current Phase 2 boundary):**
  - `payments[]` cannot be verified from Ledger-as-Truth `getAccountEntry` / `getTrustlineEntry` balances alone and are classified conservatively as `unknown` (`PAYMENT_UNVERIFIABLE`) during reconciliation. Live payment execution additionally requires explicit `--allow-payments`; payment steps remain canonically `unknown` even after execution, with ADR-0007 D6.4 evidence-based discharge applying only to checkpoint promotion.
  - `account.options.inflationDest` drift comparison is implemented against the decoded entry field (ADR-0010 D1); it remains `unknown` (`UNOBSERVABLE_INFLATION_DEST`) only when the target alias cannot be resolved to a public key (e.g. env-seed derived account without a root seed). Differential `setOptions` planning and multi-signer execution land in later Phase 8 PRs (ADR-0010 D3/D5); until then, options execution keeps its existing single-request-per-signer behavior.
  - Transaction signing and RPC submission are implemented in `@reseed/stellar` and executed by the CLI (`reseed apply`, canonical; `reseed seed`, deprecated alias) under ADR-0007 safety rules (intent-first durable evidence, at-most-once submission, no automatic resubmission). `@reseed/core` itself remains pure and never signs or submits. SAC deployment and multi-request steps are unsupported in live execution (exit `7`); custom smart contract (`.wasm`) deployment, Horizon APIs, and mainnet support remain excluded.

---

## 8. Schema Evolution & Changelog

### Versioning rules

- `version` is the integer manifest contract version (`RESEED_MANIFEST_VERSION` in `packages/core/src/manifest.ts`). Only `1` exists and is supported.
- **v1 is frozen.** Validation is strict — unknown properties are rejected at every level in both the runtime validator and the published JSON Schema — so no new field can be added inside v1. Every contract addition or change, additive or breaking, is a new version integer.
- **Fail-closed compatibility.** A missing `version` fails with `MISSING_REQUIRED_FIELD`; non-integer values (including `"1"`, `1.5`, and `null`) fail with `INVALID_TYPE` and are never coerced (JSON `1.0` parses to the integer `1` and is accepted); any other integer — past or future — fails with `UNSUPPORTED_VERSION`. A newer manifest is never partially accepted, and no automatic migration is performed.

### Introducing a new version

1. Record an ADR describing the contract change and the migration stance for older versions.
2. Bump `RESEED_MANIFEST_VERSION` and update the runtime rules in `packages/core/src/schema.ts`.
3. Publish the matching JSON Schema as `schemas/reseed.manifest.v<N>.schema.json` (earlier versions' files remain for reference).
4. Update examples/fixtures and this specification, including the changelog below.
5. Update schema-parity, version-compatibility, and diagnostic-contract tests to cover the new version.
6. Update the error-code registry if any diagnostic code or severity changes.

Older versions remain unsupported (`UNSUPPORTED_VERSION`) unless the new version explicitly documents and tests a migration path; silent coercion between versions is never acceptable.

### Deprecation

No v1 fields are deprecated. Future deprecations are announced in this section first, remain valid within their version, and are removed only when that version is superseded by a new integer version.

### IDE autocomplete

Editors with JSON Schema support (for example VS Code's JSON language service) can associate the published schema with manifest files editor-side; manifests themselves must not carry a `$schema` key (strict validation rejects unknown fields). Documentation-only example settings:

```json
{
  "json.schemas": [
    {
      "fileMatch": ["manifest.json", "*/manifests/*.json"],
      "url": "./schemas/reseed.manifest.v1.schema.json"
    }
  ]
}
```

Adjust `fileMatch` to your manifest filenames and `url` relative to your settings/workspace root.

### Changelog

| Manifest version | Status | Notes |
|---|---|---|
| `1` | Current | Initial contract. Formal JSON Schema published at `schemas/reseed.manifest.v1.schema.json`; version-compatibility behavior (missing/non-integer/future versions fail closed) pinned by tests. |
