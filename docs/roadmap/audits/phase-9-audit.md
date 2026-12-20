# Phase 9 audit — Classic operation coverage

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

This historical audit is superseded for current coverage by the [completion audit](phase-9-completion-audit.md).

**Scope:** [Roadmap Phase 9](../MASTER_ROADMAP.md#phase-9--classic-stellar-operation-coverage), [ADR-0011](../../adr/0011-classic-operation-coverage.md), [ADR-0012](../../adr/0012-manifest-v2-offers.md).

**Verdict:** `COMPLETE_WITH_EXCEPTIONS` for the roadmap's seven operation families. The implementation and audit require merge before the progress ledger can record completion.

## Supported operations

The following evidence covers manifest representation, validation, ledger inspection, planning, execution policy, construction, submission, recovery, regression tests and documentation. Each family uses the shared intent-first executor and strict manifest validation.

| Operation | Representation, validation and planning | Inspection and recovery | Construction and execution | Tests |
|---|---|---|---|---|
| Create account | Account funding declarations | Exact account entry and sequence | Account builder, funding policy and signer checks | Core reconciler and executor suites, Quickstart reset recovery |
| Payment | Payment declarations and three-part identities | Successful attempt evidence discharges the intent; balances remain inconclusive | Payment builder, payment opt-in and ledger authorization | Executor identity and payment boundary tests, Quickstart reset recovery |
| Change trust | Trustline declarations and dependencies | Exact trustline entry | Change-trust builder and ledger authorization | Core reconciler and CLI execution suites |
| Manage data | Data-entry declarations | Exact data entry and differential reconciliation | Manage-data builder | [Manifest and reconciliation tests](../../../packages/core/test/data-entries-plan-reconcile.test.ts), CLI executor tests |
| Set options | Account options and signer constraints | Ledger-aware differential and lockout checks | Atomic ordered operations and sequential authorization | Quickstart signer convergence and core signer tests |
| Create and claim claimable balance | Claimable declarations and references | Predicted ID checked against result and exact entry | Builders, opt-in for creation, durable attempts | [Claimable reconciliation](../../../packages/core/test/claimable-plan-reconcile.test.ts), CLI executor tests |
| Manage buy/sell and passive offers | v2 offer declarations, stable aliases and dependency checks | Signed envelope and result bind seller/ID, followed by exact entry read; absent or partially filled entries fail closed | Offer builders, payment opt-in, history authorization, live target and threshold checks | [Offer lifecycle](../../../test/e2e/quickstart-offers.e2e.ts), [CLI evidence tests](../../../apps/cli/test/offer-evidence.test.ts), [core reconciliation](../../../packages/core/test/offer-reconciliation.test.ts) |

Phase 9 additionally implements bump sequence, set trustline flags and both strict path-payment forms. Their [builder tests](../../../packages/stellar/test/trustline-flags-bump-builders.test.ts), [path tests](../../../packages/stellar/test/path-payment-builders.test.ts), and [Quickstart flag](../../../test/e2e/quickstart-bump-trustline-flags.e2e.ts) and [path](../../../test/e2e/quickstart-path-payments.e2e.ts) suites exercise the same layers. Path payments retain unknown ledger reconciliation and use transaction evidence for recovery.

## Scope exceptions

ADR-0011 D1 permits recorded deferrals. The roadmap's potential coverage list ends at manage offer. The following additional tranches remain unsupported and are not advertised as implemented.

- **Sponsored reserves (T4)** require atomic begin/end windows, authorization for multiple sources including newly created accounts, and reserve accounting for sponsored entries. The current per-step executor cannot safely represent those windows or their reserve effects. Revocation also requires exact sponsorship ownership inspection.
- **Clawback (T5)** burns assets irreversibly. Current balance reconciliation cannot attribute a decrease to a particular burn. A dedicated issuer-authorized, evidence-discharge policy is required before allowing submission or retry.
- **Liquidity pools (T6)** require pool-share trustline identity and reserve-aware bounds. The current trustline model handles classic assets only. A share-balance change alone cannot establish which deposit or withdrawal occurred.
- Deprecated AllowTrust and account merge remain excluded by ADR-0011 D2. Mainnet and Horizon remain unsupported.

These are outstanding extensions, with no execution paths enabled. They require separate design and live recovery tests before support can be claimed.

## Verification

- `npm run check`, `npm run build`, `npm run validate:examples` and docs drift checks passed locally.
- `npm run test:e2e` passed on disposable Quickstart, including CLI offer creation, verification, update, cancellation and recovery without duplicate submission.
- Live testing caught and corrected missing offer threshold authorization and pending-offer recovery before preflight.
- A temporary offer-threshold mutation caused all three threshold regression tests to fail. The implementation was restored and the full checks rerun.
- GitHub checks and merge SHAs remain pending. Update the progress ledger after the stacked PRs merge.
