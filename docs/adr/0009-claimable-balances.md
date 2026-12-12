# ADR-0009: Claimable Balances

**Status:** Proposed
**Date:** 2026-12-12
**Scope:** Phase 7 (Claimable Balance Management)
**Related:** [AGENTS.md](../../AGENTS.md), [ADR-0001: Phase 1 Plan](./0001-phase1-plan.md), [ADR-0006: Deterministic Identity and In-Memory Signing](./0006-deterministic-identity.md), [ADR-0007: Ledger as Source of Truth and Safe Execution](./0007-ledger-as-source-of-truth.md), ADR-0008 (Account Data Entries, Phase 6)

---

## 1. Context

Phase 6 (ADR-0008) added account data entries. Phase 7 now adds claimable
balances: value locked in a `ClaimableBalanceEntry` at creation, released to
a claimant when its predicate evaluates true at claim time. Official
semantics ([Claimable Balances guide](https://developers.stellar.org/docs/build/guides/transactions/claimable-balances)
and [list of operations](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations)):

- **Create** (Medium threshold): asset + amount + 1–10 claimants
  (`claimants<10>` in the entry struct). Returns a BalanceID in the
  operation result.
- **Claim** (Low threshold): loads the entry by BalanceID, finds the
  operation source among claimants, evaluates that claimant's predicate,
  and deletes the entry on success. Claimants generally need a trustline
  for non-native assets before claiming.
- **BalanceID**: v0 only — a 4-byte type discriminator plus a 32-byte
  SHA-256 hash (72 hex characters in XDR hex form). It is *predictable*:
  the pinned JS SDK derives it from the unsigned transaction
  (`Transaction.getClaimableBalanceId(opIndex)`), and the official guide
  demonstrates the predicted ID matching the result-derived ID.
- **Predicates** are recursive: `unconditional`, `beforeAbsoluteTime`
  (Unix seconds), `beforeRelativeTime` (seconds after entry creation),
  `and`, `or`, `not`.
- An unclaimed entry sits on the ledger (and reserves) forever; the guide's
  recommended safety net is including the creator as a later claimant.

The engineering challenge (roadmap §10): BalanceIDs depend on transaction
identity/lifecycle, so Reseed must not assert deterministic resource
identity without tying it to transaction evidence. Inspection must also be
Horizon-free: entries are read by exact `LedgerKey.claimableBalance`
BalanceID — there is no listing/search requirement in this design.

## 2. Decisions

### D1: Scope and split from #31

ADR-0009 covers claimable balances only, implemented after ADR-0008's
Phase 6 chain: stellar codec (D2) → stellar builders (D3) → core manifest
contract (D4) → planner/reconciler (D5) → CLI wiring (D6). Clawback
claimable balance and sponsored reserves are non-goals.

### D2: Stellar codec contract (`packages/stellar`)

- `buildClaimableBalanceLedgerKeyBase64(balanceIdHex)` returns canonical
  base64 `LedgerKey.claimableBalance`. The hex input is validated by
  decoding through the SDK `ClaimableBalanceId` XDR form and re-encoding
  canonically: exactly 72 lowercase/uppercase hex characters, v0
  discriminator only, value round-trips byte-identically. Failures are
  sanitized `InvalidInputError`s that never echo secret-shaped input
  (a BalanceID is public ledger data, but error text stays static anyway).
- A new decoded variant joins `DecodedLedgerEntryData`:
  `DecodedClaimableBalanceEntry { type: "claimableBalance", balanceIdHex,
  asset: ClassicAssetRef, amountStroops: string, claimants: readonly
  DecodedClaimant[] }` where
  `DecodedClaimant { destination: string /* G... */, predicate: DecodedClaimPredicate }`
  and `DecodedClaimPredicate` is the recursive discriminated union
  `unconditional | beforeAbsoluteTime { timeSeconds: string } |
  beforeRelativeTime { seconds: string } | and { predicates } |
  or { predicates } | not { predicate }` — uint64 fields stay strings
  (no JS number precision loss), mirroring stroop-string conventions.
- Decoding is total over protocol shapes: unknown future predicate/entry
  variants remain `UnsupportedLedgerEntryError`; `claimableBalance` entry
  decoding replaces today's blanket rejection for this variant only.
- Decoder recursion over predicates uses an explicit depth guard
  (implementation child pins the exact cap against the SDK schema; the
  manifest authoring bound in D4 is stricter).

### D3: Unsigned builder contracts (`packages/stellar`)

- `buildCreateClaimableBalanceTransaction`: network validated first
  (mainnet refusal before source RPC access, as in sibling builders), then
  preparation: asset via existing classic-asset validation, amount via
  `parseStellarAmountString` (`> 0`), claimants `1..10` with G... destinations
  and predicate DTO validation (uint64 decimal-string fields; manifest-layer
  nesting cap from D4 applies to core inputs, builder accepts any depth the
  SDK encodes within the decoder guard). Returns the unsigned DTO **plus
  `predictedBalanceIdHex`**, computed from the built (unsigned) transaction
  via the SDK's `getClaimableBalanceId(opIndex)` for single-op builds and
  the operation's index for multi-op builds (D3 multi-op below).
- `buildClaimClaimableBalanceTransaction`: `balanceIdHex` validated per D2
  before source resolution; Low-threshold operation (D6).
- Multi-op integration: `"createClaimableBalance"` and
  `"claimClaimableBalance"` join `ClassicOperationInput`; predicted IDs use
  each operation's index in the built transaction. Claiming an entry
  created earlier **in the same transaction** is not a supported planner
  pattern (D5) even though the protocol would execute ops sequentially —
  Reseed steps are separate evidenced transactions.

### D4: Manifest representation (core consumer recommendation)

Top-level arrays, consistent with prior resources:

```json
{
  "claimableBalances": [
    {
      "alias": "escrow",
      "asset": "usdc",
      "amount": "10",
      "claimants": [
        { "destination": "recipient", "predicate": { "type": "unconditional" } },
        { "destination": "creator", "predicate": { "type": "not", "predicate": { "type": "beforeRelativeTime", "seconds": "60" } } }
      ]
    }
  ],
  "claimableClaims": [
    { "claimant": "recipient", "balance": "escrow" },
    { "claimant": "creator", "balance": "00000000<64 hex chars>" }
  ]
}
```

- Create declarations: optional unique `alias`, `asset` (native or issued
  alias), positive decimal `amount`, `claimants` 1–10 entries of
  `{destination: account alias, predicate}` where predicate is the D2
  recursive JSON shape (manifest nesting capped at 10 levels as an
  authoring bound; uint64 fields are decimal strings).
- Claims: `claimant` account alias plus `balance` referencing either a
  same-manifest create alias (identity resolved from the predicted
  BalanceID — D5) or an explicit 72-hex BalanceID for pre-existing entries.
  The two forms are mutually exclusive per claim (string starting `0000`
  discriminator validation distinguishes them at schema time; exact rules
  pinned by the core child).
- Planner step IDs are index-based (`claimable:<index>`,
  `claim:<index>`), never BalanceID-embedded, matching prior resources.

### D5: Identity, reconciliation, and BalanceID handling

- **Creation identity is evidence-backed, doubly anchored:** the predicted
  BalanceID (D3) names the desired entry for reconciliation; after
  execution, the result-derived BalanceID from transaction evidence must
  match the prediction — a mismatch is a terminal failure handled by the
  existing evidence machinery, never silent identity adoption.
- **Inspection is Horizon-free:** entries are read by exact
  `LedgerKey.claimableBalance(balanceId)` key (predicted ID for desired
  creates, explicit ID for pre-existing claims). No listing/search.
- **Create reconciliation:** absent by predicted ID → `missing` (create);
  present and asset/amount/claimants all equal → `present`; present but
  differing → `drifted` with **no executable action** (entries are
  immutable; remediation is claim/remove out-of-band, then re-apply —
  never auto-claim on drift); RPC failure → `unknown`.
- **Claim reconciliation:** entry present with claimant+predicate matching
  the desired claim → `drifted` (claimable action); entry absent →
  `present` (already claimed — entry deletion is the terminal state, with
  the recorded ambiguity that absence alone cannot distinguish claimed
  from never-created for explicit-ID claims; same-run alias claims resolve
  via the create step's evidence, so in-run sequencing is unambiguous);
  present but claimant/predicate cannot satisfy → `drifted` with no action
  (blocked, never blindly submitted); RPC failure → `unknown`.
- Claim steps depend on their claimant account step and, for alias
  references, on the referenced create step.

### D6: Execution safety

- **Creation moves value** (source debited into the entry): gated like
  payments — explicit `--allow-payments` authorization at the CLI and the
  scheduler payment-style blocking diagnostics (exact code mapping decided
  in the core child and registered before use). **Claiming** is a receipt:
  no payment opt-in, but still intent-first evidence, at-most-once
  submission, and no auto-retry (a second claim attempt on a deleted entry
  fails terminally and surfaces via evidence, never silently succeeds).
- Thresholds: create = Medium, claim = Low (official docs); the ledger
  authorization evaluator must classify both accordingly (CLI child).
- Evidence records predicted + result BalanceIDs, asset, amount, and
  claimant aliases/public keys (public ledger data) — never seeds, secrets,
  or XDR. Ambiguous create/claim outcomes remain unresolved until
  transaction-specific evidence terminates; recovery is read-only
  resolution by BalanceID/transaction hash, then deliberate re-invocation.
- Dry-run previews unsigned create/claim operations like other classic ops.

## 3. Consequences

### Positive

- Unblocks the Phase 7 consumer chain with BalanceID identity anchored in
  transaction evidence (predicted ID cross-checked against result ID), not
  in Horizon indexes or local files.
- Same-run create→claim sequencing becomes deterministic via predicted IDs
  while remaining evidence-verified after execution.
- Reuses ADR-0007 executor/evidence machinery wholesale; only step kinds,
  actions, and threshold classification are new.

### Trade-offs

- Predicted-ID derivation depends on SDK transaction construction details;
  the builder child must verify `getClaimableBalanceId` against the pinned
  SDK and protocol behavior, with the result-ID cross-check as the safety
  net if derivation ever diverges.
- Drifted create-desires are blocked rather than auto-remediated (entries
  are immutable), pushing remediation to explicit claim/remove operations.
- Explicit-ID claims cannot distinguish "already claimed" from
  "never existed" by absence alone; evidence history and same-run alias
  resolution carry that distinction, at the cost of operator care with
  hand-supplied BalanceIDs.
