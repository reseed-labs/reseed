# Architecture and source review

The combined functional tree at `ee403f3c3b0bf30ea946223646b88a2dc946f769` contained 52 production TypeScript files and 30,029 lines. A TypeScript syntax-tree inventory counted 72 non-const assertions and 150 catch clauses. No TODO, FIXME, TypeScript diagnostic suppression or inline ESLint suppression was found in that set. These are inventory counts. The review used targeted manual inspection, automated traversal and runtime tests. It does not certify every branch or every export as necessary.

## Boundaries

* [CLI](../../../../apps/cli/src/index.ts) parses inputs, loads seeds, reads files, orchestrates execution and formats diagnostics. [Core](../../../../packages/core/src/index.ts) consumes structured observations. It depends on the Stellar wrapper for public types, keys and pure conversions. The term SDK-independent applies to direct imports. [Stellar](../../../../packages/stellar/src/index.ts) is the single SDK boundary. Root tests include synthetic import strings to check enforcement.
* Following runtime imports yielded no cycle. A first pass included the type-only `RpcAccountSummary` import in `transactions.ts`, which created a spurious edge back through RPC and signing. The emitted JavaScript has no such edge. Project references and strict checking passed.
* The public entrypoints and CLI contract are guarded by [API verification](../../../../scripts/check-public-api.mjs) and [snapshot comparison](../../../../scripts/check-release-contract.mjs). Declaration changes can affect the snapshot even for internal code. No snapshot was regenerated to silence a regression.

## Execution path

The resolver binds canonical aliases before the planner computes a stable topological order. RPC reconciliation distinguishes missing, present, drifted and unknown. A failed read supplies no authority to provision. The mapper checks canonical steps against the plan. The adapter keeps signed envelopes in memory, takes a short evidence lock and records intent before sending. The composition observes a fresh pending hash within a bounded wait. It never holds the lock during a delay. Old unresolved attempts get a separate read-only pass.

Regular payments carry logical, occurrence and payload identities. Checkpoint promotion requires exact success evidence and successful post-run verification. The ordinary reconciler cannot prove a payment from balances. Path payments stay unknown and do not use the ordinary discharge mechanism. Failed or incomplete runs preserve the prior checkpoint. Prior success for one manifest must never be reinterpreted as another transfer.

## Maintenance findings

The largest review surfaces are the CLI command dispatcher, execution request mapper, transaction adapter, core scheduler, schema, reconciler and transaction builders. Shared operation coverage had diverged between project composition, comparison, preview and signing. #246–248 cover those specific defects. Keep cross-layer tests whenever a resource is added. Future decomposition can be incremental. No dependency, database, service or architectural boundary was introduced.

The assertion review included untyped history conversion in `executor-evidence-store.ts` and DTO inspection in `execution-requests.ts`. The latter uses runtime shape validation. The catches that convert store errors to unavailable decisions in the adapter halt processing. A cleanup failure may leave a restrictive temporary file. Tests cover corrupt stores, lock contention, failed replacement and prior checkpoint preservation. A child-process test exits while holding the write lock, after intent, after a simulated send and after a pending response. It verifies preserved checkpoint-independent attempt bytes, lock refusal and unresolved history on restart. The send marker is a test double. An abrupt power cut, adversarial modification by another local administrator and large-scale filesystem fault injection were not reproduced.

## Source inventory

The following module index comes from the combined functional revision. It identifies review locations for the traceability rows. The symbol column gives selected declarations or the entrypoint role. It is not a list of public API promises. Counts give locations to inspect, without assigning severity to syntax.

