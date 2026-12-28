# Contributor backlog disposition

This register compares the 24 historical drafts with the audit baseline at `120e008`. The [original index](INDEX.md) retains the original issue and ownership records. Existing implementations supersede draft-specific paths and names where the delivered behavior differs.

| Draft | Disposition | Evidence or remaining decision |
| --- | --- | --- |
| 001 | Implemented | [Validation diagnostics](../../packages/core/test/validation-diagnostics.test.ts) |
| 002 | Implemented | [Resolver diagnostics](../../packages/core/test/resolver-diagnostics.test.ts) |
| 003 | Implemented | [Stellar error contracts](../../packages/stellar/test/errors.test.ts) |
| 004 | Implemented | [Core diagnostic registry checks](../../packages/core/test/diagnostic-codes-table.test.ts) |
| 005 | Implemented | [Friendbot URL and redaction cases](../../packages/stellar/test/friendbot.test.ts) |
| 006 | Implemented | [Reset detection and redaction cases](../../packages/core/test/reset-detector.test.ts) |
| 007 | Implemented | [Validate and plan JSON snapshots](../../apps/cli/test/cli-json-snapshots.test.ts) |
| 008 | Implemented | [Deterministic planner tests](../../packages/core/test/planner.test.ts) |
| 009 | Implemented | [V1 JSON Schema](../../schemas/reseed.manifest.v1.schema.json) and [fixture parity tests](../../packages/core/test/json-schema-parity.test.ts) |
| 010 | Implemented | [Documentation drift checker](../../scripts/check-docs-drift.mjs) |
| 011 | Implemented | [Windows path tests](../../apps/cli/test/windows-paths.test.ts) |
| 012 | Implemented | [Checkpoint I/O edge cases](../../apps/cli/test/checkpoint-io-edge-cases.test.ts) |
| 013 | Superseded by the implemented action | [Action integration tests](../../.github/actions/reseed/integration.test.mjs) cover input handling on the chosen interface |
| 014 | Partly covered, scheduled checks deferred | [Runtime compatibility](../../.github/workflows/compatibility.yml) runs on PRs and pushes. A scheduled canary with alerting is a separate maintainer decision. |
| 015 | Implemented | [Recipe guide](../../examples/recipes/README.md) and [offline recipe tests](../../test/recipes-ci.test.ts) |
| 016 | Superseded by current documentation | [CLI guide](../cli-usage.md) documents canonical apply, verification and recovery |
| 017 | Implemented | [Core](../../packages/core/test/redaction-matrix.test.ts), [Stellar](../../packages/stellar/test/rpc-redaction.test.ts), and [CLI](../../apps/cli/test/cli-redaction.test.ts) redaction tests |
| 018 | Partly covered, exact snapshots deferred | [Execution report tests](../../apps/cli/test/execution-report.test.ts) and the [CLI reference](../cli-usage.md) cover the current output contract. Full apply and deprecated seed snapshots could supplement that coverage. |
| 019 | Superseded for supported checkpoint behavior | [Checkpoint I/O](../../apps/cli/test/checkpoint-io-edge-cases.test.ts), [reset recovery](../../test/e2e/quickstart-reset-recovery.e2e.ts), and [evidence recovery ADR](../adr/0015-recovery-evidence.md) cover the implemented safety model. |
| 020 | Implemented | [Data-entry](../../packages/stellar/test/data-entry-codec.test.ts) and [claimable-balance](../../packages/stellar/test/claimable-codec.test.ts) XDR coverage |
| 021 | Implemented through `dataEntries[]` | [Data-entry execution coverage](../../apps/cli/test/data-entry-execution.test.ts) |
| 022 | Implemented with documented identity limits | [Claimable balance execution](../../apps/cli/test/claimable-execution.test.ts) and [identity recovery](../../apps/cli/test/claimable-recovery.test.ts) |
| 023 | Implemented for supported signer changes | [Signer convergence ADR](../adr/0010-signer-convergence.md) and [Quickstart signer tests](../../test/e2e/quickstart-signer-convergence.e2e.ts) |
| 024 | Superseded by supported live fixtures | [Quickstart tutorial](../../test/e2e/quickstart-tutorial.e2e.ts) and the operation-specific suites run through the [Quickstart workflow](../../.github/workflows/e2e-quickstart.yml). The SAC recipe remains preview-only. |

Use the [phase audit](../roadmap/audits/phase-1-20/03-phase-by-phase-audit.md) and its [follow-up](../roadmap/audits/phase-1-20/FOLLOW-UP.md) for operation exceptions and independent verification gates. [Issue #252](https://github.com/reseed-labs/reseed/issues/252) tracks the stable-release decisions.
