/**
 * CLI-layer adapter from the core `ExecutorTransactionPort` contract
 * (`packages/core/src/executor.ts`) to the Task 2 execution-request mapper
 * (`./execution-requests.js`).
 *
 * Boundary (deliberate and fail-closed): this adapter performs the mapping
 * stage only. It resolves each requested step against the reconciler view
 * captured at construction, assembles the exact Task 2 mapper context, and
 * runs the real mapper batch API — preserving request ordering, per-source
 * sequence allocation, payment identity binding, and `--allow-payments`
 * opt-in exactly as supplied by the port caller. It never builds, signs,
 * submits, polls, or invokes an RPC provider, and a mapped request is never
 * treated as proof of submission or confirmation (ADR-0007 D3/D6).
 *
 * The port's `prepare()` contract requires a signed transaction and its real
 * hash. Signing is outside this adapter's scope, so after successful mapping
 * validation `prepare()` fails closed with a typed unsupported-operation
 * error instead of fabricating prepared-transaction metadata; `submit()` and
 * `observe()` likewise fail closed. Steps that map to multiple transactions
 * (e.g. multi-signer setOptions) cannot be represented as a single
 * `ExecutorPreparedTransaction` and fail closed distinctly. A later task may
 * implement the signing/submission stages behind this same port.
 */
import type {
  ExecutionPlan,
  ExecutionPlanStep,
  ExecutorPreparedTransaction,
  ExecutorSubmissionOutcome,
  ExecutorTransactionPort,
  PaymentIdentity,
  ReconciledPlanStep,
} from "@reseed/core";
import {
  sanitizeErrorMessage,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
} from "@reseed/stellar";
import {
  mapExecutionStepsToRequests,
  type ExecutionRequest,
  type ExecutionRequestMappingContext,
  type ExecutionRequestMappingError,
} from "./execution-requests.js";

export type ExecutorTransactionAdapterErrorCode =
  | "UNSUPPORTED_OPERATION"
  | "MULTI_REQUEST_STEP"
  | "STEP_NOT_FOUND"
  | "INVALID_INPUT"
  | "MAPPING_FAILED";

export class ExecutorTransactionAdapterError extends Error {
  readonly code: ExecutorTransactionAdapterErrorCode;
  /** Underlying mapper errors, preserved without lossy transformation. */
  readonly mappingErrors?: readonly ExecutionRequestMappingError[];

  constructor(
    code: ExecutorTransactionAdapterErrorCode,
    message: string,
    options: { readonly mappingErrors?: readonly ExecutionRequestMappingError[] } = {},
  ) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
    if (options.mappingErrors !== undefined) {
      this.mappingErrors = Object.freeze([...options.mappingErrors]);
    }
  }
}

export interface ExecutorTransactionAdapterDeps {
  /** MUST match `plan.network`; cross-checked at construction. */
  readonly network: SupportedNetwork;
  /** Full execution plan (required by the mapper for payment identity binding). */
  readonly plan: ExecutionPlan;
  /** Reconciler view captured by the caller; steps are looked up by id. */
  readonly reconciledSteps: readonly ReconciledPlanStep[];
  /** Alias → resolved `G...` public key. */
  readonly addresses: ReadonlyMap<string, string>;
  readonly sourceAccountSequences?: ReadonlyMap<string, string>;
  readonly rpcSourceAccountProvider?: RpcSourceAccountProvider;
  readonly paymentIdentities?: ReadonlyMap<string, PaymentIdentity>;
  readonly fallbackSacSourceAlias?: string;
  readonly feeStroops?: string | number;
  readonly timeoutSeconds?: number;
}

export interface ExecutorTransactionPortAdapter extends ExecutorTransactionPort {
  /**
   * Maps the given steps through the real Task 2 mapper as one batch:
   * request ordering, per-source sequence allocation, sequential-fetch
   * marking, and payment identity/opt-in enforcement all come from the
   * mapper unchanged. Throws a typed adapter error (preserving the mapper
   * errors) on any failure; never returns partial output.
   */
  prepareRequests(input: {
    readonly steps: readonly ExecutionPlanStep[];
    readonly allowPayments: boolean;
  }): Promise<readonly ExecutionRequest[]>;
}

function adapterFail(
  code: ExecutorTransactionAdapterErrorCode,
  message: string,
  options: { readonly mappingErrors?: readonly ExecutionRequestMappingError[] } = {},
): never {
  throw new ExecutorTransactionAdapterError(code, message, options);
}

/**
 * Deterministic structural equality over plain execution-plan DTO data
 * (primitives, arrays, and string-keyed objects). Object key order is
 * ignored; array order is significant. Used only as a fallback when object
 * identity does not hold.
 */
function isDeepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => isDeepEqual(value, b[index]))
    );
  }
  const aKeys = Object.keys(a).sort();
  const bKeys = Object.keys(b).sort();
  if (aKeys.length !== bKeys.length) {
    return false;
  }
  const aRecord = a as Record<string, unknown>;
  const bRecord = b as Record<string, unknown>;
  return aKeys.every(
    (key, index) => key === bKeys[index] && isDeepEqual(aRecord[key], bRecord[key]),
  );
}

/**
 * A reconciled step is canonical only if it is the plan's own step object
 * (the planner builds `stepById` from the same objects the reconciler
 * references, so identity normally holds) or a structurally identical copy.
 * A same-ID substituted step never matches.
 */
function isCanonicalPlanStep(
  step: ExecutionPlanStep,
  canonical: ExecutionPlanStep,
): boolean {
  return step === canonical || isDeepEqual(step, canonical);
}

