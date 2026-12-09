# Reseed

Reseed is an open-source Stellar and Soroban developer tool built for `quickstart`, `testnet`, and `futurenet` networks using Stellar RPC.

Reseed is an independent community project and is not affiliated with the Stellar Development Foundation.

Status: Phase 2 in progress — library signing and RPC submission are implemented; CLI execution wiring is pending.

## Supported Networks & Scope

- **Supported networks:** `quickstart`, `testnet`, and `futurenet` only.
- **Mainnet refusal:** Mainnet passphrases are refused across validation, planning, RPC guards, and CLI execution.
- **RPC only:** Reseed communicates exclusively over Stellar RPC (plus Friendbot HTTP funding for supported test networks) and introduces no Horizon dependency.

## Architecture Overview

Reseed is structured as a strict three-layer TypeScript monorepo:

- [`apps/cli`](./apps/cli/README.md) (`@reseed/cli`) — Parses CLI arguments, loads manifests and checkpoints, prints human-readable or `--json` diagnostics, enforces stable exit codes (`0`–`7`), and orchestrates `@reseed/core` and `@reseed/stellar` without direct Stellar SDK imports.
- [`packages/core`](./packages/core/README.md) (`@reseed/core`) — Validates Manifest v1 files, resolves aliases and deterministic identities, compiles deterministic DAG execution plans, reconciles desired state against RPC ledger observations, and detects network resets.
- [`packages/stellar`](./packages/stellar/README.md) (`@reseed/stellar`) — Encapsulates `@stellar/stellar-sdk` for network profiles, `reseed-kdf-v1` deterministic account derivation, canonical asset/SAC IDs, Stellar RPC calls, Friendbot funding, unsigned transaction envelope construction, in-memory signing, and bounded RPC submission.

## Documentation

- [Manifest Specification](./docs/manifest-specification.md) — Manifest v1 schema, validation rules, alias resolution, deterministic identity, and examples.
- [CLI Usage Guide](./docs/cli-usage.md) — `validate`, `plan`, `verify`, and `seed` command reference, flags, `--json` output, checkpointing, and exit codes.
- [Quickstart & CI Guide](./docs/quickstart-ci.md) — Local pinned Quickstart Docker setup, E2E test execution, reset detection/recovery, and GitHub Actions CI workflows.
- [Example Quickstart Manifest](./examples/quickstart.manifest.json) — A runnable, quickstart-only manifest using an inline test-only seed.
- [Security Model](./docs/security-model.md) — Trust boundaries, key handling, redaction, and honest security limits.
- [Phase 1 Implementation Plan ADR](./docs/adr/0001-phase1-plan.md) — Architectural decisions, task breakdown, and dependency pins.
- [ADR-0006: Deterministic Identity and In-Memory Signing](./docs/adr/0006-deterministic-identity.md) — Key encapsulation, in-memory signing, and best-effort zeroing limits.
- [ADR-0007: Ledger as Source of Truth and Safe Execution](./docs/adr/0007-ledger-as-source-of-truth.md) — Payment safety, reset recovery, and execution boundaries.

## Quick Start

### Prerequisites

- Node.js `>= 22.12.0`
- Running Docker daemon (required only for `npm run test:e2e`)

### Install, Check & Build

```bash
npm ci
npm run check
npm run build
```

### Validate, Plan, Verify & Seed

The example manifest is quickstart-only and uses an inline **test-only** seed.
Never reuse it for funded accounts or production keys.

```bash
node ./apps/cli/dist/bin.js validate --manifest ./examples/quickstart.manifest.json
node ./apps/cli/dist/bin.js plan --manifest ./examples/quickstart.manifest.json
node ./apps/cli/dist/bin.js verify --manifest ./examples/quickstart.manifest.json --rpc-url http://localhost:8000/rpc
node ./apps/cli/dist/bin.js seed --manifest ./examples/quickstart.manifest.json --rpc-url http://localhost:8000/rpc --dry-run
```

## Verification & Local Testing

### Unit Tests, Typecheck, and Governance Checks (No Docker Required)

```bash
npm run check
npm run build
```

### Disposable Quickstart E2E Suite (Requires Docker)

The E2E suite ([quickstart-reset-recovery.e2e.ts](./test/e2e/quickstart-reset-recovery.e2e.ts)) exercises the compiled CLI against disposable local `docker.io/stellar/quickstart` containers pinned by SHA-256 digest (`sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b`):

```bash
npm run build
npm run test:e2e
```

## Current Limitations & Explicit Non-Goals

Current execution covers Friendbot funding, RPC ledger verification, idempotent re-seeding, reset detection/recovery, secret redaction, unsigned `TransactionEnvelope` generation for dry-runs (`createAccount`, `setOptions`, `changeTrust`, `deploySac`), and live execution through the executor composition (in-memory signing, durable intent-first evidence, exactly-once submission) via canonical `reseed apply` (`reseed seed` remains as a deprecated alias).

Explicit current limitations and non-goals:

- **Live `apply` execution is wired through the executor composition:** `reseed apply` (canonical; `reseed seed` is a deprecated alias emitting `SEED_DEPRECATED`; live mode requires `--evidence-store <path>`) funds via Friendbot when needed, then executes scheduled steps through the composition/runner/adapter stack and re-verifies against live RPC. Unsupported operations (SAC deployment, multi-request steps) halt safely with exit `7`. The CLI `heal` and `export` commands are not implemented, `--accept-reset` provides explicit live recovery after a blocking reset detection (safe-abort remains the default without it; `inconclusive` results are never accepted), and payment-manifest checkpoint promotion requires ADR-0007 D6.4 discharge: every payment step must have verified terminal-success evidence for its exact current identity (current run or prior recorded lineage in the same evidence store) with all non-payment resources verified `present`, while payment steps themselves remain canonically `unknown`.
- **No automatic payment verification:** Payments are classified conservatively as `unknown` during ledger-as-truth reconciliation because current ledger balances cannot prove individual payment transfers occurred.
- **Non-goals:** Custom `.wasm` smart contract deployment or invocation, chain indexers, dashboards, contract upgrade history, Horizon support, and mainnet support.
