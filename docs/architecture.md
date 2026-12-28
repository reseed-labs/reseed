# Architecture Overview

A contributor-facing map of Reseed: package boundaries, how a manifest flows
from CLI flag to submitted transaction, how evidence and checkpoints work,
and where to make a change. Deep references live in the linked package
READMEs, the [Manifest Specification](manifest-specification.md), the
[CLI Usage Guide](cli-usage.md), and [ADR-0006](adr/0006-deterministic-identity.md) /
[ADR-0007](adr/0007-ledger-as-source-of-truth.md) — this page is the map, not
a second copy of them.

## 1. Monorepo and package boundaries

```text
apps/cli (@reseed-labs/cli) ──────────────┐
  parses flags, I/O, orchestration,  │
  execution composition, evidence    ├─► packages/core (@reseed-labs/core)
  persistence, output/exit codes     │     schema, resolution, planning,
                                     │     reconciliation, reset detection,
packages/stellar (@reseed-labs/stellar) ◄─┘     scheduling/payment policy
  sole @stellar/stellar-sdk boundary:
  networks, RPC, Friendbot, derivation,
  XDR codecs/builders, signing
```

| Package | Depends on | Owns | Never does |
|---|---|---|---|
| `packages/stellar` (`@reseed-labs/stellar`) | `@stellar/stellar-sdk` (exact-pinned Fetch derivative of `17.5.0`) — the **only** package that may import it | Network registry + mainnet refusal, RPC client, Friendbot client, deterministic derivation (`reseed-kdf-v1`), base64 XDR codecs/builders, in-memory signing, bounded submission/polling | CLI parsing, manifest semantics, evidence persistence policy |
| `packages/core` (`@reseed-labs/core`) | `@reseed-labs/stellar` only | Manifest schema (`schema.ts`), reference resolver, DAG planner, reconciler, reset detector, executor policy/evidence contract (`executor.ts`: payment identity, attempt history, scheduling) | Never imports the SDK directly, never reads env/files in the schema layer, never signs or submits |
| `apps/cli` (`@reseed-labs/cli`) | `@reseed-labs/core` + `@reseed-labs/stellar` | Argument parsing, manifest/checkpoint I/O, live-pipeline gates (Friendbot funding, evidence preflight), execution composition/mapping, transaction adapter + runner, filesystem evidence store, human/JSON output and exit codes | Never imports the SDK directly (governance-tested) |

Repository root also holds `schemas/` (published JSON Schema),
`examples/` (manifests + recipes), `docs/` (this guide set), `scripts/`
(standalone tooling: doc-drift checker), and `test/` (governance, drift,
recipes, and Quickstart E2E harness suites).

## 2. Manifest flow

```text
reseed <command> <manifest>
  │
  ├─ parse          apps/cli parser.ts            (validate/plan/apply/seed/verify; seed = deprecated alias)
  ├─ profile        core project.ts               (optional confined imports, overlays and public variables)
  ├─ schema         core schema.ts                (strict shapes/enums; no coercion)
  ├─ resolve        core resolver.ts              (global alias table, canonical identities)
  ├─ plan           core planner.ts               (deterministic DAG + waves)
  ├─ reconcile      core reconciler.ts            (desired vs ledger via injected RPC reader)
  ├─ reset check    core reset-detector.ts        (checkpoint continuity; --accept-reset is explicit)
  ├─ (live only) Friendbot funding of missing fund steps   apps/cli cli.ts
  ├─ schedule       core executor.ts              (policy gates: unknown resources, payment opt-in/identity/history)
  ├─ compose/map    apps/cli execution-requests + executor-composition.ts
  ├─ build          stellar transactions.ts       (unsigned builders)
  ├─ sign           stellar signing.ts            (in-memory only; keys never leave the boundary)
  ├─ evidence       apps/cli executor-evidence-store.ts (intent persisted BEFORE send)
  ├─ submit once    stellar rpc-client.ts         (zero automatic retries)
  ├─ observe        getTransaction polling  (bounded; ambiguous stays ambiguous)
  └─ verify/promote re-reconcile + payment discharge → checkpoint write (atomic, last)
```

Key properties of the flow:

