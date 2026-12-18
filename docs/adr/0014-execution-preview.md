# ADR-0014 — Execution preview

**Status:** Implemented for Phase 11, pending merge

## Decision

Build a pure preview from the deterministic execution plan, optionally supplemented by reconciliation results. The CLI renders the same data in terminal and JSON output. Plain `plan` remains offline unless reset detection is explicitly requested. `apply --dry-run` includes the reconciled preview and continues to prohibit signing, submission, Friendbot calls and checkpoint writes.

Each step exposes its dependencies and their prerequisite categories, intended change, observed status and explanation when available, disposition, and a risk classification. Risk is an operator-facing heuristic. Value-moving operations, authorization changes and sequence bumps are high risk. Account funding, trustline changes and asset deployment are medium risk. Routine data changes and read-only resolution are low risk.

The summary groups steps by wave and operation kind. Transaction counts are upper bounds on intended transactions, excluding Friendbot. Account options converge in one atomic transaction with a ledger-dependent number of operations, so the operation bound is unknown when such a step is pending. A preview does not authorize execution or guarantee that a transaction will succeed. Payment and path-payment settlement require separate evidence. Live SAC deployment remains unsupported.

Funding totals sum declared account starting balances per source using integer stroops. They exclude fees, reserves, liabilities and current balances, and do not estimate the funding needed for other operations. Friendbot requests are listed separately. A static preview cannot determine which resources already exist.

## Consequences

Consumers can inspect the additive `preview` field in JSON output. Reconciliation can remove already-present steps from the estimate and mark unknown or missing observations as blocked. The preview never executes a transaction and contains no seed or transaction envelope.
