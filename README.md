# Reseed

Reseed is an open-source developer tool for deterministic Stellar test-environment fixtures. It declares desired state in a manifest, reconciles that state against live Stellar RPC ledger entries, executes supported classic operations safely, and recovers explicitly from network resets — without trusting local files as ledger truth.

Reseed is RPC-only (plus Friendbot funding on supported test networks), supports `quickstart`, `testnet`, and `futurenet` only, and refuses mainnet everywhere. It is an independent community project, not affiliated with the Stellar Development Foundation, and remains in the 1.0 release candidate stage.

**Status:** 1.0 release candidate, pending release approval. The [roadmap assessment](docs/roadmap/audits/updated-roadmap-assessment-2026-12-18.md) tracks implemented work, open PRs and remaining gates.

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## Quick Start

### Prerequisites

- Node.js `>= 22.13.0` for development, `>= 22.12.0` for packaged runtime
- Docker (only for the local Quickstart container and the E2E suite)

### 1. Install and build

```bash
npm ci
npm run build
```

### 2. Start a local Quickstart network

```bash
docker run -d --rm \
  -p 127.0.0.1:8000:8000 \
  --name reseed-quickstart \
  docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b \
  --local --enable rpc
```

Wait until the RPC endpoint responds before running live RPC commands:

```bash
curl -s http://127.0.0.1:8000/rpc -d '{"jsonrpc":"2.0","id":1,"method":"getHealth","params":[]}'
```

When you are done:

```bash
docker stop reseed-quickstart
```

### 3. Validate, verify & preview the example manifest

[`examples/quickstart.manifest.json`](./examples/quickstart.manifest.json) uses an inline **test-only** seed — never reuse it for funded accounts or production keys. It also declares a native SAC deployment step and a Friendbot-funded deployer account. Do **not** run live `apply` against this fixture: live execution would Friendbot-fund and verify the deployer account first, then halt with exit `7` at the unsupported SAC step — leaving a half-applied fixture behind. Restrict this example to `validate`, `plan`, `verify`, and `apply --dry-run`:

```bash
node ./apps/cli/dist/bin.js validate --manifest ./examples/quickstart.manifest.json
node ./apps/cli/dist/bin.js plan --manifest ./examples/quickstart.manifest.json
node ./apps/cli/dist/bin.js verify --manifest ./examples/quickstart.manifest.json --rpc-url http://127.0.0.1:8000/rpc
node ./apps/cli/dist/bin.js apply --manifest ./examples/quickstart.manifest.json --rpc-url http://127.0.0.1:8000/rpc --dry-run
```

`--dry-run` previews reconciliation and unsigned transactions without calling Friendbot or submitting anything.

For a manifest whose operations are all supported live (no SAC deployment or multi-request steps), live execution additionally requires a durable evidence store:

```bash
node ./apps/cli/dist/bin.js apply \
  --manifest ./your-manifest.json \
  --evidence-store ./evidence.json \
  --rpc-url http://127.0.0.1:8000/rpc
# Add --allow-payments only if the manifest deliberately contains payments.
```

For a runnable local fixture with trustlines, data entries, reporting and recovery, follow the [local fixture tutorial](docs/tutorial-local-fixture.md).

## Commands at a glance

| Command | Purpose |
|---|---|
| `init` / `export` | Create a project or export a resolved manifest |
| `validate` / `resolve` | Offline validation and profile resolution |
| `diff` / `doctor` | Compare plans or check the runtime and RPC identity |
| `status` | Read live ledger status |
| `plan` | Deterministic execution planning; optionally checks a checkpoint against live RPC |
| `inspect` / `recover` | Inspect evidence and explicitly resolve or migrate it |
| `verify` | Read-only reconciliation of the manifest against live RPC state |
| `apply` | Canonical execution pipeline: reconcile, fund, execute, re-verify |
| `seed` | Deprecated alias for `apply` (identical behavior, plus a deprecation warning) |

See the [CLI Usage Guide](./docs/cli-usage.md) for the full flag matrix, checkpoint and reset-recovery behavior, JSON output, and exit codes.

## Safety model

Reseed treats the ledger — not local files — as the source of truth:

- **Mainnet is refused** in validation, planning, RPC configuration, signing, and execution.
- **Payments are opt-in.** Live payment execution requires `--allow-payments`; payment completion is never inferred from balances or memos, and payment steps remain canonically `unknown` in reconciliation.
- **Evidence before submission.** Each executor transaction's intent is durably recorded before it is sent. Submission is single-shot per attempt; ambiguous outcomes are never automatically resubmitted and block further mutation until resolved read-only.
- **Reset recovery is explicit.** Reset detection aborts safely by default; `--accept-reset` is the deliberate opt-in to recover against live state after a blocking detection (`inconclusive` results are never accepted).
- **Checkpoints promote last.** For live `apply`, a checkpoint is written only after successful execution and fresh post-execution verification; the read-only `verify` command can also write one after clean reconciliation when given `--write-checkpoint` explicitly. For payment manifests, ADR-0007 D6.4 additionally requires verified terminal-success evidence for every payment identity before promotion through live execution (`verify` itself cannot discharge payments). A failed or incomplete run preserves the previous checkpoint bytes.