- **Ledger is truth.** Reconciliation reads live RPC ledger entries; local
  files (manifests, checkpoints, evidence) are intent/history, never proof
  of ledger state. Payments are canonically `unknown` in reconciliation
  because balances cannot prove individual transfers.
- **Dry-run** (`apply`/`seed --dry-run`) builds unsigned previews and exits
  non-zero on unknown/blocking state; it never funds, signs for submission,
  writes evidence, or writes checkpoints.
- **`validate` and `plan`** are offline unless `plan --checkpoint` is given
  (RPC reset check only). **`verify`** is read-only reconciliation.

## 3. Executor, evidence, and checkpoints

- **Payment identity** (`packages/core/src/executor.ts`): every payment step
  gets a three-part identity — logical intent, occurrence ID, and payload
  fingerprint — so retries, renames, and payload edits are detected instead
  of silently re-executed. New attempts require explicit authorization
  (`--allow-payments` at the CLI; policy bases are evaluated in core).
- **Attempt evidence**: each attempt moves through explicit stages
  (prepared → submitted → observed, with send/get statuses). History is
  validated (`validateAttemptHistory`, `transitionAttempt`); terminal stages
  are immutable and unresolved attempts block further payment mutation until
  resolved read-only. Evidence records must never contain secrets or
  signed/unsigned XDR (`assertEvidenceRecordSafe`).
- **Evidence store** (`apps/cli/src/executor-evidence-store.ts`): durable
  JSON file with lock file and atomic writes; required for live execution
  (preflighted before any Friendbot or executor mutation). Intent is
  persisted before submission; submission is at-most-once per attempt.
- **Checkpoint promotion**: a `LedgerCheckpoint` (network, passphrase,
  ledger sequence/id, close time) is written only after clean post-run
  verification. For payment manifests, ADR-0007 D6.4 additionally requires
  verified terminal-success evidence for every current payment identity
  (`evaluatePaymentDischarge` in `executor-composition.ts`); promotion never
  rewrites canonical payment status. Failed/incomplete runs preserve the
  previous checkpoint bytes.

## 4. Where to make a change

| Concern | Start in | Primary tests |
|---|---|---|
| Manifest fields, types, schema rules | `packages/core/src/manifest.ts` + `schema.ts`, then published JSON Schema + spec together (see spec §8) | `packages/core/test/manifest.test.ts`, `json-schema-parity.test.ts`, `validation-diagnostics.test.ts` |
| Reference/resolver diagnostics | `packages/core/src/resolver.ts` | `packages/core/test/resolver-diagnostics.test.ts` |
| DAG planning/waves | `packages/core/src/planner.ts` | `packages/core/test/planner.test.ts` |
| Reconciliation / reset detection | `packages/core/src/reconciler.ts` / `reset-detector.ts` | `packages/core/test/reconciler.test.ts`, `reset-detector.test.ts` |
| Payment policy, scheduling, evidence contract | `packages/core/src/executor.ts` | `packages/core/test/executor.test.ts` |
| CLI flags, gates, output, exit codes | `apps/cli/src/parser.ts`, `cli.ts`, `seed-helpers.ts` | `apps/cli/test/cli.test.ts`, `cli-error-messages.test.ts`, `cli-json-snapshots.test.ts` |
| Execution mapping, adapter, runner, evidence store | `apps/cli/src/execution-requests.ts`, `executor-transaction-adapter.ts`, `executor-runner.ts`, `executor-evidence-store.ts`, `executor-composition.ts` | Same-named suites under `apps/cli/test/` |
| RPC, builders, signing, derivation, XDR | `packages/stellar/src/` (`rpc-client`, `transactions`, `signing`, `derivation`, `xdr`, `networks`, `friendbot`) | `packages/stellar/test/` |
| Examples and recipes | `examples/manifests/`, `examples/recipes/` | `packages/core/test/example-manifests.test.ts`, `test/recipes-ci.test.ts` |
| Cross-cutting governance | `test/governance-boundaries.test.ts`, `AGENTS.md` | `npm run check` |

Not yet wired: `apps/cli/src/paths.ts` provides pure path-normalization
helpers (tested in `apps/cli/test/windows-paths.test.ts`) for a future
CLI-adoption follow-up.

## 5. Invariants worth knowing

