# Reseed Security Model

**Status:** Living document for the pre-1.0 codebase on `main`.

This document describes the intended security boundaries and the limits of the
current implementation. It is not a claim of production-grade key management.
For reporting vulnerabilities, see [SECURITY.md](../SECURITY.md).

## Related decisions

- [ADR-0006: Deterministic Identity and In-Memory Signing](./adr/0006-deterministic-identity.md)
- [ADR-0007: Ledger as Source of Truth and Safe Execution](./adr/0007-ledger-as-source-of-truth.md)
- [AGENTS.md](../AGENTS.md)

## Supported networks and mainnet refusal

Reseed supports `quickstart`, `testnet`, and `futurenet` only. Mainnet is not a
supported network.

Mainnet refusal is defense in depth:

- network names such as `mainnet`, `pubnet`, and `public` are rejected;
- the mainnet passphrase and its SHA-256 network ID are rejected;
- mainnet-like RPC hostnames are rejected;
- RPC passphrases reported by the node are checked against the expected
  non-mainnet passphrase;
- transaction builders and signing entrypoints validate the network again.

Passphrase checks are not a substitute for reviewing a manifest. Users are
responsible for confirming that they are operating against a test network.

## Test keys only

Reseed is designed for test-only keys. The deterministic seed is test entropy,
not a production secret. Do not use real funded keys, production credentials,
or mainnet passphrases with Reseed.

The `testOnly: true` marker on manifest seed configuration is required, and test
fixtures in this repository use clearly labeled test-only values. A test-only
label does not make a key safe to reuse on a funded account.

## Trust boundaries

- **`packages/stellar`** is the only package allowed to import
  `@stellar/stellar-sdk` or instantiate SDK keypairs. It owns network
  configuration, deterministic derivation, signing, RPC access, Friendbot
  access, and XDR encoding/decoding.
- **`packages/core`** is pure with respect to the Stellar SDK. It validates
  manifests, resolves references, plans the DAG, reconciles observations, and
  detects resets. It does not read `process.env` directly and does not hold
  secret keypairs.
- **`apps/cli`** orchestrates the packages, reads manifest and checkpoint
  files, prints human or JSON output, and maps failures to stable exit codes.
  It does not import the Stellar SDK directly.

## Key handling and signing

Deterministic account keys are derived ephemerally inside `packages/stellar`
using `reseed-kdf-v1`. Public APIs return public keys, signed XDR, or
submission outcomes; they do not return SDK `Keypair` instances, secret seeds,
or raw private key bytes.

Signing is in memory. Hardware wallets, HSMs, KMS integrations, interactive
prompts, and multi-party external signer workflows are not implemented.
Manifest accounts with `source: "external"` cannot be signed for by Reseed;
operations that require their signature fail before submission.

### Key zeroing is best-effort

Intermediate `Buffer` and `Uint8Array` values used for derivation and signing
are overwritten with `.fill(0)` in `finally` blocks. This is **best-effort
only**.

JavaScript strings such as a `rootSeed` are immutable, and V8 may copy or
retain transient buffers during UTF-8 transcoding, garbage collection, or
runtime internals. Userland `Buffer.fill(0)` therefore cannot guarantee
process-wide heap erasure. Do not represent Reseed as providing a cryptographic
zeroization guarantee. See ADR-0006 §3.3.

## Secret redaction

Human output, JSON output, diagnostics, error messages, and checkpoint writes
are intended to exclude:

- Stellar `S...` secret seeds;
- the in-memory root seed supplied for the current run;
- Bearer tokens and JWT-shaped tokens;
- URL userinfo credentials;
- URL query strings and fragments that may contain credentials;
- raw HTTP request/response objects and response bodies.

RPC URLs with query or fragment credentials are accepted for compatibility with
providers that use them, but those components are redacted from surfaced output.
RPC URL userinfo (`user:password@host`) and insecure remote HTTP are rejected.
Friendbot URLs reject userinfo, query strings, and fragments.

