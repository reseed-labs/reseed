# Reseed Manifest Specification (v1 and v2)

This document specifies the declarative JSON manifest format implemented by `@reseed-labs/core` ([manifest.ts](../packages/core/src/manifest.ts), [schema.ts](../packages/core/src/schema.ts), [resolver.ts](../packages/core/src/resolver.ts), and [planner.ts](../packages/core/src/planner.ts)).

---

## 1. Overview & Supported Networks

Reseed manifests are strict JSON documents describing classic Stellar fixtures and protocol-native Stellar Asset Contracts (SACs). Existing v1 manifests remain valid. Version 2 adds [offers](#413-offers-v2-only), clawbacks, sponsorships and pools. Schema parsing never reads environment variables (`process.env`), files, or network endpoints, never coerces invalid types, and rejects unknown properties at every level.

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
| `version` | integer `1` or `2` | Yes | Declared schema version. See §8 for migration. |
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
| `offers` | `ManifestOffer[]` | No | v2 managed buy, sell and passive sell. See §4.13. |
| `clawbacks` | `ManifestClawback[]` | No | v2 issuer burns. See [clawbacks](#clawback-declarations). |
| `sponsorships` | `ManifestSponsorship[]` | No | v2 [sponsored reserves](#sponsored-reserves). |
| `sponsorshipRevocations` | `ManifestSponsorshipRevocation[]` | No | v2 [revocations](#sponsorship-revocations). |
| `liquidityPools` | `ManifestLiquidityPool[]` | No | v2 [reserve pairs](#liquidity-pool-declarations). |
| `poolShareTrustlines` | `ManifestPoolShareTrustline[]` | No | v2 pool share limits. |
| `poolOperations` | `ManifestPoolOperation[]` | No | v2 deposits and withdrawals. |

Unknown top-level or nested keys produce `[schema:UNKNOWN_FIELD]`.

The parser preserves the declared version. Version 1 rejects the `offers` key with `UNKNOWN_FIELD` even when its value is an empty array. A missing `version` produces `MISSING_REQUIRED_FIELD`. Non-integers such as `"2"`, `1.5` and `null` produce `INVALID_TYPE`. Other integers produce `UNSUPPORTED_VERSION`.

---

## 3. Alias Rules & Global Namespace

All resource `alias` fields (and resource references) must satisfy:

- **Pattern:** `^[a-z][a-z0-9-]{0,63}$` (`RESEED_KDF_ALIAS_PATTERN`; lowercase ASCII letter followed by up to 63 lowercase letters, digits, or hyphens — `:` is disallowed so `reseed-kdf-v1` HKDF domain boundaries remain unambiguous).
- **Reserved alias.** `"native"` means XLM wherever a field permits a native asset. Declaring it as a resource alias produces `INVALID_ALIAS`.
- **Global uniqueness.** All resource aliases, including offer aliases, share one symbol table. Reusing an alias produces `DUPLICATE_ALIAS`. References to that alias produce `AMBIGUOUS_REFERENCE`. Using an asset alias where a seller account is required, for instance, produces `WRONG_RESOURCE_TYPE`.

---

## 4. Field Reference

### 4.1 `seed` (Test-Only Root Entropy)

Used with deterministic HKDF-SHA256 derivation (`reseed-kdf-v1` inside `@reseed-labs/stellar`) for `accounts[]` with `source: "derived"`. Both variants require literal `testOnly: true` (`false` or omitted fails validation):

1. **`mode: "env"` (recommended):**
   - `mode`: `"env"`
   - `envVar`: string matching `^[A-Z][A-Z0-9_]{0,63}$` (environment variable read only at CLI execution time for `verify` / `apply` / `seed`, never by `@reseed-labs/core`).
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

Planner step IDs are index-based (`bump:<index>`, `trustline-flags:<index>`). Bump steps depend on their target account. Trustline-flag steps depend on issuer, trustor, and the issued asset — and, when a `trustlines[]` declaration exists for the same trustor and issued asset, also on that matching `trustline:<index>` step. Stage ordering is only a deterministic tie-breaker, so this conditional DAG dependency is what guarantees the flags step executes in a strictly later wave than trustline creation. Reconciliation is ledger-truth based: a bump is `present` when the account sequence is already at or beyond `bumpTo` (otherwise `drifted`/`missing` with a `bumpSequence` action); trustline flags compare each declared bit against the decoded trustline entry (`present` when all declared bits match, otherwise `drifted` with a `setTrustlineFlags` action). A missing trustline reconciles as `missing`: with a planned matching trustline step it carries the `setTrustlineFlags` action (creation is ordered first by the DAG edge); with no matching creation step it carries **no executable remediation action** and an explicit create-first prerequisite reason, because `setTrustlineFlags` cannot create a trustline. Unresolvable public keys and RPC failures reconcile as `unknown`. The live executor verifies the resulting sequence and flags and skips a converged target.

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

Planner step IDs are index-based (`path-payment:<index>`) and are payment-family: they depend on sender/recipient accounts, issued send/dest assets, and their active trustlines (intermediate path assets settle via offers and impose no trustline requirement). Reconciliation always classifies path payments `unknown` with no automatic action (`PAYMENT_UNVERIFIABLE`), because their settlement cannot be proven from balances. Sending requires `--allow-payments` and a durable evidence store. Live apply can verify the exact signed operation and delivered asset and amount through RPC. It can then discharge that path for execution and checkpoint promotion while its reconciliation state stays unknown. Reuse the same evidence store and keep the declaration order stable. Changed or unavailable evidence blocks another transfer. See [path settlement](adr/0016-path-payment-settlement.md).

---

### 4.13 `offers[]` (v2 only)

Run `reseed validate examples/manifests/valid-offers.json --json` to check the [example](../examples/manifests/valid-offers.json) offline. The planner produces offer steps with account, asset and trustline dependencies. Live execution requires `--evidence-store <path>` and `--allow-payments`. Use the same evidence store when verifying an offer. A targeted update or cancellation requires a seller-bound historical result and an exact standing ledger entry. Missing evidence blocks execution before provisioning.

Each offer requires a globally unique `alias`, a `type`, a `seller` account alias, distinct `selling` and `buying` assets, and a `price`. Each asset is either `"native"` or an issued asset alias. Write the price as an object such as `{ "numerator": "1", "denominator": "2" }`. Both components are decimal integer strings from `"1"` through `"2147483647"` with no leading zeros. Reseed preserves the exact ratio.

| `type` | Required amount | Price direction | `offerId` |
|---|---|---|---|
| [`manageBuyOffer`](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-buy-offer) | `buyAmount` in the buying asset | Selling units per unit bought | Required |
| [`manageSellOffer`](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-sell-offer) | `amount` in the selling asset | Buying units per unit sold | Required |
| [`createPassiveSellOffer`](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-passive-sell-offer) | `amount` in the selling asset | Buying units per unit sold | Forbidden |

Amounts are decimal strings with at most seven fractional digits and a maximum of `"922337203685.4775807"`. Creation requires a positive amount. For a managed offer, use the string `"0"` to create or a positive decimal ID through `"9223372036854775807"` without leading zeros to target an existing offer. For a positive ID, zero amount requests cancellation and positive amount requests an update. Two declarations targeting the same seller and positive ID produce `DUPLICATE_OFFER_TARGET`. Independent creates can share terms if their aliases differ.

Validation checks the declared references. It cannot establish ownership or prove a standing offer exists. See [ADR-0012](./adr/0012-manifest-v2-offers.md) for the evidence required before execution.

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
  "version": 3,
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
- **No floating-point money math:** Amounts and limits validate exact base-10 decimals and convert using `BigInt` stroops inside `@reseed-labs/core` and `@reseed-labs/stellar`.
- **Execution limitations (current Phase 2 boundary):**
  - `payments[]` cannot be verified from Ledger-as-Truth `getAccountEntry` / `getTrustlineEntry` balances alone and are classified conservatively as `unknown` (`PAYMENT_UNVERIFIABLE`) during reconciliation. Live payment execution additionally requires explicit `--allow-payments`; payment steps remain canonically `unknown` even after execution, with ADR-0007 D6.4 evidence-based discharge applying only to checkpoint promotion.
  - `account.options.inflationDest` drift comparison is implemented against the decoded entry field (ADR-0010 D1); it remains `unknown` (`UNOBSERVABLE_INFLATION_DEST`) only when the target alias cannot be resolved to a public key (e.g. env-seed derived account without a root seed). Differential `setOptions` planning and multi-signer execution land in later Phase 8 PRs (ADR-0010 D3/D5); until then, options execution keeps its existing single-request-per-signer behavior.
  - Transaction signing and RPC submission are implemented in `@reseed-labs/stellar` and executed by the CLI (`reseed apply`, canonical; `reseed seed`, deprecated alias) under ADR-0007 safety rules (intent-first durable evidence, at-most-once submission, no automatic resubmission). `@reseed-labs/core` itself remains pure and never signs or submits. SAC deployment and multi-request steps are unsupported in live execution (exit `7`); custom smart contract (`.wasm`) deployment, Horizon APIs, and mainnet support remain excluded.

---

## 8. Schema Evolution & Changelog

### Versioning rules

`RESEED_MANIFEST_VERSION` in `packages/core/src/manifest.ts` identifies the latest contract (`2`). Published versions are frozen. Any contract change, including a new field, requires a new integer version. The parser rejects unknown versions and never migrates a file implicitly.

### Moving from v1 to v2

Existing v1 files need no changes. To opt in, set `version` to `2` and run `reseed validate` before adding offers. With all v2 resource lists omitted or empty, v2 produces the same plan steps as v1. Seed derivation, checkpoint and attempt history formats are unchanged. Older tools reject version 2. Never discard offer declarations to run a partial manifest.

### Introducing a new version

1. Record an ADR describing the contract change and the migration stance for older versions.
2. Bump `RESEED_MANIFEST_VERSION` and update the runtime rules in `packages/core/src/schema.ts`.
3. Publish the matching JSON Schema as `schemas/reseed.manifest.v<N>.schema.json` (earlier versions' files remain for reference).
4. Update examples/fixtures and this specification, including the changelog below.
5. Update schema-parity, version-compatibility, and diagnostic-contract tests to cover the new version.
6. Update the error-code registry if any diagnostic code or severity changes.

Document and test compatibility with each older version that remains supported.

### Deprecation

No v1 fields are deprecated. Future deprecations are announced in this section first, remain valid within their version, and are removed only when that version is superseded by a new integer version.

### IDE autocomplete

Editors with JSON Schema support (for example VS Code's JSON language service) can associate the published schema with manifest files editor-side; manifests themselves must not carry a `$schema` key (strict validation rejects unknown fields). Documentation-only example settings:

```json
{
  "json.schemas": [
    {
      "fileMatch": ["manifest.json", "*.v1.manifest.json"],
      "url": "./schemas/reseed.manifest.v1.schema.json"
    },
    {
      "fileMatch": ["*.v2.manifest.json", "*/manifests/valid-offers.json"],
      "url": "./schemas/reseed.manifest.v2.schema.json"
    }
  ]
}
```

Adjust `fileMatch` to your manifest filenames and `url` relative to your settings/workspace root. Keep both schemas together for offline use. The v2 schema references shared definitions in v1. Run `reseed validate` for exact numeric bounds, distinct assets and cross-resource checks.

### Changelog

| Manifest version | Status | Notes |
|---|---|---|
| `2` | Current | [Schema v2](../schemas/reseed.manifest.v2.schema.json) adds optional offer declarations. |
| `1` | Supported | [Schema v1](../schemas/reseed.manifest.v1.schema.json) keeps its existing resource set through path payments. |

## Project profiles

A [project](../examples/projects/basic/reseed.json) selects a manifest base and an explicit network per profile. The [project schema](../schemas/reseed.project.v1.schema.json) describes the configuration. See [ADR-0013](adr/0013-project-profiles.md) for merge and security rules.

```bash
reseed resolve examples/projects/basic/reseed.json --profile local --json
reseed plan examples/projects/basic/reseed.json --profile test --json
```

The same `--profile` selection works with `validate`, `verify` and `apply`. Imports concatenate all resource arrays in order, including clawbacks, sponsorships, revocations and pool resources. Profile chains and import paths each allow 32 levels. The base and overlays share a budget of 256 document visits, counting repeated references even when a read is cached. JSON nesting is limited to 64 levels. Variable replacements together may insert up to 8,388,608 UTF-16 code units per resolution. An overlay replaces each root field it supplies, including entire arrays. Conflicting imports, duplicate identities, cycles and paths escaping the project directory fail. Public string variables use `${NAME}` and profile values override project values. Seed configuration cannot use substitutions. Keep secrets in the existing execution-time environment variable, outside project files.

## Clawback declarations

Manifest v2 accepts `clawbacks` declarations with a unique `alias`, an `issuer` account alias and a `type`. An `asset` declaration also requires `from`, an issued `asset` alias and a positive `amount`. A `claimableBalance` declaration requires `balance`, a declared balance alias or a 72 character v0 balance ID. The issuer must match the asset issuer when the declaration identifies it.

Plans include issuer and target dependencies for each clawback. Use `--allow-payments` and the same `--evidence-store` for execution and verification. Reseed checks the live issuer and clawback flags before submission and verifies successful transaction evidence before treating a burn as complete. A changed or unresolved attempt blocks another burn. For a balance alias, first create and confirm the balance using the same evidence store. See the [Stellar clawback guide](https://developers.stellar.org/docs/build/guides/transactions/clawbacks).

### Sponsored reserves

See the [sponsored reserves guide](https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves) for Stellar's reserve rules.

Manifest v2 can describe a sponsorship window with `sponsorships`. Each item has a unique `alias`, a declared `sponsor` account alias and a `targetStep` planner identifier, such as `trustline:0`. Supported targets are account creation funded by the sponsor, a nonzero trustline, a data entry, a single signer addition, a new offer or a claimable balance. The target retains its step identifier and depends on the sponsor account. The sponsor and beneficiary must differ.

Use `--allow-payments` and a durable `--evidence-store` when applying sponsorships. Each window is submitted as one transaction and requires the sponsor and beneficiary signatures. A zero starting balance is permitted only for an account created by its declared sponsor. Check the plan after changing declaration order because indexed step identifiers can change.

Successful windows are verified against their recorded transaction envelopes and results. This establishes the original sponsorship transaction. Stellar RPC ledger entry data does not expose the enclosing sponsorship extension, so the original transaction alone cannot establish the current sponsor after a transfer or revocation. Replays with missing or mismatched evidence are blocked.

### Sponsorship revocations

Manifest v2 accepts `sponsorshipRevocations` with a unique `alias` and a `sponsorship` referencing a declared window. The planner links the revocation to the original target and sponsor. Claimable balance sponsorships can only be transferred under Stellar's rules and cannot be removed by this declaration. Apply requires `--allow-payments` and the durable evidence store containing the verified creation. The original sponsor signs the revocation. Stellar checks the current sponsorship and reserve requirements. Successful revocations are verified against their recorded envelopes and results before subsequent runs skip them.

See the [revoke sponsorship operation](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#revoke-sponsorship).

## Liquidity pool declarations

Manifest v2 accepts `liquidityPools`, `poolShareTrustlines` and `poolOperations` for validation. Each pool names two reserve assets using declared asset aliases or `native`. Share trustlines name an account and pool, with an optional limit. Deposits specify maximum amounts and exact minimum and maximum price ratios. Withdrawals specify shares and minimum amounts.

Amounts A and B refer to Stellar's canonical asset ordering, regardless of the order of `first` and `second`. See the [Stellar liquidity pool guide](https://developers.stellar.org/docs/learn/fundamentals/liquidity-on-stellar-sdex-liquidity-pools).

Pool references are resolved and planned with share trustline dependencies. Share trustline limits are reconciled against the exact account and pool ID and can be changed with apply. Operations for the same account and pool follow declaration order. Use `--allow-payments` and a durable `--evidence-store` to execute deposits and withdrawals. Reseed verifies the exact operation in its successful transaction before skipping it on later runs. Changed or unresolved attempts block another operation. A live share trustline is required.