- Mainnet is refused everywhere: schema network enum, network resolution,
  derivation, building, signing, RPC/Friendbot URL checks, and checkpoints.
- RPC only (base64 XDR; never RPC JSON views), no Horizon.
- Secrets never surface: diagnostics, errors, JSON/human output, evidence,
  and checkpoints are sanitized/redaction-tested.
- `unknown` is never success, and ambiguous submissions are never
  automatically resubmitted.
- Payments require explicit authorization at every layer
  (`--allow-payments` → scheduler policy → adapter → stellar boundary).

## 6. Deeper references

- Packages: [core](../packages/core/README.md),
  [stellar](../packages/stellar/README.md),
  [cli](../apps/cli/README.md)
- [Manifest Specification](manifest-specification.md) ·
  [CLI Usage Guide](cli-usage.md) ·
  [Error-Code Registry](error-codes.md) ·
  [Security Model](security-model.md)
- [ADR-0006 Deterministic Identity](adr/0006-deterministic-identity.md) ·
  [ADR-0007 Ledger as Source of Truth](adr/0007-ledger-as-source-of-truth.md)
- Suites and local recovery: the Testing & Troubleshooting guide
  (`docs/testing-and-troubleshooting.md`, landing with its Phase 5 PR) ·
  [Quickstart & CI Guide](quickstart-ci.md)
# Clawback transaction primitives

The Stellar package can build unsigned `clawback` and `clawbackClaimableBalance` operations. Both require `allowPayments` when signing, submitting, or building a multi-operation transaction. Manifest v2 plans include clawback declarations. The executor requires payment opt-in, a live clawback-enabled target owned by the issuer, and durable attempt evidence. Successful burns are bound to the exact transaction envelope and result before being treated as complete. A clawback burns assets and requires the issuer as the operation source. Claimable balance clawback requires the exact balance ID.

See the [Stellar clawback guide](https://developers.stellar.org/docs/build/guides/transactions/clawbacks) for protocol requirements.

### Sponsored reserve builders

The Stellar package exposes `buildSponsoredTransaction` for a single reserve-creating operation inside an atomic begin/operation/end window. The sponsor is the transaction source and the beneficiary signs the end operation. Account creation may use a zero starting balance. Trustlines, data entries, signer additions, new offers and claimable balances can be built inside the window.

`buildRevokeSponsorshipTransaction` accepts an exact account, trustline, offer, data, claimable balance, pool or signer target. Its caller must verify the current sponsor and ledger entry before submission. Both builders require `allowPayments` and the signing and submission boundaries enforce the same opt-in. The manifest executor supports atomic creation windows with durable evidence. Manifest revocations require verified creation and revocation evidence.

See the [Stellar sponsored reserves guide](https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves).

Manifest v2 sponsorship declarations attach sponsor and beneficiary metadata to an existing reserve-creating plan step. The planner preserves its identifier and adds the sponsor dependency. Execution requires payment opt-in and verified atomic transaction history. RPC `getLedgerEntries` returns `LedgerEntryData`, which does not expose the enclosing ledger entry's sponsorship extension. See [getLedgerEntries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries).

## Liquidity pool ledger inspection

The Stellar boundary derives constant-product pool IDs from canonically ordered reserve assets and the protocol fee. It reads pool entries and pool share trustlines by exact RPC ledger key. Pool shares have a separate decoded type because they cannot be transferred as classic assets. Pool entry decoding verifies that the ID matches the reserve assets and fee.

See [Stellar liquidity pools](https://developers.stellar.org/docs/learn/fundamentals/liquidity-on-stellar-sdex-liquidity-pools) and [RPC ledger entries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries). These ledger primitives provide inspection only. Pool deposits and withdrawals require separate execution and evidence handling.

The Stellar package also builds unsigned pool share trustline changes, deposits and withdrawals. Deposit price bounds use positive integer ratios in canonical asset order. Withdrawals specify a share amount and minimum reserve amounts. Signing and submission of deposits and withdrawals require explicit payment authorization. These builders do not provide manifest execution or establish transaction completion.

Pool operation evidence is verified against the signed envelope, transaction hash, successful result and exact declared operation. A share balance change cannot establish which operation occurred. See [RPC getTransaction](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction).