Checkpoints contain network and ledger metadata only. They do not contain seeds
or private keys. Checkpoint writes use an exclusive `0600` temporary file,
flush it, and atomically rename it into place; directory and symlink
destinations are refused.

## Ledger as source of truth

Local manifests and checkpoints are desired state and reset evidence, not proof
of ledger state. Reconciliation queries Stellar RPC before actions are taken.
Absent or unavailable observations are treated as `unknown`, never silently as
`missing`.

Payments are not inferred from recipient balances. Without transaction-specific
evidence, a payment remains `unknown` and is not automatically retried. Payment
operations require explicit `allowPayments: true` at the signing and submission
boundaries.

Reset detection is evidence-based. Missing accounts or contracts alone do not
prove a reset; conflicting ledger IDs, sequence regression, or other conflicting
history can. Detection can be inconclusive when RPC observations are
incomplete. Checkpoints assist recovery but never replace live RPC queries.

## Current execution limits

Phase 2 live execution is implemented. `reseed apply` is the canonical
execution command and `reseed seed` remains a deprecated alias delegating to
the exact same pipeline, safety controls, and exit codes (with a
`SEED_DEPRECATED` warning). Live execution signs in memory, persists durable
transaction-attempt evidence before submission, submits each transaction at
most once, performs read-only recovery observation for unresolved attempts,
and re-verifies against live RPC after execution. Ambiguous or timed-out
submissions are never automatically resubmitted; they remain unresolved until
transaction-specific evidence proves a terminal outcome.

Creating a claimable balance also requires payment authorization. The
classic batch builder, in-memory signer, executor and RPC submission paths
check it independently. When using the JavaScript API, pass
`allowPayments: true` at each of those boundaries only after reviewing the
operations. An unsigned single-operation preview needs no authorization.
Claiming an existing balance is a receipt under
[ADR-0009](adr/0009-claimable-balances.md).

Payments require explicit `--allow-payments` opt-in. Payment completion is
never inferred from account/trustline balances or memo equality. Payment
steps remain canonically `unknown` in reconciliation; under ADR-0007 D6.4
their `unknown` state is discharged **for checkpoint promotion only** when
every payment step has verified terminal-success evidence for its exact
current identity (current run or prior recorded lineage) and all non-payment
resources verify `present`. Verified `verify` cannot discharge payments
because it does not use the executor evidence store.

Network-reset recovery is explicit: the safe-abort default applies unless
`--accept-reset` (live `apply`/`seed` with `--checkpoint`) accepts a blocking
reset detection. Checkpoint promotion requires an explicit
`--write-checkpoint` plus successful post-execution verification; a failed or
incomplete run preserves the previous checkpoint bytes.

SAC deployment and multi-request steps remain unsupported in live execution
and halt safely with `UNSUPPORTED_EXECUTION` (`7`). The `heal` and `export`
commands are not implemented. Custom `.wasm` contract deployment and
invocation remain non-goals and out of scope.

Two limitations are explicitly disclosed:

- **Friendbot evidence:** Friendbot funding is submitted by the external
  faucet service, not by Reseed's executor, and is **not** recorded as durable
  transaction-attempt evidence. Funding is proven by returned account ID plus
  post-funding on-ledger `getAccountEntry` verification only.
- **Checkpoint durability:** checkpoint writes use a restrictive (`0600`)
  temporary file in the destination directory, file `fsync`, and atomic
  rename, but the checkpoint writer does **not** guarantee parent-directory
  metadata durability after power loss (directory synchronization is a
  separate hardening task). Atomic rename alone is not a power-loss
  durability guarantee.

## Pre-1.0 status

Reseed is pre-1.0. Interfaces, manifest fields, CLI output, and security
behavior may change. Security fixes are best effort and are applied to `main`
only. Do not treat this project as production wallet or key-management
software.
