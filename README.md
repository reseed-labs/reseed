# Reseed

Reseed is an open-source developer tool for deterministic Stellar test-environment fixtures. It declares desired state in a manifest, reconciles that state against live Stellar RPC ledger entries, executes supported classic operations safely, and recovers explicitly from network resets — without trusting local files as ledger truth.

Reseed is RPC-only (plus Friendbot funding on supported test networks), supports `quickstart`, `testnet`, and `futurenet` only, and refuses mainnet everywhere. It is an independent community project, not affiliated with the Stellar Development Foundation, and remains in the 1.0 release candidate stage.

**Release candidate `1.0.0-rc.1` is under review.** Use the source and local archives for development. See the [release decision](https://github.com/reseed-labs/reseed/issues/252), [candidate gates](docs/stable-release-candidate.md) and [contribution guide](CONTRIBUTING.md).

The candidate packages now use `@reseed-labs`. The command remains `reseed`. If you installed local archives under the earlier scope, follow the [package migration steps](docs/package-distribution.md#migration).

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## Quick Start

### Prerequisites

- Node.js `24.13.0` with npm `11.6.2` for canonical SDK preparation, Node.js `>= 22.13.0` for development and `>= 22.12.0` for packaged runtime
- Docker (only for the local Quickstart container and the E2E suite)

### 1. Install and build

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build
```

### 2. Start a local Quickstart network

Keep this shell open through cleanup. The first command saves the container ID so cleanup can target this instance even if its name is reused. Stop here if Docker reports an error.

```bash
container_id="$(docker run -d --rm \
  -p 127.0.0.1:8000:8000 \
  --name reseed-quickstart \
  docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b \
  --local --enable rpc)"
```

Wait for both RPC and Friendbot. RPC alone can report healthy during faucet startup. This local-only check uses fresh disposable test accounts separate from the fixture. Allow two minutes. Continue only after the readiness message.

```bash
node scripts/wait-quickstart.mjs
```

### 3. Preview and apply a fixture

Use a Bash or zsh shell with tracing disabled. This [fixture](examples/tutorials/local-fixture.json) creates two disposable accounts, a trustline and a data entry. Keep this shell open. The first two commands generate test-only entropy and select a new evidence directory. Reuse both throughout the run.

```bash
export RESEED_TEST_SEED="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
fixture_dir="$(mktemp -d)"
node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json
node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json
node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run
node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store "$fixture_dir/evidence.json"
```

Dry run reads the ledger and can build unsigned previews. Live apply funds missing accounts through Friendbot. If RPC has yet to confirm an operation, keep the evidence, wait for the next ledger and follow the [recovery procedure](docs/tutorial-local-fixture.md#apply-and-verify). Never discard pending evidence to force another submission.

### 4. Verify and repeat

After a successful apply, all resources should be present. The second apply should require no new submission.

```bash
node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc
node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store "$fixture_dir/evidence.json"
node apps/cli/dist/bin.js status examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store "$fixture_dir/evidence.json" --json
node apps/cli/dist/bin.js inspect --network quickstart --evidence-store "$fixture_dir/evidence.json" --json
```

Stop the disposable network when finished. Keep the evidence directory if you need to investigate a result.

```bash
docker stop "$container_id"
unset RESEED_TEST_SEED
```

**Preview only.** The separate [SAC example](examples/quickstart.manifest.json) contains an inline test-only seed. Use it for validation, planning and unsigned previews. Live application can fund the deployer before stopping at unsupported contract deployment with exit 7.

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

- [`apps/cli`](./apps/cli/README.md) (`@reseed-labs/cli`) — argument parsing, manifest/checkpoint I/O, orchestration, executor composition, evidence persistence, and human/JSON output with stable exit codes.
- [`packages/core`](./packages/core/README.md) (`@reseed-labs/core`) — SDK-independent manifest validation, deterministic DAG planning, ledger reconciliation, reset detection, and scheduler/executor policy including three-part payment identity and discharge logic.
- [`packages/stellar`](./packages/stellar/README.md) (`@reseed-labs/stellar`) — the sole Stellar SDK boundary: networks and RPC, deterministic derivation, base64 XDR codecs/builders, Friendbot funding, in-memory signing, and bounded transaction submission.

## Documentation

Start with the [local fixture tutorial](docs/tutorial-local-fixture.md) or [integration guide](docs/integration-guide.md). See the [documentation index](docs/index.md) for the full map.

- [Manifest Specification](./docs/manifest-specification.md) — v1 and v2 schemas, validation rules, and resource types. Version 2 adds offers, clawbacks, sponsorships and liquidity pools.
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

## Community

Visit the [Reseed website](https://reseed-labs.pages.dev/) or join the public community on [Discord](https://discord.gg/PJSZEvZmmr).
Use the [developer feedback form](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md)
or continue the [published feedback discussion](https://github.com/reseed-labs/reseed/discussions/278)
for integration or documentation feedback. Keep suspected vulnerabilities on the
[private security reporting channel](SECURITY.md#reporting-a-vulnerability).

## Current limitations & non-goals

- Live SAC deployment and multi-request steps are unsupported and halt with exit `7` after any preceding work. Custom `.wasm` deployment/invocation is out of scope.
- Payments remain `unknown` in ordinary reconciliation: balances cannot prove individual payment completion. The `verify` command likewise cannot discharge payments, even when a store is supplied for other resource checks. Path transfers also stay unknown after settlement and can produce a nonzero exit. Inspect the matching attempt before any further action.
- Friendbot requests are journaled before sending. Ledger verification establishes account existence and cannot prove the origin of funds.
- Checkpoint writes use a restrictive temporary file, file sync and atomic rename. Parent-directory sync is best effort.
- Non-goals: mainnet support, Horizon, custom smart contracts, chain indexers, dashboards, and contract upgrade history.
