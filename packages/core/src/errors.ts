import { sanitizeErrorMessage } from "@reseed/stellar";

export type ManifestDiagnosticPhase = "schema" | "resolver";

export type ManifestSchemaDiagnosticCode =
  | "INVALID_MANIFEST"
  | "MISSING_REQUIRED_FIELD"
  | "UNKNOWN_FIELD"
  | "INVALID_TYPE"
  | "INVALID_ENUM"
  | "UNSUPPORTED_VERSION"
  | "MAINNET_REFUSED"
  | "UNSUPPORTED_NETWORK"
  | "INVALID_ALIAS"
  | "INVALID_SEED_CONFIG"
  | "SECRET_NOT_ALLOWED"
  | "INVALID_PUBLIC_KEY"
  | "INVALID_SIGNED_PAYLOAD"
  | "INVALID_HASH_HEX"
  | "INVALID_ASSET_CODE"
  | "INVALID_AMOUNT"
  | "INVALID_LIMIT"
  | "INVALID_THRESHOLD"
  | "INVALID_WEIGHT"
  | "INVALID_SIGNER"
  | "INVALID_FLAGS"
  | "OVERLAPPING_FLAGS"
  | "INVALID_HOME_DOMAIN"
  | "INVALID_DATA_ENTRY"
  | "INVALID_CLAIMABLE_BALANCE"
  | "INVALID_BUMP_SEQUENCE"
  | "INVALID_TRUSTLINE_FLAGS"
  | "INVALID_PATH_PAYMENT"
  | "INVALID_OFFER";

export type ManifestResolverDiagnosticCode =
  | "UNSUPPORTED_RESOURCE"
  | "MISSING_SEED_CONFIG"
  | "DUPLICATE_ALIAS"
  | "DUPLICATE_PUBLIC_KEY"
  | "DUPLICATE_ASSET_IDENTITY"
  | "DUPLICATE_TRUSTLINE"
  | "DUPLICATE_SAC_ASSET"
  | "DUPLICATE_DATA_ENTRY"
  | "DUPLICATE_CLAIMABLE_CLAIM"
  | "DUPLICATE_TRUSTLINE_FLAGS"
  | "DUPLICATE_OFFER_TARGET"
  | "DUPLICATE_SIGNER"
  | "MISSING_REFERENCE"
  | "WRONG_RESOURCE_TYPE"
  | "AMBIGUOUS_REFERENCE"
  | "INVALID_CLAWBACK_ISSUER"
  | "SELF_REFERENCE";

export type ManifestDiagnosticCode =
  | ManifestSchemaDiagnosticCode
  | ManifestResolverDiagnosticCode;

export interface ManifestDiagnostic {
  readonly severity: "error";
  readonly phase: ManifestDiagnosticPhase;
  readonly code: ManifestDiagnosticCode;
  readonly path: string;
  readonly message: string;
}

export function createDiagnostic(
  phase: ManifestDiagnosticPhase,
  code: ManifestDiagnosticCode,
  path: string,
  message: string,
): ManifestDiagnostic {
  return {
    severity: "error",
    phase,
    code,
    path,
    message: sanitizeErrorMessage(message),
  };
}

/**
 * Thrown when strict manifest schema validation or cross-resource resolution fails.
 */
export class ManifestValidationError extends Error {
  readonly diagnostics: readonly ManifestDiagnostic[];

  constructor(diagnostics: readonly ManifestDiagnostic[]) {
    const summary = diagnostics
      .slice(0, 5)
      .map((d) => `[${d.phase}:${d.code}] ${d.path}: ${d.message}`)
      .join("; ");
    const suffix =
      diagnostics.length > 5 ? ` (+${String(diagnostics.length - 5)} more)` : "";
    super(
      sanitizeErrorMessage(
        `Manifest validation failed (${String(diagnostics.length)} error${diagnostics.length === 1 ? "" : "s"}): ${summary}${suffix}`,
      ),
    );
    this.name = new.target.name;
    this.diagnostics = diagnostics;
  }
}

export type PlanDiagnosticCode =
  | "PLAN_DEPENDENCY_CYCLE"
  | "PLAN_MISSING_DEPENDENCY"
  | "PLAN_INVALID_INPUT"
  | "PLAN_UNSUPPORTED_RESOURCE";

