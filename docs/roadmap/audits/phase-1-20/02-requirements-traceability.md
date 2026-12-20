# Requirements traceability

> Read the [verification update](FOLLOW-UP.md) for the later owner decisions, path recovery, package evidence and outstanding release gates. The assessment below preserves the earlier snapshot.

The [roadmap](../../MASTER_ROADMAP.md) and [phase ledger](../../PROGRESS.md) control numbering. Early criteria come from the original completion tables, with the foundation and execution contracts from ADRs 0001, 0006 and 0007. A P number joins each acceptance row to its implementation, test modules, documentation, live suites, issue and PR set below. Ranges identify historical work, including dependency branches. Live links identify test sources. See [verification](07-testing-verification.md) and [ledger observations](08-live-network-evidence.md) for actual runs. Status describes the assessed candidate, subject to the [merge register](11-github-sync-report.md).

## Phase evidence

## P01

**Initial architecture.** Monorepo build, strict types, SDK isolation, runtime matrix and package exports. No runtime import cycle. Consumers need all three archives.

* Implementation modules include [index.ts](../../../../packages/core/src/index.ts), [index.ts](../../../../packages/stellar/src/index.ts), [index.ts](../../../../apps/cli/src/index.ts), [tsconfig.base.json](../../../../tsconfig.base.json).
* Unit or integration checks include [governance-boundaries.test.ts](../../../../test/governance-boundaries.test.ts), [check-public-api.mjs](../../../../scripts/check-public-api.mjs).
* Live coverage — [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts).
* Guidance in [architecture.md](../../../../docs/architecture.md). Issues — No separate issue. PRs — [#1–12](https://github.com/reseed-labs/reseed/pull/1).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P01-01 | Monorepo structure. | P01 | VERIFIED COMPLETE |
| P01-02 | Package boundaries. | P01 | VERIFIED COMPLETE |
| P01-03 | TypeScript configuration. | P01 | VERIFIED COMPLETE |
| P01-04 | Dependency isolation. | P01 | VERIFIED COMPLETE |
| P01-05 | Public exports. | P01 | VERIFIED COMPLETE |
| P01-06 | Build system. | P01 | VERIFIED COMPLETE |
| P01-07 | Repository tooling. | P01 | VERIFIED COMPLETE |
| P01-08 | Deterministic architecture. | P01 | VERIFIED COMPLETE |
| P01-09 | SDK-independent core. | P01 | VERIFIED COMPLETE |
| P01-10 | Stellar SDK isolation. | P01 | VERIFIED COMPLETE |
| P01-11 | Circular dependencies. | P01 | VERIFIED COMPLETE |
| P01-12 | Error-handling conventions. | P01 | VERIFIED COMPLETE |
| P01-13 | Runtime compatibility. | P01 | VERIFIED COMPLETE |

## P02

**Execution engine.** Deterministic schedule, transaction ports, intent identity, evidence, one send, recovery and reset. A fresh NOT_FOUND used to halt immediately. #251 bounds reads. Expired evidence remains unresolved.

* Implementation modules include [executor.ts](../../../../packages/core/src/executor.ts), [execution-requests.ts](../../../../apps/cli/src/execution-requests.ts), [executor-runner.ts](../../../../apps/cli/src/executor-runner.ts), [executor-composition.ts](../../../../apps/cli/src/executor-composition.ts), [executor-transaction-adapter.ts](../../../../apps/cli/src/executor-transaction-adapter.ts).
* Unit or integration checks include [executor-composition.test.ts](../../../../apps/cli/test/executor-composition.test.ts), [executor-runner.test.ts](../../../../apps/cli/test/executor-runner.test.ts), [executor-transaction-adapter.test.ts](../../../../apps/cli/test/executor-transaction-adapter.test.ts), [executor.test.ts](../../../../packages/core/test/executor.test.ts).
* Live coverage — [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts), [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [0007-ledger-as-source-of-truth.md](../../../../docs/adr/0007-ledger-as-source-of-truth.md). Issues — [#250](https://github.com/reseed-labs/reseed/issues/250). PRs — [#13–15](https://github.com/reseed-labs/reseed/pull/13), [#43–60](https://github.com/reseed-labs/reseed/pull/43), [#251](https://github.com/reseed-labs/reseed/pull/251).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P02-01 | Execution contracts. | P02 | VERIFIED COMPLETE |
| P02-02 | Transaction intent construction. | P02 | VERIFIED COMPLETE |
| P02-03 | Execution ordering. | P02 | VERIFIED COMPLETE |
| P02-04 | Dependency resolution. | P02 | VERIFIED COMPLETE |
| P02-05 | Deterministic planning. | P02 | VERIFIED COMPLETE |
| P02-06 | Executor policy. | P02 | VERIFIED COMPLETE |
| P02-07 | Evidence-first submission. | P02 | VERIFIED COMPLETE |
| P02-08 | Failure handling. | P02 | VERIFIED COMPLETE |
| P02-09 | Retry boundaries. | P02 | VERIFIED COMPLETE |
| P02-10 | Ledger-based verification. | P02 | VERIFIED COMPLETE |

## P03

**Engineering hardening.** Guardrails, messages and regression coverage. Copyright attribution requires owner confirmation. No new labels or license edits.

* Implementation modules include [networks.ts](../../../../packages/stellar/src/networks.ts), [paths.ts](../../../../apps/cli/src/paths.ts), [io.ts](../../../../apps/cli/src/io.ts), [LICENSE](../../../../LICENSE).
* Unit or integration checks include [mainnet-refusal-boundaries.test.ts](../../../../apps/cli/test/mainnet-refusal-boundaries.test.ts), [payment-authorization-boundaries.test.ts](../../../../apps/cli/test/payment-authorization-boundaries.test.ts), [redaction-matrix.test.ts](../../../../packages/core/test/redaction-matrix.test.ts).
* Live coverage — [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts).
* Guidance in [error-codes.md](../../../../docs/error-codes.md). Issues — [#63](https://github.com/reseed-labs/reseed/issues/63), [#68](https://github.com/reseed-labs/reseed/issues/68), [#78](https://github.com/reseed-labs/reseed/issues/78), [#80](https://github.com/reseed-labs/reseed/issues/80). PRs — [#65–89](https://github.com/reseed-labs/reseed/pull/65).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P03-01 | No unresolved critical security defects | P03 | VERIFIED COMPLETE |
| P03-02 | Apache-2.0 licensing implemented across the repository | P03 | BLOCKED |
| P03-03 | Backlog and issue state reflect the verified baseline | P03 | VERIFIED COMPLETE |
| P03-04 | Public documentation matches current Phase 2 functionality | P03 | VERIFIED COMPLETE |
| P03-05 | Existing Linux and Windows CI checks pass | P03 | VERIFIED COMPLETE |
| P03-06 | Phase 3 audit records evidence for every criterion and guardrail | P03 | VERIFIED COMPLETE |

## P04

**Manifest schema and validation.** Formal validation and reference integrity. Schema parity tests cover fixtures. Cross-reference checks remain runtime responsibilities.

* Implementation modules include [schema.ts](../../../../packages/core/src/schema.ts), [resolver.ts](../../../../packages/core/src/resolver.ts), [reseed.manifest.v1.schema.json](../../../../schemas/reseed.manifest.v1.schema.json), [reseed.manifest.v2.schema.json](../../../../schemas/reseed.manifest.v2.schema.json).
* Unit or integration checks include [json-schema-parity.test.ts](../../../../packages/core/test/json-schema-parity.test.ts), [validation-diagnostics.test.ts](../../../../packages/core/test/validation-diagnostics.test.ts), [manifest-version-compatibility.test.ts](../../../../packages/core/test/manifest-version-compatibility.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [manifest-specification.md](../../../../docs/manifest-specification.md). Issues — [#90](https://github.com/reseed-labs/reseed/issues/90). PRs — [#91–102](https://github.com/reseed-labs/reseed/pull/91).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P04-01 | Schema accurately represents the supported manifest contract | P04 | VERIFIED COMPLETE |
| P04-02 | Schema and runtime validation do not contradict each other | P04 | VERIFIED COMPLETE |
| P04-03 | Invalid manifests produce actionable errors | P04 | VERIFIED COMPLETE |
| P04-04 | Examples pass validation | P04 | VERIFIED COMPLETE |

## P05

**Contributor and CI experience.** Onboarding and CI coverage. Historical Windows timeout has a 30 second allowance. #245 adds explicit Linux drift and example gates.

* Implementation modules include [CONTRIBUTING.md](../../../../CONTRIBUTING.md), [validate-examples.mjs](../../../../scripts/validate-examples.mjs), [check-docs-drift.mjs](../../../../scripts/check-docs-drift.mjs), [ci.yml](../../../../.github/workflows/ci.yml).
* Unit or integration checks include [docs-drift.test.ts](../../../../test/docs-drift.test.ts), [validate-examples.test.ts](../../../../test/validate-examples.test.ts), [recipes-ci.test.ts](../../../../test/recipes-ci.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [testing-and-troubleshooting.md](../../../../docs/testing-and-troubleshooting.md). Issues — [#103](https://github.com/reseed-labs/reseed/issues/103). PRs — [#105–121](https://github.com/reseed-labs/reseed/pull/105).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P05-01 | A new contributor can clone the repository | P05 | VERIFIED COMPLETE |
| P05-02 | A new contributor can install dependencies | P05 | VERIFIED COMPLETE |
| P05-03 | A new contributor can run checks | P05 | VERIFIED COMPLETE |
| P05-04 | Example manifests can be validated | P05 | VERIFIED COMPLETE |
| P05-05 | Contribution instructions are complete | P05 | VERIFIED COMPLETE |
| P05-06 | CI catches documentation and example inconsistencies | P05 | VERIFIED COMPLETE |

## P06

**Account data management.** Account data management. Creation, update and deletion verified on disposable Quickstart. Distinct intents retained separate evidence.

* Implementation modules include [xdr.ts](../../../../packages/stellar/src/xdr.ts), [transactions.ts](../../../../packages/stellar/src/transactions.ts), [reconciler.ts](../../../../packages/core/src/reconciler.ts), [execution-requests.ts](../../../../apps/cli/src/execution-requests.ts).
* Unit or integration checks include [manage-data-builder.test.ts](../../../../packages/stellar/test/manage-data-builder.test.ts), [data-entries-plan-reconcile.test.ts](../../../../packages/core/test/data-entries-plan-reconcile.test.ts), [data-entry-execution.test.ts](../../../../apps/cli/test/data-entry-execution.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts), [quickstart-sponsorship.e2e.ts](../../../../test/e2e/quickstart-sponsorship.e2e.ts).
* Guidance in [0008-account-data-entry-manage-data.md](../../../../docs/adr/0008-account-data-entry-manage-data.md). Issues — [#122](https://github.com/reseed-labs/reseed/issues/122). PRs — [#124–138](https://github.com/reseed-labs/reseed/pull/124).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P06-01 | Data entries can be represented declaratively | P06 | VERIFIED COMPLETE |
| P06-02 | Existing entries are correctly inspected | P06 | VERIFIED COMPLETE |
| P06-03 | Reconciliation is deterministic | P06 | VERIFIED COMPLETE |
| P06-04 | Mutations have transaction-specific execution evidence | P06 | VERIFIED COMPLETE |
| P06-05 | Ambiguous results remain unknown | P06 | VERIFIED COMPLETE |

## P07

**Claimable balance management.** Claimable creation, claim, recovery and predicates. #246 checks create opt-in independently. Orphan IDs cannot be discovered from balances.

* Implementation modules include [claimable-evidence.ts](../../../../apps/cli/src/claimable-evidence.ts), [recovery-resolution.ts](../../../../apps/cli/src/recovery-resolution.ts), [transactions.ts](../../../../packages/stellar/src/transactions.ts), [signing.ts](../../../../packages/stellar/src/signing.ts), [rpc-client.ts](../../../../packages/stellar/src/rpc-client.ts).
* Unit or integration checks include [claim-predicate-evaluation.test.ts](../../../../packages/core/test/claim-predicate-evaluation.test.ts), [claimable-recovery.test.ts](../../../../apps/cli/test/claimable-recovery.test.ts), [signing.test.ts](../../../../packages/stellar/test/signing.test.ts).
* Live coverage — [quickstart-claimable-recovery.e2e.ts](../../../../test/e2e/quickstart-claimable-recovery.e2e.ts), [quickstart-clawbacks.e2e.ts](../../../../test/e2e/quickstart-clawbacks.e2e.ts).
* Guidance in [0009-claimable-balances.md](../../../../docs/adr/0009-claimable-balances.md). Issues — [#139](https://github.com/reseed-labs/reseed/issues/139), [#241](https://github.com/reseed-labs/reseed/issues/241). PRs — [#141–153](https://github.com/reseed-labs/reseed/pull/141), [#246](https://github.com/reseed-labs/reseed/pull/246).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P07-01 | Claimable balance state can be inspected | P07 | VERIFIED COMPLETE |
| P07-02 | Supported operations have explicit authorization | P07 | VERIFIED COMPLETE |
| P07-03 | Duplicate or uncertain submissions are not silently retried | P07 | VERIFIED COMPLETE |
| P07-04 | Recovery behavior is documented and tested | P07 | VERIFIED COMPLETE |

## P08

**Signer and threshold convergence.** Differential account options. Ledger authorization can change between preflight and inclusion. External signing remains unsupported.

* Implementation modules include [reconciler.ts](../../../../packages/core/src/reconciler.ts), [ledger-authorization.ts](../../../../apps/cli/src/ledger-authorization.ts), [executor-transaction-adapter.ts](../../../../apps/cli/src/executor-transaction-adapter.ts), [signing.ts](../../../../packages/stellar/src/signing.ts).
* Unit or integration checks include [setoptions-differential.test.ts](../../../../packages/core/test/setoptions-differential.test.ts), [setoptions-execution.test.ts](../../../../apps/cli/test/setoptions-execution.test.ts), [ledger-authorization.test.ts](../../../../apps/cli/test/ledger-authorization.test.ts), [signing.test.ts](../../../../packages/stellar/test/signing.test.ts).
* Live coverage — [quickstart-signer-convergence.e2e.ts](../../../../test/e2e/quickstart-signer-convergence.e2e.ts).
* Guidance in [0010-signer-convergence.md](../../../../docs/adr/0010-signer-convergence.md). Issues — [#158](https://github.com/reseed-labs/reseed/issues/158), [#160](https://github.com/reseed-labs/reseed/issues/160), [#162](https://github.com/reseed-labs/reseed/issues/162), [#164](https://github.com/reseed-labs/reseed/issues/164), [#179](https://github.com/reseed-labs/reseed/issues/179). PRs — [#157–166](https://github.com/reseed-labs/reseed/pull/157), [#190–194](https://github.com/reseed-labs/reseed/pull/190).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P08-01 | Signer management. | P08 | VERIFIED COMPLETE |
| P08-02 | Signer addition and removal. | P08 | VERIFIED COMPLETE |
| P08-03 | Signer weight updates. | P08 | VERIFIED COMPLETE |
| P08-04 | Threshold configuration. | P08 | VERIFIED COMPLETE |
| P08-05 | Low, medium, and high threshold management. | P08 | VERIFIED COMPLETE |
| P08-06 | Signer ordering and deterministic normalization. | P08 | VERIFIED COMPLETE |
| P08-07 | Master weight management. | P08 | VERIFIED COMPLETE |
| P08-08 | Inflation destination configuration where supported. | P08 | VERIFIED COMPLETE |
| P08-09 | Account configuration reconciliation. | P08 | VERIFIED COMPLETE |
| P08-10 | Existing signer-state inspection. | P08 | VERIFIED COMPLETE |
| P08-11 | Safe transaction planning. | P08 | VERIFIED COMPLETE |
| P08-12 | Recovery after partial or ambiguous execution. | P08 | VERIFIED COMPLETE |
| P08-13 | Detect existing signer configuration accurately. | P08 | VERIFIED COMPLETE |
| P08-14 | Avoid duplicate signers. | P08 | VERIFIED COMPLETE |
| P08-15 | Preserve account authorization requirements. | P08 | VERIFIED COMPLETE |
| P08-16 | Never remove required authorization accidentally. | P08 | VERIFIED COMPLETE |
| P08-17 | Support dry-run planning. | P08 | VERIFIED COMPLETE |
| P08-18 | Verify resulting ledger state. | P08 | VERIFIED COMPLETE |
| P08-19 | Persist sufficient execution evidence. | P08 | VERIFIED COMPLETE |
| P08-20 | Test partial failures and recovery. | P08 | VERIFIED COMPLETE |

## P09

**Classic operation coverage.** Classic families. See family table. No inferred path settlement, account merge or legacy AllowTrust.

* Implementation modules include [planner.ts](../../../../packages/core/src/planner.ts), [reconciler.ts](../../../../packages/core/src/reconciler.ts), [execution-requests.ts](../../../../apps/cli/src/execution-requests.ts), [transactions.ts](../../../../packages/stellar/src/transactions.ts).
* Unit or integration checks include [offer-reconciliation.test.ts](../../../../packages/core/test/offer-reconciliation.test.ts), [pool-evidence.test.ts](../../../../apps/cli/test/pool-evidence.test.ts), [sponsorship-evidence.test.ts](../../../../apps/cli/test/sponsorship-evidence.test.ts), [path-payment-execution.test.ts](../../../../apps/cli/test/path-payment-execution.test.ts).
* Live coverage — [quickstart-bump-trustline-flags.e2e.ts](../../../../test/e2e/quickstart-bump-trustline-flags.e2e.ts), [quickstart-path-payments.e2e.ts](../../../../test/e2e/quickstart-path-payments.e2e.ts), [quickstart-offers.e2e.ts](../../../../test/e2e/quickstart-offers.e2e.ts), [quickstart-sponsorship.e2e.ts](../../../../test/e2e/quickstart-sponsorship.e2e.ts), [quickstart-clawbacks.e2e.ts](../../../../test/e2e/quickstart-clawbacks.e2e.ts), [quickstart-pool-share.e2e.ts](../../../../test/e2e/quickstart-pool-share.e2e.ts), [quickstart-pool-operations.e2e.ts](../../../../test/e2e/quickstart-pool-operations.e2e.ts).
* Guidance in [0011-classic-operation-coverage.md](../../../../docs/adr/0011-classic-operation-coverage.md). Issues — [#167](https://github.com/reseed-labs/reseed/issues/167), [#169](https://github.com/reseed-labs/reseed/issues/169), [#171](https://github.com/reseed-labs/reseed/issues/171), [#173](https://github.com/reseed-labs/reseed/issues/173), [#175](https://github.com/reseed-labs/reseed/issues/175), [#177](https://github.com/reseed-labs/reseed/issues/177), [#180](https://github.com/reseed-labs/reseed/issues/180), [#182](https://github.com/reseed-labs/reseed/issues/182), [#184](https://github.com/reseed-labs/reseed/issues/184), [#186](https://github.com/reseed-labs/reseed/issues/186), [#188](https://github.com/reseed-labs/reseed/issues/188). PRs — [#168–189](https://github.com/reseed-labs/reseed/pull/168), [#196–203](https://github.com/reseed-labs/reseed/pull/196), [#222–240](https://github.com/reseed-labs/reseed/pull/222).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P09-01 | Manage Buy Offer. | P09 | VERIFIED COMPLETE |
| P09-02 | Manage Sell Offer. | P09 | VERIFIED COMPLETE |
| P09-03 | Create Passive Sell Offer. | P09 | VERIFIED COMPLETE |
| P09-04 | Path Payment Strict Send. | P09 | PARTIALLY IMPLEMENTED |
| P09-05 | Path Payment Strict Receive. | P09 | PARTIALLY IMPLEMENTED |
| P09-06 | Allow Trust. | P09 | OUT OF SCOPE |
| P09-07 | Set Options. | P09 | VERIFIED COMPLETE |
| P09-08 | Manage Data. | P09 | VERIFIED COMPLETE |
| P09-09 | Bump Sequence. | P09 | VERIFIED COMPLETE |
| P09-10 | Create Claimable Balance. | P09 | VERIFIED COMPLETE |
| P09-11 | Claim Claimable Balance. | P09 | VERIFIED COMPLETE |
| P09-12 | Begin Sponsoring Future Reserves. | P09 | VERIFIED COMPLETE |
| P09-13 | End Sponsoring Future Reserves. | P09 | VERIFIED COMPLETE |
| P09-14 | Revoke Sponsorship. | P09 | VERIFIED COMPLETE |
| P09-15 | Clawback. | P09 | VERIFIED COMPLETE |
| P09-16 | Clawback Claimable Balance. | P09 | VERIFIED COMPLETE |
| P09-17 | Liquidity pool operations where appropriate. | P09 | VERIFIED COMPLETE |
| P09-18 | Other relevant supported classic operations. | P09 | PARTIALLY IMPLEMENTED |
| P09-19 | Understand protocol semantics. | P09 | VERIFIED COMPLETE |
| P09-20 | Identify authorization requirements. | P09 | VERIFIED COMPLETE |
| P09-21 | Identify required account state. | P09 | VERIFIED COMPLETE |
| P09-22 | Define manifest representation. | P09 | VERIFIED COMPLETE |
| P09-23 | Implement validation. | P09 | VERIFIED COMPLETE |
| P09-24 | Add deterministic planning. | P09 | VERIFIED COMPLETE |
| P09-25 | Implement transaction construction. | P09 | VERIFIED COMPLETE |
| P09-26 | Add submission safety. | P09 | VERIFIED COMPLETE |
| P09-27 | Add ledger verification. | P09 | PARTIALLY IMPLEMENTED |
| P09-28 | Add failure and recovery handling. | P09 | PARTIALLY IMPLEMENTED |
| P09-29 | Add documentation and examples. | [Executable fixtures and guidance](03-phase-by-phase-audit.md#operation-level-assessment) | VERIFIED COMPLETE |

## P10

**Manifest profiles and environments.** Explicit profiles and confined composition. #247 covers shared imports and six version 2 arrays. Public variables are visible.

* Implementation modules include [project.ts](../../../../packages/core/src/project.ts), [project-files.ts](../../../../apps/cli/src/project-files.ts), [reseed.project.v1.schema.json](../../../../schemas/reseed.project.v1.schema.json).
* Unit or integration checks include [project.test.ts](../../../../packages/core/test/project.test.ts), [project-profiles.test.ts](../../../../apps/cli/test/project-profiles.test.ts).
* Live coverage — no live network dependency for this requirement group.
* Guidance in [0013-project-profiles.md](../../../../docs/adr/0013-project-profiles.md). Issues — [#242](https://github.com/reseed-labs/reseed/issues/242). PRs — [#204](https://github.com/reseed-labs/reseed/pull/204), [#207](https://github.com/reseed-labs/reseed/pull/207), [#247](https://github.com/reseed-labs/reseed/pull/247).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P10-01 | Environment profiles. | P10 | VERIFIED COMPLETE |
| P10-02 | Development profiles. | P10 | VERIFIED COMPLETE |
| P10-03 | Testing profiles. | P10 | VERIFIED COMPLETE |
| P10-04 | Integration profiles. | P10 | VERIFIED COMPLETE |
| P10-05 | Custom reusable templates. | P10 | VERIFIED COMPLETE |
| P10-06 | Profile inheritance where safe. | P10 | VERIFIED COMPLETE |
| P10-07 | Variables and parameterization. | P10 | VERIFIED COMPLETE |
| P10-08 | Environment-specific configuration. | P10 | VERIFIED COMPLETE |
| P10-09 | Reusable account definitions. | P10 | VERIFIED COMPLETE |
| P10-10 | Asset configuration. | P10 | VERIFIED COMPLETE |
| P10-11 | Dependency references. | P10 | VERIFIED COMPLETE |
| P10-12 | Manifest composition. | P10 | VERIFIED COMPLETE |
| P10-13 | Profile validation. | P10 | VERIFIED COMPLETE |
| P10-14 | Deterministic profile execution. | P10 | VERIFIED COMPLETE |

## P11

**Advanced planning and preview.** Read-only preview and comparison. Fixed reserve alias changes, sponsored windows and SAC disposition. Fees are estimates.

* Implementation modules include [plan-preview.ts](../../../../packages/core/src/plan-preview.ts), [plan-comparison.ts](../../../../packages/core/src/plan-comparison.ts), [seed-helpers.ts](../../../../apps/cli/src/seed-helpers.ts).
* Unit or integration checks include [plan-preview.test.ts](../../../../packages/core/test/plan-preview.test.ts), [plan-comparison.test.ts](../../../../packages/core/test/plan-comparison.test.ts), [pool-manifest.test.ts](../../../../packages/core/test/pool-manifest.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [0014-execution-preview.md](../../../../docs/adr/0014-execution-preview.md). Issues — [#243](https://github.com/reseed-labs/reseed/issues/243). PRs — [#205](https://github.com/reseed-labs/reseed/pull/205), [#248](https://github.com/reseed-labs/reseed/pull/248).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P11-01 | Detailed execution previews. | P11 | VERIFIED COMPLETE |
| P11-02 | Dry-run mode. | P11 | VERIFIED COMPLETE |
| P11-03 | Dependency visualization in CLI output. | P11 | VERIFIED COMPLETE |
| P11-04 | Operation impact summaries. | P11 | VERIFIED COMPLETE |
| P11-05 | Resource and fee estimates where supported. | P11 | VERIFIED COMPLETE |
| P11-06 | Conflict detection. | P11 | VERIFIED COMPLETE |
| P11-07 | Duplicate action detection. | P11 | VERIFIED COMPLETE |
| P11-08 | Dependency resolution. | P11 | VERIFIED COMPLETE |
| P11-09 | Plan comparison. | P11 | VERIFIED COMPLETE |
| P11-10 | Plan validation. | P11 | VERIFIED COMPLETE |
| P11-11 | Execution ordering. | P11 | VERIFIED COMPLETE |
| P11-12 | Risk classification. | P11 | VERIFIED COMPLETE |
| P11-13 | Human-readable explanations. | P11 | VERIFIED COMPLETE |

## P12

**Recovery and evidence management.** Durable journals and safe resume. Checksums detect corruption. Directory sync is best effort and lost evidence may block further execution.

* Implementation modules include [executor-evidence-store.ts](../../../../apps/cli/src/executor-evidence-store.ts), [io.ts](../../../../apps/cli/src/io.ts), [recovery-resolution.ts](../../../../apps/cli/src/recovery-resolution.ts), [reset-detector.ts](../../../../packages/core/src/reset-detector.ts).
* Unit or integration checks include [executor-evidence-store.test.ts](../../../../apps/cli/test/executor-evidence-store.test.ts), [recovery-commands.test.ts](../../../../apps/cli/test/recovery-commands.test.ts), [checkpoint-io-edge-cases.test.ts](../../../../apps/cli/test/checkpoint-io-edge-cases.test.ts).
* Live coverage — [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts), [quickstart-claimable-recovery.e2e.ts](../../../../test/e2e/quickstart-claimable-recovery.e2e.ts).
* Guidance in [0015-recovery-evidence.md](../../../../docs/adr/0015-recovery-evidence.md). Issues — [#250](https://github.com/reseed-labs/reseed/issues/250). PRs — [#208](https://github.com/reseed-labs/reseed/pull/208), [#251](https://github.com/reseed-labs/reseed/pull/251).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P12-01 | Durable checkpoints. | P12 | VERIFIED COMPLETE |
| P12-02 | Execution journals. | P12 | VERIFIED COMPLETE |
| P12-03 | Transaction evidence. | P12 | VERIFIED COMPLETE |
| P12-04 | Recovery inspection. | P12 | VERIFIED COMPLETE |
| P12-05 | Reset detection improvements. | P12 | VERIFIED COMPLETE |
| P12-06 | Ambiguous submission handling. | P12 | VERIFIED COMPLETE |
| P12-07 | Partial execution recovery. | P12 | VERIFIED COMPLETE |
| P12-08 | Checkpoint integrity validation. | P12 | VERIFIED COMPLETE |
| P12-09 | Evidence export. | P12 | VERIFIED COMPLETE |
| P12-10 | Execution history. | P12 | VERIFIED COMPLETE |
| P12-11 | Safe resume functionality. | P12 | VERIFIED COMPLETE |
| P12-12 | Durable BalanceID persistence and recovery. | P12 | VERIFIED COMPLETE |
| P12-13 | Duplicate detection. | P12 | VERIFIED COMPLETE |
| P12-14 | Predicate evaluation. | P12 | VERIFIED COMPLETE |
| P12-15 | Live E2E coverage. | P12 | VERIFIED COMPLETE |
| P12-16 | Checkpoint filesystem durability. | P12 | VERIFIED COMPLETE |
| P12-17 | Friendbot funding evidence. | P12 | VERIFIED COMPLETE |

## P13

**Project tooling.** Commands and exit codes. Updated flags and operation descriptions. Deprecated seed is still an alias.

* Implementation modules include [parser.ts](../../../../apps/cli/src/parser.ts), [cli.ts](../../../../apps/cli/src/cli.ts), [exit-codes.ts](../../../../apps/cli/src/exit-codes.ts), [project-tooling.ts](../../../../apps/cli/src/project-tooling.ts).
* Unit or integration checks include [cli.test.ts](../../../../apps/cli/test/cli.test.ts), [cli-json-snapshots.test.ts](../../../../apps/cli/test/cli-json-snapshots.test.ts), [project-tooling.test.ts](../../../../apps/cli/test/project-tooling.test.ts), [windows-paths.test.ts](../../../../apps/cli/test/windows-paths.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts), [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts).
* Guidance in [cli-usage.md](../../../../docs/cli-usage.md). Issues — [#244](https://github.com/reseed-labs/reseed/issues/244). PRs — [#209](https://github.com/reseed-labs/reseed/pull/209), [#249](https://github.com/reseed-labs/reseed/pull/249).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P13-01 | `reseed init` | P13 | VERIFIED COMPLETE |
| P13-02 | `reseed validate` | P13 | VERIFIED COMPLETE |
| P13-03 | `reseed plan` | P13 | VERIFIED COMPLETE |
| P13-04 | `reseed apply` | P13 | VERIFIED COMPLETE |
| P13-05 | `reseed inspect` | P13 | VERIFIED COMPLETE |
| P13-06 | `reseed diff` | P13 | VERIFIED COMPLETE |
| P13-07 | `reseed status` | P13 | VERIFIED COMPLETE |
| P13-08 | `reseed recover` | P13 | VERIFIED COMPLETE |
| P13-09 | `reseed export` | P13 | VERIFIED COMPLETE |
| P13-10 | `reseed doctor` | P13 | VERIFIED COMPLETE |

## P14

**GitHub Actions integration.** Workflow and fixture safety. Repository environment was absent. Configure and approve protected Testnet separately before hosted execution.

* Implementation modules include [run.mjs](../../../../.github/actions/reseed/run.mjs), [testnet.mjs](../../../../.github/actions/reseed/testnet.mjs), [reseed-validate.yml](../../../../.github/workflows/reseed-validate.yml), [reseed-testnet.yml](../../../../.github/workflows/reseed-testnet.yml).
* Unit or integration checks include [integration.test.mjs](../../../../.github/actions/reseed/integration.test.mjs), [quickstart-image-pinning.test.ts](../../../../test/quickstart-image-pinning.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [github-actions-integration-design.md](../../../../docs/github-actions-integration-design.md). Issues — [#245](https://github.com/reseed-labs/reseed/issues/245). PRs — [#210](https://github.com/reseed-labs/reseed/pull/210).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P14-01 | GitHub Actions integration. | P14 | VERIFIED COMPLETE |
| P14-02 | Reusable workflow examples. | P14 | VERIFIED COMPLETE |
| P14-03 | Testnet execution workflows. | P14 | BLOCKED |
| P14-04 | Manifest validation in CI. | P14 | VERIFIED COMPLETE |
| P14-05 | Deterministic test fixtures. | P14 | VERIFIED COMPLETE |
| P14-06 | Safe environment configuration. | P14 | VERIFIED COMPLETE |
| P14-07 | Secret handling guidance. | P14 | VERIFIED COMPLETE |
| P14-08 | Failure reporting. | P14 | VERIFIED COMPLETE |
| P14-09 | Artifact and evidence uploads. | P14 | VERIFIED COMPLETE |
| P14-10 | Network-aware test jobs. | P14 | VERIFIED COMPLETE |
| P14-11 | CI-friendly exit codes. | P14 | VERIFIED COMPLETE |

## P15

**Package distribution.** Three synchronized packages and consumer check. Private distribution passed. npm ownership and actual registry publication are separate.

* Implementation modules include [prepare-release.mjs](../../../../scripts/prepare-release.mjs), [release-lib.mjs](../../../../scripts/release-lib.mjs), [verify-release.mjs](../../../../scripts/verify-release.mjs).
* Unit or integration checks include [release-lib.test.mjs](../../../../scripts/release-lib.test.mjs), [verify-release.mjs](../../../../scripts/verify-release.mjs).
* Live coverage — no live network dependency for this requirement group.
* Guidance in [package-distribution.md](../../../../docs/package-distribution.md). Issues — [#245](https://github.com/reseed-labs/reseed/issues/245). PRs — [#211](https://github.com/reseed-labs/reseed/pull/211).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P15-01 | Stable CLI packaging. | P15 | VERIFIED COMPLETE |
| P15-02 | npm package distribution where appropriate. | P15 | BLOCKED |
| P15-03 | Versioned SDK packages. | P15 | VERIFIED COMPLETE |
| P15-04 | Package exports. | P15 | VERIFIED COMPLETE |
| P15-05 | Type declarations. | P15 | VERIFIED COMPLETE |
| P15-06 | Compatibility checks. | P15 | VERIFIED COMPLETE |
| P15-07 | Installation documentation. | P15 | VERIFIED COMPLETE |
| P15-08 | Release automation. | P15 | VERIFIED COMPLETE |
| P15-09 | Changelog generation. | P15 | VERIFIED COMPLETE |
| P15-10 | Version management. | P15 | VERIFIED COMPLETE |
| P15-11 | Migration guidance. | P15 | VERIFIED COMPLETE |

## P16

**Compatibility and supply-chain security.** Dependency integrity, SBOM and provenance. Unsigned inputs only. Sign-off and any required attestations are outstanding.

* Implementation modules include [security-verify.mjs](../../../../scripts/security-verify.mjs), [security-lib.mjs](../../../../scripts/security-lib.mjs), [package-lock.json](../../../../package-lock.json), [compatibility.yml](../../../../.github/workflows/compatibility.yml).
* Unit or integration checks include [security-lib.test.mjs](../../../../scripts/security-lib.test.mjs), [governance-boundaries.test.ts](../../../../test/governance-boundaries.test.ts), [rpc-redaction.test.ts](../../../../packages/stellar/test/rpc-redaction.test.ts).
* Live coverage — [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts).
* Guidance in [supply-chain.md](../../../../docs/supply-chain.md). Issues — [#241](https://github.com/reseed-labs/reseed/issues/241), [#242](https://github.com/reseed-labs/reseed/issues/242), [#245](https://github.com/reseed-labs/reseed/issues/245). PRs — [#212](https://github.com/reseed-labs/reseed/pull/212), [#246](https://github.com/reseed-labs/reseed/pull/246), [#247](https://github.com/reseed-labs/reseed/pull/247).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P16-01 | Dependency auditing. | P16 | VERIFIED COMPLETE |
| P16-02 | Lockfile integrity. | P16 | VERIFIED COMPLETE |
| P16-03 | Reproducible builds where feasible. | P16 | VERIFIED COMPLETE |
| P16-04 | Supported Node.js versions. | P16 | VERIFIED COMPLETE |
| P16-05 | Stellar SDK compatibility matrix. | P16 | VERIFIED COMPLETE |
| P16-06 | Protocol compatibility documentation. | P16 | VERIFIED COMPLETE |
| P16-07 | License compliance. | P16 | PARTIALLY IMPLEMENTED |
| P16-08 | SBOM generation where appropriate. | P16 | VERIFIED COMPLETE |
| P16-09 | Provenance and release integrity. | P16 | PARTIALLY IMPLEMENTED |
| P16-10 | Security policy. | P16 | VERIFIED COMPLETE |
| P16-11 | Vulnerability reporting process. | P16 | VERIFIED COMPLETE |

## P17

**Execution reporting.** Execution output and diagnostics. Durations and ledgers vary. An execution result does not certify ledger convergence.

* Implementation modules include [execution-report.ts](../../../../packages/core/src/execution-report.ts), [execution-report-v1.schema.json](../../../../schemas/execution-report-v1.schema.json), [cli.ts](../../../../apps/cli/src/cli.ts).
* Unit or integration checks include [execution-report.test.ts](../../../../packages/core/test/execution-report.test.ts), [execution-report.test.ts](../../../../apps/cli/test/execution-report.test.ts), [cli-redaction.test.ts](../../../../apps/cli/test/cli-redaction.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [cli-usage.md](../../../../docs/cli-usage.md). Issues — No separate issue. PRs — [#213](https://github.com/reseed-labs/reseed/pull/213).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P17-01 | Structured execution reports. | P17 | VERIFIED COMPLETE |
| P17-02 | JSON output. | P17 | VERIFIED COMPLETE |
| P17-03 | Human-readable summaries. | P17 | VERIFIED COMPLETE |
| P17-04 | Transaction references. | P17 | VERIFIED COMPLETE |
| P17-05 | Operation-level status. | P17 | VERIFIED COMPLETE |
| P17-06 | Failure diagnostics. | P17 | VERIFIED COMPLETE |
| P17-07 | Execution timing. | P17 | VERIFIED COMPLETE |
| P17-08 | Recovery reports. | P17 | VERIFIED COMPLETE |
| P17-09 | Network metadata. | P17 | VERIFIED COMPLETE |
| P17-10 | Machine-readable evidence. | P17 | VERIFIED COMPLETE |
| P17-11 | CI-compatible output. | P17 | VERIFIED COMPLETE |

## P18

**Ecosystem adoption.** Local onboarding and contributor examples. Resolved the unsupported first example and the two timing failures. No independent adoption claim.

* Implementation modules include [README.md](../../../../README.md), [local-fixture.json](../../../../examples/tutorials/local-fixture.json), [plan.mjs](../../../../examples/integrations/plan.mjs), [wait-quickstart.mjs](https://github.com/reseed-labs/reseed/blob/b9123b8a9c4703a77881c1dd0912c50862fa8462/scripts/wait-quickstart.mjs).
* Unit or integration checks include [adoption-examples.test.ts](../../../../test/adoption-examples.test.ts), [recipes-ci.test.ts](../../../../test/recipes-ci.test.ts).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts).
* Guidance in [tutorial-local-fixture.md](../../../../docs/tutorial-local-fixture.md). Issues — [#244](https://github.com/reseed-labs/reseed/issues/244), [#250](https://github.com/reseed-labs/reseed/issues/250). PRs — [#214](https://github.com/reseed-labs/reseed/pull/214), [#249](https://github.com/reseed-labs/reseed/pull/249), [#251](https://github.com/reseed-labs/reseed/pull/251).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P18-01 | Official documentation. | P18 | VERIFIED COMPLETE |
| P18-02 | Quickstart tutorials. | P18 | VERIFIED COMPLETE |
| P18-03 | Real-world example projects. | P18 | VERIFIED COMPLETE |
| P18-04 | Developer guides. | P18 | VERIFIED COMPLETE |
| P18-05 | Contribution guidelines. | P18 | VERIFIED COMPLETE |
| P18-06 | Issue templates. | P18 | VERIFIED COMPLETE |
| P18-07 | Community feedback. | P18 | IMPLEMENTED BUT UNVERIFIED |
| P18-08 | Integration examples. | P18 | VERIFIED COMPLETE |
| P18-09 | Compatibility guides. | P18 | VERIFIED COMPLETE |
| P18-10 | Maintainer workflows. | P18 | VERIFIED COMPLETE |

## P19

**Governance and sustainability.** Maintenance and disclosure process. Single owner. Independent review coverage and support duration require real maintainers.

* Implementation modules include [CODEOWNERS](../../../../.github/CODEOWNERS), [PULL_REQUEST_TEMPLATE.md](../../../../.github/PULL_REQUEST_TEMPLATE.md), [CONTRIBUTING.md](../../../../CONTRIBUTING.md), [SECURITY.md](../../../../SECURITY.md).
* Unit or integration checks include [governance-boundaries.test.ts](../../../../test/governance-boundaries.test.ts), [docs-drift.test.ts](../../../../test/docs-drift.test.ts).
* Live coverage — no live network dependency for this requirement group.
* Guidance in [maintainer-guide.md](../../../../docs/maintainer-guide.md). Issues — No separate issue. PRs — [#215](https://github.com/reseed-labs/reseed/pull/215).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P19-01 | Contribution policy. | P19 | VERIFIED COMPLETE |
| P19-02 | Release process. | P19 | VERIFIED COMPLETE |
| P19-03 | Maintainer documentation. | P19 | VERIFIED COMPLETE |
| P19-04 | Roadmap governance. | P19 | VERIFIED COMPLETE |
| P19-05 | Security disclosure process. | P19 | VERIFIED COMPLETE |
| P19-06 | Issue triage. | P19 | VERIFIED COMPLETE |
| P19-07 | Version support policy. | P19 | PARTIALLY IMPLEMENTED |
| P19-08 | Deprecation policy. | P19 | VERIFIED COMPLETE |
| P19-09 | Community contribution workflow. | [Review record](11-github-sync-report.md) | PARTIALLY IMPLEMENTED |

## P20

**Reseed 1.0.** Stable gates. RC only. See the release decision. No stable approval, tag or publication.

* Implementation modules include [check-release-contract.mjs](../../../../scripts/check-release-contract.mjs), [contract-snapshot.json](../../../../release/contract-snapshot.json), [prepare-release.yml](../../../../.github/workflows/prepare-release.yml), [CHANGELOG.md](../../../../CHANGELOG.md).
* Unit or integration checks include [contract-snapshot-lib.test.mjs](../../../../scripts/contract-snapshot-lib.test.mjs), [verify-release.mjs](../../../../scripts/verify-release.mjs), [integration.test.mjs](../../../../.github/actions/reseed/integration.test.mjs).
* Live coverage — [quickstart-tutorial.e2e.ts](../../../../test/e2e/quickstart-tutorial.e2e.ts), [quickstart-reset-recovery.e2e.ts](../../../../test/e2e/quickstart-reset-recovery.e2e.ts).
* Guidance in [stable-release-candidate.md](../../../../docs/stable-release-candidate.md). Issues — [#245](https://github.com/reseed-labs/reseed/issues/245). PRs — [#195](https://github.com/reseed-labs/reseed/pull/195), [#216](https://github.com/reseed-labs/reseed/pull/216), [#221](https://github.com/reseed-labs/reseed/pull/221).

| ID | Acceptance criterion | Evidence | Status |
|---|---|---|---|
| P20-01 | Stable public API. | P20 | BLOCKED |
| P20-02 | Stable CLI behavior. | P20 | BLOCKED |
| P20-03 | Verified core functionality. | P20 | VERIFIED COMPLETE |
| P20-04 | Documented supported operations. | P20 | VERIFIED COMPLETE |
| P20-05 | Documented limitations. | P20 | VERIFIED COMPLETE |
| P20-06 | Passing CI. | P20 | BLOCKED |
| P20-07 | Integration tests. | P20 | VERIFIED COMPLETE |
| P20-08 | Reproducible release process. | P20 | VERIFIED COMPLETE |
| P20-09 | Security review. | P20 | BLOCKED |
| P20-10 | Migration and compatibility policy. | P20 | VERIFIED COMPLETE |
| P20-11 | Complete Quickstart. | P20 | VERIFIED COMPLETE |
| P20-12 | Practical examples. | P20 | VERIFIED COMPLETE |
| P20-13 | No misleading feature claims. | P20 | VERIFIED COMPLETE |

## Cross-cutting execution checks

The audit request also groups transaction identity, ledger reconciliation and submission under illustrative Phases 3–5. The project assigns them to P02 and P12. This table keeps that coverage visible without rewriting the original numbering.

| Control | Modules and unit or integration evidence | Live exercise and conclusion |
|---|---|---|
| Identity and repeated occurrences | [Identity policy](../../../../packages/core/src/executor.ts) and [executor tests](../../../../packages/core/test/executor.test.ts) cover logical intent, occurrence, payload conflicts, alias changes and per-occurrence authorizations. [Mapping](../../../../apps/cli/src/execution-requests.ts) binds addresses and normalized amounts. | P02/P12 verified for regular payments. The public [repeat](08-live-network-evidence.md) did not submit. Path transfers retain the P09 limitation. |
| Sequence and submission | [Adapter tests](../../../../apps/cli/test/executor-transaction-adapter.test.ts) verify stale and swapped identities, intent-before-send, competing sends, source reservations and monotonic terminal results. [Composition](../../../../apps/cli/test/executor-composition.test.ts) exercises delayed visibility and exhaustion. | P02 verified for acknowledged sends. No assumption of success on transport error. Testnet reads returned independent terminal results. |
| Interruption and replay | [Storage tests](../../../../apps/cli/test/executor-evidence-store.test.ts) cover pre-write process exit, persisted intent, simulated send, pending result, lock contention, partial writes, corrupt input and migration. [Recovery](../../../../apps/cli/test/recovery-commands.test.ts) reopens stored attempts. | P12 verified in the simulated crash cases and live [reset](../../../../test/e2e/quickstart-reset-recovery.e2e.ts). Physical power loss unverified. |
| Source of truth | [Reconciliation](../../../../packages/core/test/reconciler.test.ts), [reset tests](../../../../packages/core/test/reset-detector.test.ts) and [checkpoint I/O](../../../../apps/cli/test/checkpoint-io-edge-cases.test.ts) distinguish missing, drifted, unknown, conflicting and inconclusive observations. | P02/P12 verified in the disposable reset suite. Missing resources alone cannot identify a fresh network. |
| Signer selection | [Differential operations](../../../../packages/core/test/setoptions-differential.test.ts) and [execution](../../../../apps/cli/test/setoptions-execution.test.ts) cover additive state, explicit removal, capacity, stale thresholds, signature consumption, order and equal-hint tie breaking. | P08 verified for co-signer continuity and lockout refusal. Equal-hint input is synthetic and scoped to ordering. |
| Command contract | [Parser](../../../../apps/cli/src/parser.ts), [CLI integration](../../../../apps/cli/test/cli.test.ts) and [JSON snapshots](../../../../apps/cli/test/cli-json-snapshots.test.ts) cover usage errors, human and JSON modes, deprecated seed and version behavior. | P13/P17 verified by the [CLI exercise](10-documentation-audit.md), including inspect, recover and verify. |