| Source | Selected symbols | Lines | Assertions | Catches |
|---|---|---:|---:|---:|
| [apps/cli/src/bin.ts](../../../../apps/cli/src/bin.ts) | CLI entrypoint | 5 | 0 | 0 |
| [apps/cli/src/claimable-evidence.ts](../../../../apps/cli/src/claimable-evidence.ts) | `recoverClaimableBalanceIds` | 93 | 0 | 2 |
| [apps/cli/src/clawback-evidence.ts](../../../../apps/cli/src/clawback-evidence.ts) | `clawbackFingerprint`, `resolveClawbackIntent`, `loadClawbackEvidence` | 81 | 0 | 1 |
| [apps/cli/src/cli.ts](../../../../apps/cli/src/cli.ts) | `runCli`, `CliRpcClient`, `CliFriendbotClient` | 2105 | 2 | 18 |
| [apps/cli/src/execution-requests.ts](../../../../apps/cli/src/execution-requests.ts) | `validateMappedSigner`, `derivePaymentIdentitiesByStepId`, `mapExecutionStepToRequests` | 2042 | 7 | 8 |
| [apps/cli/src/executor-composition.ts](../../../../apps/cli/src/executor-composition.ts) | `createExecutorComposition`, `evaluatePaymentDischarge`, `ExecutorCompositionErrorCode` | 348 | 0 | 0 |
| [apps/cli/src/executor-evidence-store.ts](../../../../apps/cli/src/executor-evidence-store.ts) | `writeAllSync`, `createFilesystemExecutorEvidenceStore`, `ExecutorEvidenceStoreErrorCode` | 671 | 7 | 17 |
| [apps/cli/src/executor-rpc-client.ts](../../../../apps/cli/src/executor-rpc-client.ts) | `ExecutorRpcClient` | 46 | 0 | 0 |
| [apps/cli/src/executor-runner.ts](../../../../apps/cli/src/executor-runner.ts) | `executeScheduledPlan`, `ExecutorRunnerInput`, `ExecutorRunnerPhase` | 618 | 8 | 6 |
| [apps/cli/src/executor-transaction-adapter.ts](../../../../apps/cli/src/executor-transaction-adapter.ts) | `collectRequiredSignerPublicKeys`, `deriveNonPaymentAttemptIdentity`, `signerHintBytes` | 2186 | 8 | 14 |
| [apps/cli/src/exit-codes.ts](../../../../apps/cli/src/exit-codes.ts) | `CliExitCode` | 29 | 0 | 0 |
| [apps/cli/src/index.ts](../../../../apps/cli/src/index.ts) | Package exports | 87 | 0 | 0 |
| [apps/cli/src/io.ts](../../../../apps/cli/src/io.ts) | `sanitizeCliText`, `sanitizeCliOutput`, `readManifestJsonFile` | 312 | 3 | 8 |
| [apps/cli/src/ledger-authorization.ts](../../../../apps/cli/src/ledger-authorization.ts) | `applySetOptionsPayload`, `evaluateLedgerAuthorization`, `LedgerAuthorizationOperation` | 393 | 0 | 0 |
| [apps/cli/src/offer-evidence.ts](../../../../apps/cli/src/offer-evidence.ts) | `fingerprintOfferTerms`, `offerPayloadFingerprint`, `loadVerifiedOfferResults` | 194 | 0 | 3 |
| [apps/cli/src/parser.ts](../../../../apps/cli/src/parser.ts) | `parseCliArgs`, `CliCommandName`, `ParsedCliAction` | 385 | 1 | 1 |
| [apps/cli/src/paths.ts](../../../../apps/cli/src/paths.ts) | `isWindowsDriveOrUncPath`, `normalizeCliFilePath`, `validateCheckpointFileTarget` | 144 | 0 | 1 |
| [apps/cli/src/plan-preview.ts](../../../../apps/cli/src/plan-preview.ts) | `formatExecutionPlanPreview` | 23 | 0 | 0 |
| [apps/cli/src/pool-evidence.ts](../../../../apps/cli/src/pool-evidence.ts) | `resolvePoolIntent`, `poolFingerprint`, `loadPoolEvidence` | 74 | 0 | 1 |
| [apps/cli/src/project-files.ts](../../../../apps/cli/src/project-files.ts) | `createProjectDocumentReader` | 26 | 1 | 2 |
| [apps/cli/src/project-tooling.ts](../../../../apps/cli/src/project-tooling.ts) | `initializeProject`, `checkRuntime` | 36 | 0 | 2 |
| [apps/cli/src/recovery-resolution.ts](../../../../apps/cli/src/recovery-resolution.ts) | `recordRecoveryObservations` | 43 | 0 | 0 |
| [apps/cli/src/seed-helpers.ts](../../../../apps/cli/src/seed-helpers.ts) | `resolveRootSeedFromEnv`, `deriveKnownAddressMap`, `mapFlagListToMask` | 997 | 2 | 1 |
| [apps/cli/src/sponsorship-evidence.ts](../../../../apps/cli/src/sponsorship-evidence.ts) | `sponsorshipFingerprint`, `loadSponsorshipEvidence`, `SponsorshipExecutionEvidence` | 76 | 0 | 1 |
| [apps/cli/src/sponsorship-revocation-evidence.ts](../../../../apps/cli/src/sponsorship-revocation-evidence.ts) | `revocationFingerprint`, `loadSponsorshipRevocationEvidence`, `SponsorshipRevocationEvidence` | 92 | 0 | 2 |
| [packages/core/src/errors.ts](../../../../packages/core/src/errors.ts) | `createDiagnostic`, `createPlanDiagnostic`, `createReconciliationDiagnostic` | 234 | 0 | 0 |
| [packages/core/src/evidence-recovery.ts](../../../../packages/core/src/evidence-recovery.ts) | `buildEvidenceRecoveryReport`, `RecoveryObservation`, `RecoveryDecision` | 80 | 0 | 0 |
| [packages/core/src/execution-report.ts](../../../../packages/core/src/execution-report.ts) | `buildExecutionReport`, `ExecutionReportStep`, `ExecutionReport` | 107 | 1 | 0 |
| [packages/core/src/executor.ts](../../../../packages/core/src/executor.ts) | `normalizePaymentAmountToStroops`, `deriveAliasedPaymentLogicalIntentId`, `derivePaymentPayloadFingerprint` | 2546 | 1 | 2 |
| [packages/core/src/index.ts](../../../../packages/core/src/index.ts) | Package exports | 223 | 0 | 0 |
| [packages/core/src/manifest.ts](../../../../packages/core/src/manifest.ts) | `ManifestAccountFlagName`, `ManifestTestSeedConfig`, `ManifestAccountFunding` | 312 | 0 | 0 |
| [packages/core/src/plan-comparison.ts](../../../../packages/core/src/plan-comparison.ts) | `compareExecutionPlans`, `findDuplicatePlanActions`, `PlanComparison` | 82 | 1 | 0 |
| [packages/core/src/plan-preview.ts](../../../../packages/core/src/plan-preview.ts) | `buildExecutionPlanPreview`, `PreviewRisk`, `PreviewDisposition` | 231 | 0 | 0 |
| [packages/core/src/planner.ts](../../../../packages/core/src/planner.ts) | `accountNodeId`, `accountOptionsNodeId`, `assetNodeId` | 1290 | 0 | 1 |
| [packages/core/src/project.ts](../../../../packages/core/src/project.ts) | `resolveProjectReference`, `resolveProjectProfile`, `ProjectResolutionError` | 240 | 3 | 0 |
| [packages/core/src/reconciler.ts](../../../../packages/core/src/reconciler.ts) | `evaluateClaimPredicate`, `assessSetOptionsSafety`, `computeDifferentialSetOptionsOperations` | 2248 | 0 | 12 |
| [packages/core/src/reset-detector.ts](../../../../packages/core/src/reset-detector.ts) | `detectNetworkReset`, `buildIncompleteResetResult`, `inspectNetworkForReset` | 455 | 0 | 3 |
| [packages/core/src/resolver.ts](../../../../packages/core/src/resolver.ts) | `resolveManifestReferences`, `validateAndResolveManifest`, `ManifestResourceKind` | 1231 | 0 | 0 |
| [packages/core/src/schema.ts](../../../../packages/core/src/schema.ts) | `validateManifestSchema`, `parseManifestSchema`, `ManifestSchemaValidationResult` | 2705 | 3 | 4 |
| [packages/stellar/src/clawback-evidence.ts](../../../../packages/stellar/src/clawback-evidence.ts) | `verifyClawbackEvidence` | 55 | 0 | 1 |
| [packages/stellar/src/derivation.ts](../../../../packages/stellar/src/derivation.ts) | `withDerivedEd25519KeypairInternal`, `deriveEd25519KeypairInternal`, `deriveAccountPublicKey` | 308 | 0 | 0 |
| [packages/stellar/src/errors.ts](../../../../packages/stellar/src/errors.ts) | `sanitizeErrorMessage`, `sanitizeErrorCause`, `StellarBoundaryError` | 283 | 5 | 0 |
| [packages/stellar/src/friendbot.ts](../../../../packages/stellar/src/friendbot.ts) | `validateFriendbotUrl`, `computeBackoffDelayMs`, `createFriendbotClientWithTransport` | 685 | 5 | 3 |
| [packages/stellar/src/index.ts](../../../../packages/stellar/src/index.ts) | Package exports | 220 | 0 | 0 |
| [packages/stellar/src/networks.ts](../../../../packages/stellar/src/networks.ts) | `isSupportedNetworkName`, `assertSupportedNetworkName`, `assertNotMainnetPassphrase` | 195 | 1 | 2 |
| [packages/stellar/src/offer-evidence.ts](../../../../packages/stellar/src/offer-evidence.ts) | `bindHistoricalOfferIdentity`, `bindOfferEvidence`, `OfferEvidenceInput` | 177 | 0 | 2 |
| [packages/stellar/src/pool-evidence.ts](../../../../packages/stellar/src/pool-evidence.ts) | `verifyPoolOperationEvidence` | 49 | 0 | 1 |
| [packages/stellar/src/rpc-client.ts](../../../../packages/stellar/src/rpc-client.ts) | `decodeClaimableBalanceResultIdHex`, `createRpcClientWithAdapter`, `RpcHealth` | 963 | 4 | 8 |
| [packages/stellar/src/signing.ts](../../../../packages/stellar/src/signing.ts) | `resolveValidatedNetworkPassphraseInternal`, `scrubSensitiveText`, `decodeClassicTransactionEnvelopeInternal` | 586 | 6 | 4 |
| [packages/stellar/src/sponsorship-evidence.ts](../../../../packages/stellar/src/sponsorship-evidence.ts) | `verifySponsorshipEvidence`, `hasExistingSponsoredSigner`, `verifySponsorshipRevocationEvidence` | 100 | 0 | 2 |
| [packages/stellar/src/transactions.ts](../../../../packages/stellar/src/transactions.ts) | `parseStellarAmountString`, `buildCreateAccountTransaction`, `buildSetOptionsTransaction` | 2204 | 3 | 2 |
| [packages/stellar/src/xdr.ts](../../../../packages/stellar/src/xdr.ts) | `parseClaimableBalanceIdHex`, `assertValidPublicKey`, `assertCanonicalBase64` | 1114 | 0 | 15 |
