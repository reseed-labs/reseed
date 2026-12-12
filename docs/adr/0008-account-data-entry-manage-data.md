# ADR-0008: Account Data Entries via `manageData`

**Status:** Proposed
**Date:** 2026-12-12
**Scope:** Phase 6 (Classic Account Data Management)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md), [ADR-0006: Deterministic Identity and In-Memory Signing](./0006-deterministic-identity.md), [ADR-0007: Ledger as Source of Truth and Safe Execution](./0007-ledger-as-source-of-truth.md)

---

## 1. Context

Phase 2 delivered classic execution (accounts, trustlines, account options,
payments) behind the `packages/stellar` SDK boundary, and Phase 6 now adds
account data management: declarative per-account name/value entries,
inspected via Stellar RPC `getLedgerEntries`, reconciled against desired
state, and mutated only through the existing evidence-backed executor.
Issue #31 originally blocked this work pending a consumer and an approving
ADR; the consumer is now roadmap Phase 6 itself (manifest `dataEntries`,
planner steps, reconciler comparison, CLI execution), so this ADR resolves
that prerequisite for DataEntry only. Claimable balances remain deferred:
ADR-0009 (Phase 7) owns their contract, including the unresolved
Horizon-free `ClaimableBalanceID` reconciliation question, and nothing here
authorizes shipping claimable-balance codecs ahead of that decision.

Official semantics ([ManageData operation](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations)):
sets, modifies, or deletes a data entry on the operation source account.
Name is a string up to 64 bytes; value is optional binary data up to
64 bytes — absent value deletes the existing entry. Threshold is Medium;
result type is `ManageDataResult` (including `MANAGE_DATA_INVALID_NAME`,
`MANAGE_DATA_NAME_NOT_FOUND` on deleting a missing entry, and
`MANAGE_DATA_LOW_RESERVE` when a new subentry exceeds reserves).

## 2. Decisions

### D1: Scope split from #31

ADR-0008 covers DataEntry/`manageData` only, implemented by Phase 6
children in this order: stellar codec (D2) → stellar unsigned builder (D3)
→ core manifest contract (D4) → planner/reconciler (D5) → CLI execution
wiring (D6). ClaimableBalance codecs/builders wait for ADR-0009;
`decodeLedgerEntryDataBase64` keeps rejecting `claimableBalance` with
`UnsupportedLedgerEntryError` until then.

### D2: Stellar codec contract (`packages/stellar`)

- `buildDataLedgerKeyBase64(accountId, name)` returns canonical base64
  `LedgerKey.data`. It validates the account id with the existing public-key
  guard and requires the UTF-8 **byte** length of `name` to be within
  `0..64` (protocol-faithful: the empty name is permitted at this layer;
  the manifest layer in D4 is stricter).
