/**
 * CLI-layer adapter from the core `ExecutorTransactionPort` contract
 * (`packages/core/src/executor.ts`) to the Task 2 execution-request mapper
 * (`./execution-requests.js`).
 *
 * Boundary: this adapter maps each requested step through the real Task 2
 * mapper (against the canonical-bound reconciler view captured at
 * construction), builds the exact mapped request with the existing
 * `@reseed/stellar` builders, and signs it in memory via
 * `signTransactionInMemory()`. Only the SDK-free `ExecutorPreparedTransaction`
 * metadata leaves the adapter; signed XDR is kept in a private, unexported
 * `WeakMap` keyed by the exact prepared object returned to the caller.
 * Nothing here submits, polls, retries, or persists anything, and a prepared
 * transaction is never treated as proof of submission or confirmation
 * (ADR-0007 D3/D6). `submit()` and `observe()` remain fail-closed.
 *
 * Excluded by scope: `deploySac` preparation fails closed before any builder
 * or signing call. Steps mapping to multiple transactions (e.g. multi-signer
 * setOptions) cannot be represented as a single `ExecutorPreparedTransaction`
 * and fail closed distinctly (`MULTI_REQUEST_STEP`).
 *
 * Trust boundary: the plan, reconciled view, and address/identity maps in
 * `deps` are retained by reference and bound at construction. Callers must
 * not mutate them afterwards; the trusted composition root owns them.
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
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  buildChangeTrustTransaction,
  buildCreateAccountTransaction,
  buildPaymentTransaction,
  buildSetOptionsTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  sanitizeErrorMessage,
  signTransactionInMemory,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
  type TransactionSignerInput,
  type UnsignedTransactionResult,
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
  | "MAPPING_FAILED"
  | "BUILD_FAILED"
  | "SIGNING_FAILED";

export class ExecutorTransactionAdapterError extends Error {
  readonly code: ExecutorTransactionAdapterErrorCode;
  /** Underlying mapper errors, preserved without lossy transformation. */
  readonly mappingErrors?: readonly ExecutionRequestMappingError[];
  /** Sanitized `@reseed/stellar` error code for build/signing failures. */
  readonly causeCode?: string;

  constructor(
    code: ExecutorTransactionAdapterErrorCode,
    message: string,
    options: {
      readonly mappingErrors?: readonly ExecutionRequestMappingError[];
      readonly causeCode?: string | undefined;
    } = {},
  ) {
    super(sanitizeErrorMessage(message));
    this.name = new.target.name;
    this.code = code;
    if (options.mappingErrors !== undefined) {
      this.mappingErrors = Object.freeze([...options.mappingErrors]);
    }
    if (options.causeCode !== undefined && options.causeCode.length > 0) {
      this.causeCode = sanitizeErrorMessage(options.causeCode);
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
  /**
   * Root seed for derived signers, resolved by the caller through the
   * existing seed boundary (e.g. `resolveRootSeedFromEnv`). The adapter
   * never reads the environment itself and never exposes this value.
   * Required to sign; absent material fails closed at `prepare()`.
   */
  readonly rootSeed?: string;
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
  options: {
    readonly mappingErrors?: readonly ExecutionRequestMappingError[];
    readonly causeCode?: string | undefined;
  } = {},
): never {
  throw new ExecutorTransactionAdapterError(code, message, options);
}

function stellarCauseCode(error: unknown): string | undefined {
  if (error instanceof Error && "code" in error) {
    const code: unknown = (error as { readonly code?: unknown }).code;
    // Stellar error codes are short fixed tokens; anything else is not copied.
    return typeof code === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined;
  }
  return undefined;
}

/**
 * Required signer public keys for a built transaction: the transaction
 * source plus any operation source (from the built result and/or the mapped
 * request DTO), deduplicated in that order. The current mapper never sets
 * an operation source, but completeness must not assume that.
 */
export function collectRequiredSignerPublicKeys(
  built: { readonly sourceAccount: string; readonly operationSourceAccount?: string },
  dtoOperationSource?: string,
): readonly string[] {
  const required: string[] = [built.sourceAccount];
  for (const candidate of [built.operationSourceAccount, dtoOperationSource]) {
    if (candidate !== undefined && !required.includes(candidate)) {
      required.push(candidate);
    }
  }
  return required;
}

async function buildMappedRequest(
  request: ExecutionRequest,
): Promise<UnsignedTransactionResult> {
  switch (request.kind) {
    case "createAccount":
      return buildCreateAccountTransaction(request.request);
    case "setOptions":
      return buildSetOptionsTransaction(request.request);
    case "changeTrust":
      return buildChangeTrustTransaction(request.request);
    case "payment":
      return buildPaymentTransaction(request.request);
    case "deploySac":
      // Defense in depth: prepare() rejects deploySac before building.
      adapterFail(
        "UNSUPPORTED_OPERATION",
        "SAC deployment preparation is not supported by this adapter.",
      );
  }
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
  try {
    assertSupportedNetworkName(deps.network);
    assertNotMainnetPassphrase(getExpectedPassphrase(deps.network));
  } catch {
    adapterFail("INVALID_INPUT", "Adapter network is not supported.");
  }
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

  // Signed XDR lives only here, keyed by the exact prepared object returned
  // to the caller. It is never exported, logged, or serialized, and a copied
  // or forged metadata object cannot retrieve it. A future submission stage
  // inside this closure may consume it without exposing XDR to core.
  const signedTransactionXdrByPrepared = new WeakMap<ExecutorPreparedTransaction, string>();

  function resolveRequiredSigners(
    requiredPublicKeys: readonly string[],
  ): TransactionSignerInput[] {
    const signers: TransactionSignerInput[] = [];
    for (const publicKey of requiredPublicKeys) {
      const account = deps.plan.manifest.accounts.find(
        (candidate) => deps.addresses.get(candidate.alias) === publicKey,
      );
      if (account === undefined) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }
      if (account.source === "external") {
        // Let the stellar signing boundary produce its typed
        // external-signer rejection; secrets are never derived here.
        signers.push({ kind: "external", publicKey, alias: account.alias });
        continue;
      }
      const rootSeed = deps.rootSeed;
      if (rootSeed === undefined) {
        adapterFail("SIGNING_FAILED", "Signing material is unavailable.");
      }
      let derivedPublicKey: string;
      try {
        derivedPublicKey = deriveAccountPublicKey({
          rootSeed,
          network: deps.network,
          alias: account.alias,
        }).publicKey;
      } catch (error) {
        adapterFail("SIGNING_FAILED", "Transaction signing failed.", {
          causeCode: stellarCauseCode(error),
        });
      }
      if (derivedPublicKey !== publicKey) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }
      signers.push({ kind: "derived", alias: account.alias, rootSeed, network: deps.network });
    }
    return signers;
  }

  const port: ExecutorTransactionPort = {
    async prepare(input: {
      readonly step: ExecutionPlanStep;
      readonly allowPayments: boolean;
    }): Promise<ExecutorPreparedTransaction> {
      // Full mapping/validation first (opt-in, identity, status/action,
      // addressing, sequencing), so authorization failures surface typed
      // mapping errors rather than generic build/signing errors.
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
      const request = requests[0] as ExecutionRequest;
      if (request.kind === "deploySac") {
        adapterFail(
          "UNSUPPORTED_OPERATION",
          "SAC deployment preparation is not supported by this adapter.",
        );
      }

      let built: UnsignedTransactionResult;
      try {
        built = await buildMappedRequest(request);
      } catch (error) {
        adapterFail("BUILD_FAILED", "Transaction build failed.", {
          causeCode: stellarCauseCode(error),
        });
      }

      const requiredPublicKeys = collectRequiredSignerPublicKeys(
        built,
        request.request.operationSource,
      );
      const signers = resolveRequiredSigners(requiredPublicKeys);

      let signed;
      try {
        signed = signTransactionInMemory({
          network: deps.network,
          transactionXdr: built.transactionXdr,
          signers,
          allowPayments: input.allowPayments,
        });
      } catch (error) {
        adapterFail("SIGNING_FAILED", "Transaction signing failed.", {
          causeCode: stellarCauseCode(error),
        });
      }
      if (!requiredPublicKeys.every((publicKey) => signed.signerPublicKeys.includes(publicKey))) {
        adapterFail("SIGNING_FAILED", "Required signer could not be established.");
      }

      const prepared: ExecutorPreparedTransaction = Object.freeze({
        preparedTransactionId: `prepared:${signed.txHash}`,
        stepId: request.stepId,
        actionKind: request.actionKind,
        txHash: signed.txHash,
        sourceAccount: signed.sourceAccount,
        transactionSequence: signed.transactionSequence,
        operationTypes: Object.freeze([...signed.operationTypes]),
        timeoutSeconds: built.timeoutSeconds,
        ...(request.kind === "payment" ? { paymentIdentity: request.paymentIdentity } : {}),
      });
      signedTransactionXdrByPrepared.set(prepared, signed.transactionXdr);
      return prepared;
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
