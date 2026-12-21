import { CORE_PACKAGE_BOUNDARY } from "@reseed-labs/core";

/**
 * Package boundary identifier for `@reseed-labs/cli`.
 *
 * Must never import `@stellar/stellar-sdk` directly.
 */
export const CLI_PACKAGE_BOUNDARY = {
  package: "@reseed-labs/cli",
  coreBoundary: CORE_PACKAGE_BOUNDARY,
} as const;

export { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.js";
export {
  CliOperationError,
  readCheckpointJsonFile,
  readManifestJsonFile,
  sanitizeCliOutput,
  sanitizeCliText,
  writeCheckpointJsonFile,
} from "./io.js";
export {
  CLI_USAGE_TEXT,
  CLI_VERSION,
  SUPPORTED_CLI_COMMANDS,
  parseCliArgs,
  type CliCommandName,
  type ParsedCliAction,
} from "./parser.js";
export {
  runCli,
  type CliFriendbotClient,
  type CliIoStreams,
  type CliRpcClient,
  type CliRuntimeDeps,
  type CliStructuredDiagnostic,
  type FriendbotStepExecution,
} from "./cli.js";
export type { BuiltUnsignedStepOutput, UnsignedBuildErrorCode } from "./seed-helpers.js";
export {
  ExecutionRequestMappingError,
  derivePaymentIdentitiesByStepId,
  mapExecutionStepToRequests,
  mapExecutionStepsToRequests,
  type ExecutionRequest,
  type ExecutionRequestBatchResult,
  type ExecutionRequestMappingContext,
  type ExecutionRequestMappingErrorCode,
  type ExecutionRequestMappingResult,
} from "./execution-requests.js";
export {
  createExecutorTransactionPortAdapter,
  ExecutorTransactionAdapterError,
  type ExecutorTransactionAdapterDeps,
  type ExecutorTransactionAdapterErrorCode,
  type ExecutorTransactionPortAdapter,
} from "./executor-transaction-adapter.js";
export {
  executeScheduledPlan,
  type ExecutorRunnerHalt,
  type ExecutorRunnerInput,
  type ExecutorRunnerPhase,
  type ExecutorRunnerRecoveryObservation,
  type ExecutorRunnerResult,
  type ExecutorRunnerStepResult,
} from "./executor-runner.js";
export {
  createFilesystemExecutorEvidenceStore,
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
  type ExecutorEvidenceStoreErrorCode,
  type FilesystemExecutorEvidenceStoreDeps,
} from "./executor-evidence-store.js";
export {
  createExecutorComposition,
  ExecutorCompositionError,
  type ExecutorComposition,
  type ExecutorCompositionErrorCode,
  type ExecutorCompositionInput,
} from "./executor-composition.js";
export {
  evaluateLedgerAuthorization,
  type EvaluateLedgerAuthorizationInput,
  type LedgerAuthorizationDecision,
  type LedgerAuthorizationFailureReason,
  type LedgerAuthorizationOperation,
} from "./ledger-authorization.js";