- A new decoded variant joins the existing `LedgerEntryData` union:
  `DecodedDataEntry { kind: "data", accountId, name, valueBase64, valueUtf8? }`.
  `valueBase64` is the canonical base64 of the raw entry bytes and is always
  present (a data entry's value may be empty). `valueUtf8` is present only
  when the bytes are valid UTF-8 **and** round-trip losslessly; binary
  values decode successfully without it. Decoding never throws solely
  because a value is not valid UTF-8.
- Bounds are enforced at the codec boundary with sanitized
  `InvalidInputError`s (static messages, no value echo): name `0..64`
  UTF-8 bytes, decoded value `0..64` bytes when constructing keys/values
  through builders (D3). RPC-decoded entries are reported as observed;
  oversized on-ledger values cannot exist under protocol rules.

### D3: Unsigned builder contract (`packages/stellar`)

- `buildManageDataTransaction` follows the existing builder pattern:
  network validated first (mainnet refusal before any source-account RPC
  access), then fee/timeout parsing, then operation preparation (name/value
  validation, D2 bounds), then source resolution (snapshot or RPC), returning
  the SDK-free unsigned DTO with `operationType: "manageData"`.
- Input value is byte-oriented: `valueBase64?: string | null`. A string is
  canonical-base64-decoded and must decode to `<= 64` bytes. `undefined` or
  `null` means **delete** (operation carries no value), matching protocol
  semantics. UTF-8 convenience encoding belongs to the core consumer (D4),
  keeping the stellar primitive faithful for binary values read back via RPC.
- `"manageData"` joins `ClassicOperationInput` / `buildClassicOperationsTransaction`
  like other classic operations. It is not a payment: no `--allow-payments`
  interaction, no payment identity, and no balance-inference reconciliation.
  Building remains unsigned and unsubmitted; signing/submission stay behind
  the existing stellar + executor boundaries (ADR-0006/0007 unchanged).

### D4: Manifest representation (core consumer recommendation)

Adopt a top-level array, consistent with `trustlines`/`payments`/`sacs`:

```json
{
  "dataEntries": [
    { "account": "registry", "name": "project", "value": "reseed" },
    { "account": "registry", "name": "legacy-flag", "value": null }
  ]
}
```

- `account`: account alias reference, resolved like trustline accounts.
- `name`: non-empty manifest key, `<= 64` UTF-8 bytes (core layer is
  stricter than the stellar empty-name allowance).
- `value`: UTF-8 string `<= 64` bytes to set/update, or explicit `null` to
  delete. The key is required in the schema so set-vs-delete intent is
  always explicit; absent is a schema error, never an implicit delete.
- Violations produce a dedicated schema diagnostic (proposed
  `INVALID_DATA_ENTRY`), registered in the error-code registry when the
  core child lands (Phase 3 registry maintenance rules).
- Planner step IDs are index-based (`data:<index>`), like trustline/payment/
  SAC steps, so names containing separators/colons can never collide or
  require escaping.

Rejected alternative: nested `accounts[].data` name→value maps. JSON object
duplicate keys collapse silently in JavaScript parsers (undetectable by a
strict validator), ordering is implicit, and delete intent is less explicit;
the array form detects duplicates deterministically and matches the
existing resource model.

### D5: Reconciliation semantics

Data entries reconcile per `(account, name)` against `LedgerKey.data`
reads, comparing canonical decoded bytes (never normalized strings):

| Desired | Observed | Status | Action |
|---|---|---|---|
| set value `V` | absent | `missing` | `manageData` set |
| set value `V` | equal bytes | `present` | none |
| set value `V` | different bytes | `drifted` | `manageData` update |
| delete (`null`) | present | `drifted` | `manageData` delete |
| delete (`null`) | absent | `present` | none |
| any | RPC failure/incomplete observation | `unknown` | none (blocking, never success) |

Steps depend on their target account step (creation/funding must land
first), mirroring trustlines. Multiple entries on one account are
independent steps ordered by declaration index.

### D6: Execution safety

`manageData` mutations follow ADR-0007 D3/D6 unchanged: explicit
authorization boundaries as for other classic operations (Medium threshold
per official docs — the ledger-authorization evaluator must classify
`manageData` accordingly in the CLI child), intent persisted before send,
at-most-once submission, no automatic resubmission, and ambiguous outcomes
remain unresolved until transaction-specific evidence terminates. A
terminal `MANAGE_DATA_NAME_NOT_FOUND` on delete surfaces through the
existing terminal-failure evidence handling and is never retried
automatically. Dry-run previews unsigned `manageData` operations like other
classic operations.

## 3. Consequences

### Positive

- Unblocks the Phase 6 consumer chain (core contract → planner/reconciler →
  CLI) with the stellar contract pinned first, ending #31's speculative-codec
  concern: every DTO/builder has a named consumer in this phase.
- Byte-faithful stellar layer (base64 in/out) with UTF-8 convenience at the
  manifest layer keeps binary RPC values lossless while manifests stay
  authorable.
- Reconciliation reuses the ledger-as-truth classification and executor
  evidence machinery; no new execution semantics are invented.

### Trade-offs

- Protocol bounds are small (name and value each at most 64 bytes): data
  entries suit flags/metadata, not bulk configuration — larger payloads
  remain off-chain by design.
- Index-based step IDs (`data:<index>`) are less self-describing in logs
  than name-based IDs; the name remains available in step payloads/
  diagnostics.
- Two-layer value encoding (manifest UTF-8 string ↔ base64 bytes) needs
  careful tests around non-ASCII values and invalid UTF-8 read-back
  (`valueUtf8` omitted) in the implementation children.
