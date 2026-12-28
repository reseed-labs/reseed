# ADR 0023 · Trustline reserve diagnostic

Preserve the transaction outcome and durable evidence format when adding
actionable diagnostics. Stellar reports `CHANGE_TRUST_LOW_RESERVE` as an
operation result inside a failed transaction. Decode this exact XDR arm
inside `@reseed-labs/stellar` and attach a plain hint to a live terminal
failure returned by the executor adapter. The CLI can tell the operator
to check the trustor's available test XLM, reserve and selling liabilities.

The hint requires matching terminal evidence. Unknown, unrelated,
unsupported and unreadable results retain their existing messages.
Earlier journals remain readable and do not gain reconstructed hints.
This change neither grants permission to fund an account nor changes
the evidence, retry, checkpoint, or payment rules.

See the official [Change Trust result codes](https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#change-trust).
