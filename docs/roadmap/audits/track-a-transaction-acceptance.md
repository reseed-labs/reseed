# Track A transaction acceptance

Use this matrix to verify the behavior required by the product audit.
Run the focused offline suites, then exercise the pinned disposable
Quickstart network with the normal fixture and recovery commands.

| Scenario | Verification |
| --- | --- |
| Invalid public address or trustline limit | [Manifest validation](../../../packages/core/test/manifest.test.ts), [transaction builders](../../../packages/stellar/test/transactions.test.ts), and [account inspection](../../../packages/stellar/test/rpc-client.test.ts) reject invalid input. |
| Wrong network or mainnet | [Stellar boundary tests](../../../packages/stellar/test/mainnet-refusal-boundaries.test.ts) and [CLI boundary tests](../../../apps/cli/test/mainnet-refusal-boundaries.test.ts) exercise refusal. The inspection suite verifies that a network mismatch prevents ledger reads. |
| Incorrect issuer with a matching asset code | [Account inspection](../../../packages/stellar/test/rpc-client.test.ts) requests exact asset keys and rejects XDR that disagrees with the requested issuer. |
| Missing, matching, or changed trustline | The [Quickstart tutorial test](../../../test/e2e/quickstart-tutorial.e2e.ts) verifies live state, checks no-op repetition, and preserves both the original and changed intent journals. The [Testnet walkthrough](../../testnet-trustline-evidence.md) provides an independently observable example. |
| Reserve failure or an issued payment above its limit | The [generated fixture suite](../../../test/e2e/quickstart-generated-fixtures.e2e.ts) verifies a terminal outcome and untouched target state. A decoded Change Trust reserve result supplies an actionable XLM diagnostic. |
| Rejected, duplicated, or timed-out submission | [Stellar submission tests](../../../packages/stellar/test/signing.test.ts) distinguish terminal failure from uncertain responses. The [executor adapter](../../../apps/cli/test/executor-transaction-adapter.test.ts) checks concurrent submission, source exclusion and recorded attempts. |
| Sequence changes or ambiguous results | The signing suite covers bad-sequence outcomes and bounded observations. Adapter tests cover source reservation and retaining terminal state when a stale observation arrives. |
| Interrupt after submission | The [live lost-response test](../../../test/e2e/quickstart-path-payments.e2e.ts) uses the original hash and confirms that recovery does not send a second transfer. |
| Network reset and checkpoint preservation | The [reset recovery suite](../../../test/e2e/quickstart-reset-recovery.e2e.ts) checks explicit reset acceptance, evidence continuity and checkpoint preservation on incomplete recovery. |
| Wallet refusal or altered external envelope | Deferred with external signing. The CLI currently fails closed for external signers. |