export interface PlanDiagnostic {
  readonly severity: "error";
  readonly phase: "planner";
  readonly code: PlanDiagnosticCode;
  readonly path: string;
  readonly message: string;
  readonly cyclePath?: readonly string[];
}

export function createPlanDiagnostic(
  code: PlanDiagnosticCode,
  path: string,
  message: string,
  cyclePath?: readonly string[],
): PlanDiagnostic {
  return {
    severity: "error",
    phase: "planner",
    code,
    path,
    message: sanitizeErrorMessage(message),
    ...(cyclePath !== undefined ? { cyclePath } : {}),
  };
}

/**
 * Thrown when DAG planning fails due to dependency cycles, missing dependencies,
 * unsupported resources, or malformed runtime input.
 */
export class PlanBuildError extends Error {
  readonly diagnostics: readonly PlanDiagnostic[];

  constructor(diagnostics: readonly PlanDiagnostic[]) {
    const summary = diagnostics
      .slice(0, 5)
      .map((d) => `[${d.phase}:${d.code}] ${d.path}: ${d.message}`)
      .join("; ");
    const suffix =
      diagnostics.length > 5 ? ` (+${String(diagnostics.length - 5)} more)` : "";
    super(
      sanitizeErrorMessage(
        `Execution plan build failed (${String(diagnostics.length)} error${diagnostics.length === 1 ? "" : "s"}): ${summary}${suffix}`,
      ),
    );
    this.name = new.target.name;
    this.diagnostics = diagnostics;
  }
}

export type ReconcilerDiagnosticSeverity = "info" | "warning" | "error";

export type ReconcilerDiagnosticCode =
  | "MISSING_ROOT_SEED"
  | "INVALID_ROOT_SEED"
  | "NETWORK_MISMATCH"
  | "RPC_OBSERVATION_FAILED"
  | "MISSING_EXTERNAL_FUNDING"
  | "UNOBSERVABLE_INFLATION_DEST"
  | "PAYMENT_UNVERIFIABLE"
  | "SAC_TARGET_MISMATCH"
  | "UNLISTED_SIGNER_PRESENT"
  | "SIGNER_LOCKOUT_RISK"
  | "INVALID_RESULTING_ACCOUNT_FLAGS"
  | "NON_ED25519_AUTHORIZATION_REQUIRED";

export interface ReconciliationDiagnostic {
  readonly severity: ReconcilerDiagnosticSeverity;
  readonly phase: "reconciler";
  readonly code: ReconcilerDiagnosticCode;
  readonly resourceId: string;
  readonly path: string;
  readonly message: string;
}

export function createReconciliationDiagnostic(
  severity: ReconcilerDiagnosticSeverity,
  code: ReconcilerDiagnosticCode,
  resourceId: string,
  path: string,
  message: string,
): ReconciliationDiagnostic {
  return {
    severity,
    phase: "reconciler",
    code,
    resourceId,
    path,
    message: sanitizeErrorMessage(message),
  };
}

export type ResetDiagnosticSeverity = "info" | "warning" | "error";

export type ResetDiagnosticCode =
  | "NO_BASELINE"
  | "CHECKPOINT_NETWORK_MISMATCH"
  | "LEDGER_HASH_DIVERGENCE"
  | "IDENTICAL_LEDGER_CHECKPOINT"
  | "SEQUENCE_REGRESSION_FORWARD_TIME"
  | "SEQUENCE_REGRESSION_POSSIBLE_LAG"
  | "NON_MONOTONIC_CLOSE_TIME"
  | "LEDGER_ADVANCED"
  | "RPC_HEALTH_UNAVAILABLE"
  | "RPC_OBSERVATION_INCOMPLETE"
  | "MISSING_RESOURCES_NOT_PROOF";

export interface ResetDetectionDiagnostic {
  readonly severity: ResetDiagnosticSeverity;
  readonly phase: "reset";
  readonly code: ResetDiagnosticCode;
  readonly message: string;
}

export function createResetDiagnostic(
  severity: ResetDiagnosticSeverity,
  code: ResetDiagnosticCode,
  message: string,
): ResetDetectionDiagnostic {
  return {
    severity,
    phase: "reset",
    code,
    message: sanitizeErrorMessage(message),
  };
}
