# ADR-0006: Deterministic Identity and In-Memory Signing

**Status:** Accepted
**Date:** 2026-12-04
**Scope:** Phase 2 (Classic Ledger Layer)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md)

---

## 1. Context

In Phase 1, Reseed established deterministic identity derivation in `packages/stellar` (`reseed-kdf-v1`) and built unsigned XDR transactions without live signing or submission. Moving to Phase 2 (Classic Ledger Layer) requires executing classic Stellar ledger mutations (for example account funding/creation checks, trustlines, account options/signers, and explicitly opted-in payments) against `quickstart`, `testnet`, and `futurenet` using Stellar RPC.

To execute transactions safely while keeping Phase 1 guarantees intact, Reseed needs explicit governance boundaries for:

1. **Key encapsulation and exposure:** ensuring `@stellar/stellar-sdk` `Keypair` instances and secret seeds never cross the `packages/stellar` boundary into `packages/core`, `apps/cli`, logs, JSON outputs, or persisted files.
2. **Public identity export (`export`):** allowing users and automation scripts to inspect or consume deterministic public keys without creating a secret-dumping vector.
3. **`external` account handling:** supporting manifests that reference pre-existing or externally controlled accounts (identified by public key only) without pretending Reseed can sign for them in Phase 2.
4. **KDF stability:** guaranteeing across Phase 1 and Phase 2 that `reseed-kdf-v1` produces identical public keys and contract salts for identical normalized network, alias, and root seed inputs.

## 2. Decisions

### D1: `export` Emits Public-Only Identity Metadata

A Phase 2 identity export capability (`reseed export` or equivalent) MUST output **public-only identity metadata** (`network`, `alias`, `publicKey`, and where requested, deterministic public artifacts such as derived contract IDs or non-secret salt identifiers) and MUST NEVER export:

- Ed25519 secret seeds (`S...` StrKey values)
- Raw 32-byte derived private key material
- The root seed / input key material (IKM)
- `@stellar/stellar-sdk` `Keypair` objects or any structure holding secret bytes

**Rationale:** Exporting secrets turns deterministic seeding convenience into a credential-exfiltration surface in CI logs, shell history, and redirected files. Reseed derives keys ephemerally inside `packages/stellar` solely when needed to inspect public identities or sign an approved transaction in memory.

### D2: `external` Accounts Are Public-Key-Only with In-Memory-Only Signing in Phase 2

1. **Public-key-only `external` declarations:** Accounts declared with an `external` signer/ownership mode supply only a public key (`G...`). Reseed MUST NOT attempt to derive a secret seed for `external` accounts and MUST treat them as non-custodial.
2. **In-memory signing boundary (`packages/stellar` only):** All secret derivation and transaction signing MUST occur strictly inside `packages/stellar`. Signing APIs accept transaction XDR (or structured transaction requests built in `packages/stellar`), network context, and seed inputs, derive ephemeral keypairs inside `packages/stellar`, sign in memory, and return signed XDR or submission outcomes without returning keypairs or secrets to callers.
3. **Fail fast on missing Phase 2 signing capabilities:** Interactive signing prompts, hardware wallets, HSMs, KMS integrations, and multi-party external signer workflows are explicitly **out of scope for Phase 2**. If a planned mutation requires a signature from an `external` account (where Reseed holds no derived secret in memory), Reseed MUST fail before submission with a typed, actionable error identifying the blocking account alias/public key and explaining that `external` signing is unsupported in Phase 2.

**Rationale:** Half-implemented interactive flows or ad-hoc secret prompts complicate headless CI execution and risk leaking credentials across process boundaries. Keeping signing strictly in memory for deterministic aliases inside `packages/stellar` maintains auditability while keeping the door open for external signer adapters in a later phase.

## 3. Deterministic Derivation (`reseed-kdf-v1`) Compatibility Specification

Phase 2 MUST preserve `reseed-kdf-v1` **byte-for-byte** as established in [ADR-0001](./0001-phase1-plan.md) and implemented in `packages/stellar`.

### 3.1 Parameters and Domain Separation

- **KDF identifier:** `reseed-kdf-v1`
- **Algorithm:** HKDF-SHA256 (`hkdfSync("sha256", ikm, salt, info, 32)` with UTF-8 encoded `ikm`, `salt`, and `info`)
- **Keypair construction (`packages/stellar`):** `Keypair.fromRawEd25519Seed(Buffer.from(derived32Bytes))`
- **Supported networks:** `"quickstart" | "testnet" | "futurenet"` (the Stellar mainnet passphrase MUST be refused before derivation or signing)
- **Alias constraint:** Matches `/^[a-z][a-z0-9-]{0,63}$/` (lowercase alphanumeric and hyphens, starting with `[a-z]`, 1 to 64 characters)
- **Seed input validation:**
  - UTF-8 byte length MUST be at least `16` bytes (`RESEED_KDF_MIN_SEED_BYTES = 16`).
  - Empty or whitespace-only seeds MUST be rejected.
  - StrKey Ed25519 secret seeds (`S...`, length 56 / `StrKey.isValidEd25519SecretSeed`) MUST be rejected so raw Stellar account secret seeds cannot be mistakenly reused as multi-alias root IKM.
- **KDF salts:**
  - Account keypair derivation: `"reseed-kdf-v1|ed25519"`
  - Contract deployment salt derivation: `"reseed-kdf-v1|contract-salt"`