See [ADR-0007](./docs/adr/0007-ledger-as-source-of-truth.md) and the [Security Model](./docs/security-model.md) for details and disclosed limitations.

## Architecture

Reseed is a strict three-layer TypeScript monorepo:

- [`apps/cli`](./apps/cli/README.md) (`@reseed/cli`) — argument parsing, manifest/checkpoint I/O, orchestration, executor composition, evidence persistence, and human/JSON output with stable exit codes.
- [`packages/core`](./packages/core/README.md) (`@reseed/core`) — SDK-independent manifest validation, deterministic DAG planning, ledger reconciliation, reset detection, and scheduler/executor policy including three-part payment identity and discharge logic.
- [`packages/stellar`](./packages/stellar/README.md) (`@reseed/stellar`) — the sole Stellar SDK boundary: networks and RPC, deterministic derivation, base64 XDR codecs/builders, Friendbot funding, in-memory signing, and bounded transaction submission.

## Documentation

Start with the [local fixture tutorial](docs/tutorial-local-fixture.md) or [integration guide](docs/integration-guide.md). See the [documentation index](docs/index.md) for the full map.

- [Manifest Specification](./docs/manifest-specification.md) — v1 and v2 schemas, validation rules, and resource types. Version 2 adds offer declarations for offline validation only.
- [CLI Usage Guide](./docs/cli-usage.md) — canonical `apply` (and deprecated `seed` alias) reference: flags, dry-run vs live execution, evidence store, checkpoints, reset recovery, and exit codes.
- [Quickstart & CI Guide](./docs/quickstart-ci.md) — pinned Quickstart Docker setup, E2E execution, cleanup, and CI workflows.
- [GitHub Actions Integration Design](./docs/github-actions-integration-design.md) — validation action and reusable workflow guidance.
- [Architecture Overview](./docs/architecture.md) — package boundaries, manifest flow, executor/evidence model, and where to make changes.
- [Testing & Troubleshooting](./docs/testing-and-troubleshooting.md) — running the suites and fixing common local failures.
- [Security Model](./docs/security-model.md) — trust boundaries, key handling, redaction, and honest limitations.
- [Example Quickstart Manifest](./examples/quickstart.manifest.json) — quickstart-only fixture for validate/plan/verify/dry-run (see the SAC caveat above).
- [Contributing](./CONTRIBUTING.md) — setup, checks, pull-request and test-quality expectations.
- [Security Policy](./SECURITY.md) — how to report vulnerabilities.
- [Backlog Index](./docs/wave-backlog/INDEX.md) — planned work, dependencies, and file ownership.
- [ADR-0006: Deterministic Identity and In-Memory Signing](./docs/adr/0006-deterministic-identity.md)
- [ADR-0007: Ledger as Source of Truth and Safe Execution](./docs/adr/0007-ledger-as-source-of-truth.md)
- [ADR-0008: Account Data Entries via `manageData`](./docs/adr/0008-account-data-entry-manage-data.md)
- [ADR-0009: Claimable Balances](./docs/adr/0009-claimable-balances.md)
- Historical records: [ADR-0000 gap memo](./docs/adr/0000-gap-memo.md) and [ADR-0001 Phase 1 plan](./docs/adr/0001-phase1-plan.md) describe the project's origins and are not current-status documents.

## Testing

```bash
# Typecheck, lint, and offline unit/governance tests (no Docker required)
npm run check

# TypeScript build
npm run build

# Offline example validation and documentation drift check
npm run validate:examples
node scripts/check-docs-drift.mjs

# Disposable Docker Quickstart E2E suite (Docker required)
npm run test:e2e
```

## Current limitations & non-goals

- Live SAC deployment and multi-request steps are unsupported and halt safely (exit `7`); custom `.wasm` deployment/invocation is out of scope.
- Payments remain `unknown` in ordinary reconciliation: balances cannot prove individual payment completion. The `verify` command likewise cannot discharge payments, because it does not use the executor evidence store.
- Friendbot requests are journaled before sending. Ledger verification establishes account existence and cannot prove the origin of funds.
- Checkpoint writes use a restrictive temporary file, file sync and atomic rename. Parent-directory sync is best effort.
- Non-goals: mainnet support, Horizon, custom smart contracts, chain indexers, dashboards, and contract upgrade history.