export function createExecutorTransactionPortAdapter(
  deps: ExecutorTransactionAdapterDeps,
): ExecutorTransactionPortAdapter {
  if (deps.plan.network !== deps.network) {
    adapterFail("INVALID_INPUT", "Adapter network does not match plan network.");
  }
  const reconciledById = new Map<string, ReconciledPlanStep>();
  for (const reconciled of deps.reconciledSteps) {
    if (reconciledById.has(reconciled.step.id)) {
      adapterFail(
        "INVALID_INPUT",
        "Adapter reconciled view contains a duplicate step.",
      );
    }
    const canonicalStep = deps.plan.stepById[reconciled.step.id];
    if (canonicalStep === undefined || !isCanonicalPlanStep(reconciled.step, canonicalStep)) {
      adapterFail(
        "INVALID_INPUT",
        "Adapter reconciled view contains a step that does not match the canonical plan step.",
      );
    }
    reconciledById.set(reconciled.step.id, reconciled);
  }

  // prepare()/prepareRequests() resolve steps by id only; mapping always
  // uses the construction-bound reconciled (canonical) step, so a forged
  // step object passed by the caller cannot alter the mapped payload.
  function lookupReconciled(step: ExecutionPlanStep): ReconciledPlanStep {
    const reconciled = reconciledById.get(step.id);
    if (reconciled === undefined) {
      adapterFail(
        "STEP_NOT_FOUND",
        "No reconciled step is available for the requested step.",
      );
    }
    return reconciled;
  }

  function prepareRequestsSync(input: {
    readonly steps: readonly ExecutionPlanStep[];
    readonly allowPayments: boolean;
  }): readonly ExecutionRequest[] {
    if (input.steps.length === 0) {
      adapterFail("INVALID_INPUT", "No steps were supplied for preparation.");
    }
    const seenStepIds = new Set<string>();
    const reconciledSteps: ReconciledPlanStep[] = [];
    for (const step of input.steps) {
      if (seenStepIds.has(step.id)) {
        adapterFail("INVALID_INPUT", "Duplicate step supplied for preparation.");
      }
      seenStepIds.add(step.id);
      reconciledSteps.push(lookupReconciled(step));
    }

    const context: ExecutionRequestMappingContext = {
      network: deps.network,
      plan: deps.plan,
      addresses: deps.addresses,
      ...(deps.sourceAccountSequences !== undefined
        ? { sourceAccountSequences: deps.sourceAccountSequences }
        : {}),
      ...(deps.rpcSourceAccountProvider !== undefined
        ? { rpcSourceAccountProvider: deps.rpcSourceAccountProvider }
        : {}),
      allowPayments: input.allowPayments,
      ...(deps.paymentIdentities !== undefined
        ? { paymentIdentities: deps.paymentIdentities }
        : {}),
      ...(deps.fallbackSacSourceAlias !== undefined
        ? { fallbackSacSourceAlias: deps.fallbackSacSourceAlias }
        : {}),
      ...(deps.feeStroops !== undefined ? { feeStroops: deps.feeStroops } : {}),
      ...(deps.timeoutSeconds !== undefined ? { timeoutSeconds: deps.timeoutSeconds } : {}),
    };
    const result = mapExecutionStepsToRequests(reconciledSteps, context);
    if (!result.ok) {
      const first = result.errors[0];
      adapterFail(
        "MAPPING_FAILED",
        first !== undefined
          ? first.message
          : "Execution request mapping failed.",
        { mappingErrors: result.errors },
      );
    }
    return result.requests;
  }

  // Mapping is synchronous and pure; the promise signature matches the port.
  function prepareRequests(input: {
    readonly steps: readonly ExecutionPlanStep[];
    readonly allowPayments: boolean;
  }): Promise<readonly ExecutionRequest[]> {
    try {
      return Promise.resolve(prepareRequestsSync(input));
    } catch (error) {
      return Promise.reject(
        error instanceof Error
          ? error
          : new ExecutorTransactionAdapterError(
              "MAPPING_FAILED",
              "Execution request mapping failed.",
            ),
      );
    }
  }

  const port: ExecutorTransactionPort = {
    async prepare(input: {
      readonly step: ExecutionPlanStep;
      readonly allowPayments: boolean;
    }): Promise<ExecutorPreparedTransaction> {
      // Full mapping/validation first (opt-in, identity, status/action,
      // addressing, sequencing), so authorization failures surface typed
      // mapping errors rather than a generic unsupported-operation error.
      const requests = await prepareRequests({
        steps: [input.step],
        allowPayments: input.allowPayments,
      });
      if (requests.length !== 1) {
        adapterFail(
          "MULTI_REQUEST_STEP",
          "Step maps to multiple transactions and cannot be represented as a single prepared transaction.",
        );
      }
      // Signing (and therefore a real transaction hash) is outside this
      // adapter's scope; fail closed instead of fabricating prepared metadata.
      adapterFail(
        "UNSUPPORTED_OPERATION",
        "Transaction signing is not implemented by this adapter; a mapped request is not authorization to submit.",
      );
    },
    submit(): Promise<ExecutorSubmissionOutcome> {
      return Promise.reject(
        new ExecutorTransactionAdapterError(
          "UNSUPPORTED_OPERATION",
          "Transaction submission is not implemented by this adapter.",
        ),
      );
    },
    observe(): Promise<ExecutorSubmissionOutcome> {
      return Promise.reject(
        new ExecutorTransactionAdapterError(
          "UNSUPPORTED_OPERATION",
          "Transaction observation is not implemented by this adapter.",
        ),
      );
    },
  };

  return { ...port, prepareRequests };
}