- **KDF info strings:**
  - Account derivation: `"reseed:v1:account:" + network + ":" + alias`
  - Contract salt derivation: `"reseed:v1:salt:" + network + ":" + alias`

### 3.2 Preserved Golden Test Vectors

For UTF-8 root seed `ikm = "reseed-test-only-seed-vector-do-not-use-in-prod"` (test-only value, never used in production):

| Network | Alias | Expected Public Key | Expected Salt (hex) |
| :--- | :--- | :--- | :--- |
| `quickstart` | `deployer` | `GAEM3PBNCSM6QLN2MQSWEW737U3CP57DEGSIVFIDNOKBVHLCVC5D4Y2Z` | `a4db064f2ca37a96766f6dfd5750fa59b746af69d6c5c794a5a93362b48671f1` |
| `testnet` | `deployer` | `GABZN525YJF4BRAOIWFOIB2AHKQVFPOWCT7GR7MY5AHBY4SXLFFBE2NA` | `a21b3277b267ffa4fb8c62b4ee79088e72f91aa8f700e5b87528fa5d857d8460` |
| `quickstart` | `issuer` | `GCNFFIS7FCH5WQVNC2UIRWO6BAZHWJF6NCOAK3SCGIHSR5LHIWGQCP2A` | `1e78b41f28b93f2dd558697e6990c1ed9e638d1ced2360115aeff3d4a59631c` |

Any future incompatible change to derivation MUST introduce a new version identifier (for example `reseed-kdf-v2`) rather than mutating `reseed-kdf-v1`.

### 3.3 Secret Hygiene and Memory-Clearing Semantics

1. **Zero leakage guarantee:** Secret seeds, IKM strings, raw derived buffers, and signer credentials MUST be excluded from structured diagnostics, human-readable CLI logs, JSON outputs, checkpoints, error messages, and error `cause` payloads.
2. **Best-effort memory zeroing (`fill(0)`):** Inside `packages/stellar`, mutable `Buffer` / `Uint8Array` views allocated for IKM conversion and derived key bytes MUST be overwritten with `.fill(0)` in `finally` blocks immediately after keypair derivation or signing completes.
3. **Node.js / V8 runtime caveat:** Because JavaScript `string` values (such as a `rootSeed` string passed from environment variables or CLI flags/inputs) are immutable in ECMAScript and V8 may allocate or copy transient heap buffers during garbage collection or UTF-8 transcoding, `Buffer.fill(0)` in userland Node.js is **best-effort only** and MUST NOT be represented as cryptographic guarantee of process-wide heap erasure.

## 4. Architecture and Governance Invariants

- **SDK encapsulation:** `@stellar/stellar-sdk` MUST remain strictly confined to `packages/stellar`. Neither `packages/core` nor `apps/cli` may import `@stellar/stellar-sdk` or instantiate `Keypair`.
- **Network restriction:** Only `quickstart`, `testnet`, and `futurenet` are permitted. Any attempt to pass the mainnet passphrase MUST fail prior to derivation, XDR building, signing, or RPC access.
- **RPC-only & XDR discipline:** All network operations use Stellar RPC only (zero Horizon dependencies, zero reliance on RPC JSON views; ledger/result decoding uses base64 XDR inside `packages/stellar`).

## 5. Consequences

### Positive

- Preserves strict security boundaries (`packages/stellar` isolation, public-only `export`, sanitized errors) as Reseed transitions from unsigned Phase 1 previews to Phase 2 signed execution.
- Eliminates key drift across CLI upgrades by freezing `reseed-kdf-v1` test vectors and salts.
- Keeps headless CI and automated Quickstart resets deterministic and non-interactive by disallowing interactive or hardware signing in Phase 2.

### Trade-offs and Deferred Scope

- Manifests requiring transactions signed by `external` accounts cannot be executed automatically in Phase 2 and must execute those mutations externally before reconciliation.
- Adding hardware wallets, KMS/HSM signers, or air-gapped external signature collection is deferred to a post-Phase-2 ADR.
- Node.js process isolation remains important when handling sensitive seeds even on test networks, because userland `fill(0)` cannot sanitize immutable JS strings or V8 heap copies.

## 6. Acceptance Criteria

Phase 2 identity and signing implementation is ready to ship only when automated tests verify all of the following:

1. **KDF compatibility:** `reseed-kdf-v1` matches every golden vector in §3.2 (`GAEM3...`, `GABZN...`, `GCNFF...` and salts) across Phase 2 changes, and rejects `< 16`-byte seeds, whitespace-only seeds, invalid aliases, and Ed25519 `S...` secret seeds.
2. **Zero secret leakage:** Fuzzing/failure tests across `packages/stellar`, `packages/core`, and `apps/cli` confirm that valid or failing root seeds, derived secret seeds (`S...`), and raw secret bytes never appear in stdout, stderr, JSON output, error messages, sanitized causes, or checkpoint files.
3. **Public-only `export`:** Identity export outputs only public metadata (`network`, `alias`, `publicKey`, optional public salt/ID metadata) and exposes zero secret fields, with no SDK `Keypair` escaping `packages/stellar`.
4. **Actionable `external` signer failure:** Attempting to build/sign/execute a mutation requiring a signature from an `external` account fails prior to transaction submission with a typed, non-zero error identifying the blocking account and unsupported Phase 2 external-signing status.
5. **Mainnet refusal before signing:** Passing the Stellar mainnet passphrase is rejected before KDF execution, keypair instantiation, or signing takes place.
