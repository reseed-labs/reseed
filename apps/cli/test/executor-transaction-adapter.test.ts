import {
  deriveAccountPublicKey,
  type RpcSourceAccountProvider,
} from "@reseed/stellar";
import { describe, expect, it, vi } from "vitest";
import {
  derivePaymentIdentitiesForManifest,
  validateAndBuildExecutionPlan,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type ExecutorPreparedTransaction,
  type ManifestAccountOptions,
  type ManifestPayment,
  type ManifestSacDeclaration,
  type ManifestTrustline,
  type PaymentIdentity,
  type PaymentIdentityInput,
  type PaymentPlanStep,
  type ReconciledPlanStep,
} from "@reseed/core";
import {
  createExecutorTransactionPortAdapter,
  ExecutorTransactionAdapterError,
  type ExecutorTransactionAdapterDeps,
  type ExecutorTransactionPortAdapter,
} from "../src/executor-transaction-adapter.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-adapter-seed-do-not-use-in-prod";
const TEST_ONLY_FAKE_SECRET = `S${"A".repeat(55)}`;

const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "alice",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "bob",
}).publicKey;
const PK_C = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "carol",
}).publicKey;

interface PlanOverrides {
  readonly options?: ManifestAccountOptions;
  readonly trustlines?: readonly ManifestTrustline[];
  readonly sacs?: readonly ManifestSacDeclaration[];
  readonly payments?: readonly ManifestPayment[];
}

function buildPlan(overrides: PlanOverrides = {}): ExecutionPlan {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "alice", source: "external", publicKey: PK_A },
      {
        alias: "bob",
        source: "external",
        publicKey: PK_B,
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
      },
      {
        alias: "carol",
        source: "external",
        publicKey: PK_C,
        options: overrides.options ?? { homeDomain: "reseed.local" },
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: overrides.trustlines ?? [{ account: "bob", asset: "usdc", limit: "1000" }],
    sacs: overrides.sacs ?? [{ asset: "native", source: "alice" }],
    payments: overrides.payments ?? [
      { from: "bob", to: "carol", asset: "native", amount: "5" },
    ],
  });
}

function getStep(plan: ExecutionPlan, stepId: string): ExecutionPlanStep {
  const step = plan.stepById[stepId];
  if (step === undefined) {
    throw new Error(`Test plan is missing step "${stepId}".`);
  }
  return step;
}

function reconciled(
  step: ExecutionPlanStep,
  status: ReconciledPlanStep["status"],
  actionKind: ReconciledPlanStep["action"]["kind"],
): ReconciledPlanStep {
  return {
    step,
    status,
    action: {
      kind: actionKind,
      stepId: step.id,
      stepKind: step.kind,
      path: step.path,
      description: "test action",
    },
    reasons: [],
  };
}

/** Reconciler-shaped view: the status/action pairs the core reconciler emits. */
function reconciledView(plan: ExecutionPlan): readonly ReconciledPlanStep[] {
  return plan.steps.map((step) => {
    switch (step.kind) {
      case "account":
        return step.id === "account:bob"
          ? reconciled(step, "missing", "create")
          : reconciled(step, "present", "none");
      case "accountOptions":
        return reconciled(step, "drifted", "update");
      case "asset":
        return reconciled(step, "present", "none");
      case "trustline":
        return reconciled(step, "missing", "establishTrustline");
      case "sac":
        return reconciled(step, "missing", "deploySac");
      case "payment":
        return reconciled(step, "unknown", "none");
    }
  });
}

const TEST_ADDRESSES: ReadonlyMap<string, string> = new Map([
  ["alice", PK_A],
  ["bob", PK_B],
  ["carol", PK_C],
]);

const TEST_SEQUENCES: ReadonlyMap<string, string> = new Map([
  [PK_A, "10"],
  [PK_B, "20"],
  [PK_C, "30"],
]);

function paymentIdentitiesForPlan(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string> = TEST_ADDRESSES,
): ReadonlyMap<string, PaymentIdentity> {
  const paymentSteps = plan.steps
    .filter((step): step is PaymentPlanStep => step.kind === "payment")
    .sort((a, b) => a.declarationIndex - b.declarationIndex);
  const inputs: PaymentIdentityInput[] = paymentSteps.map((step) => {
    const resolve = (alias: string): string => {
      const publicKey = addresses.get(alias);
      if (publicKey === undefined) {
        throw new Error("Test address map is missing an alias.");
      }
      return publicKey;
    };
    return {
      network: plan.network,
      ...(step.payment.alias !== undefined ? { paymentAlias: step.payment.alias } : {}),
      sourceAccount: resolve(step.payment.from),
      destinationAccount: resolve(step.payment.to),
      asset:
        step.payment.resolvedAsset.kind === "native"
          ? { kind: "native" as const }
          : {
              kind: "issued" as const,
              code: step.payment.resolvedAsset.asset.code,
              issuer: resolve(step.payment.resolvedAsset.asset.issuer),
            },
      amount: step.payment.amount,
    };
  });
  const identities = derivePaymentIdentitiesForManifest(inputs);
  return new Map(
    paymentSteps.map((step, index) => [step.id, identities[index] as PaymentIdentity]),
  );
}

function makeAdapter(
  plan: ExecutionPlan,
  overrides: Partial<ExecutorTransactionAdapterDeps> = {},
): ExecutorTransactionPortAdapter {
  const deps: ExecutorTransactionAdapterDeps = {
    network: overrides.network ?? "testnet",
    plan,
    reconciledSteps: overrides.reconciledSteps ?? reconciledView(plan),
    addresses: overrides.addresses ?? TEST_ADDRESSES,
    sourceAccountSequences: overrides.sourceAccountSequences ?? TEST_SEQUENCES,
    ...(overrides.rpcSourceAccountProvider !== undefined
      ? { rpcSourceAccountProvider: overrides.rpcSourceAccountProvider }
      : {}),
    paymentIdentities: overrides.paymentIdentities ?? paymentIdentitiesForPlan(plan),
    fallbackSacSourceAlias: overrides.fallbackSacSourceAlias ?? "alice",
    ...(overrides.feeStroops !== undefined ? { feeStroops: overrides.feeStroops } : {}),
    ...(overrides.timeoutSeconds !== undefined
      ? { timeoutSeconds: overrides.timeoutSeconds }
      : {}),
  };
  return createExecutorTransactionPortAdapter(deps);
}

async function captureAdapterError(
  promise: Promise<unknown>,
): Promise<ExecutorTransactionAdapterError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ExecutorTransactionAdapterError);
    return error as ExecutorTransactionAdapterError;
  }
  throw new Error("Expected adapter call to reject, but it resolved.");
}

describe("executor transaction port adapter", () => {
  it("maps a createAccount step through the real Task 2 mapper", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const requests = await adapter.prepareRequests({
      steps: [getStep(plan, "account:bob")],
      allowPayments: false,
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.kind).toBe("createAccount");
    expect(request?.actionKind).toBe("create");
    expect(request?.atomic).toBe(false);
    expect(request?.applicationOrder).toBe(0);
    if (request?.kind !== "createAccount") return;
    expect(request.request).toEqual({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_A, sequence: "10" },
      destination: PK_B,
      startingBalance: "10",
    });
    expect(JSON.stringify(requests)).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(JSON.stringify(requests)).not.toContain("transactionXdr");
  });

  it("preserves input ordering and progresses sequences for a shared source", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    // Deliberately not plan order: SAC (alice) first, then create (alice).
    const requests = await adapter.prepareRequests({
      steps: [getStep(plan, "sac:0"), getStep(plan, "account:bob")],
      allowPayments: false,
    });
    expect(requests.map((entry) => entry.kind)).toEqual(["deploySac", "createAccount"]);
    expect(requests.map((entry) => entry.applicationOrder)).toEqual([0, 1]);
    expect(requests.map((entry) => entry.request.sourceAccount)).toEqual([
      { kind: "snapshot", accountId: PK_A, sequence: "10" },
      { kind: "snapshot", accountId: PK_A, sequence: "11" },
    ]);
  });

  it("tracks sequence metadata independently across multiple source accounts", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const requests = await adapter.prepareRequests({
      steps: [
        getStep(plan, "account:bob"),
        getStep(plan, "payment:0"),
        getStep(plan, "sac:0"),
      ],
      allowPayments: true,
    });
    expect(requests.map((entry) => entry.request.sourceAccount)).toEqual([
      { kind: "snapshot", accountId: PK_A, sequence: "10" },
      { kind: "snapshot", accountId: PK_B, sequence: "20" },
      { kind: "snapshot", accountId: PK_A, sequence: "11" },
    ]);
    const sequences = requests.map(
      (entry) =>
        `${entry.request.sourceAccount.accountId}:${entry.request.sourceAccount.kind === "snapshot" ? entry.request.sourceAccount.sequence : "rpc"}`,
    );
    expect(new Set(sequences).size).toBe(3);
  });

  it("preserves payment identity and occurrence metadata for identical payments", async () => {
    const plan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
      ],
    });
    const adapter = makeAdapter(plan);
    const expected = paymentIdentitiesForPlan(plan);
    const requests = await adapter.prepareRequests({
      steps: [getStep(plan, "payment:0"), getStep(plan, "payment:1")],
      allowPayments: true,
    });
    expect(requests).toHaveLength(2);
    for (const [index, stepId] of ["payment:0", "payment:1"].entries()) {
      const request = requests[index];
      if (request?.kind !== "payment") {
        throw new Error("Expected payment request.");
      }
      expect(request.allowPayments).toBe(true);
      expect(request.paymentIdentity).toEqual(expected.get(stepId));
    }
    const first = requests[0];
    const second = requests[1];
    if (first?.kind === "payment" && second?.kind === "payment") {
      expect(first.paymentIdentity.occurrenceId).not.toBe(
        second.paymentIdentity.occurrenceId,
      );
      expect(first.paymentIdentity.payloadFingerprint).toBe(
        second.paymentIdentity.payloadFingerprint,
      );
    }
  });

  it("rejects payments without opt-in and never bypasses allowPayments", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const error = await captureAdapterError(
      adapter.prepareRequests({
        steps: [getStep(plan, "payment:0")],
        allowPayments: false,
      }),
    );
    expect(error.code).toBe("MAPPING_FAILED");
    expect(error.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_OPT_IN_REQUIRED",
    ]);
  });

  it("rejects missing, malformed, stale, and swapped payment identities", async () => {
    const plan = buildPlan();
    const payment = [getStep(plan, "payment:0")];

    const missing = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: reconciledView(plan),
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: TEST_SEQUENCES,
      fallbackSacSourceAlias: "alice",
    });
    const missingError = await captureAdapterError(
      missing.prepareRequests({ steps: payment, allowPayments: true }),
    );
    expect(missingError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_IDENTITY_REQUIRED",
    ]);

    const valid = paymentIdentitiesForPlan(plan).get("payment:0") as PaymentIdentity;
    const malformed = makeAdapter(plan, {
      paymentIdentities: new Map([
        ["payment:0", { ...valid, logicalIntentId: "not-a-hex-digest" }],
      ]),
    });
    const malformedError = await captureAdapterError(
      malformed.prepareRequests({ steps: payment, allowPayments: true }),
    );
    expect(malformedError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_IDENTITY_MISMATCH",
    ]);
    expect(malformedError.message).not.toContain("not-a-hex-digest");

    const staleIdentity = derivePaymentIdentitiesForManifest([
      {
        network: "testnet",
        sourceAccount: PK_B,
        destinationAccount: PK_C,
        asset: { kind: "native" },
        amount: "6",
      },
    ])[0] as PaymentIdentity;
    const stale = makeAdapter(plan, {
      paymentIdentities: new Map([["payment:0", staleIdentity]]),
    });
    const staleError = await captureAdapterError(
      stale.prepareRequests({ steps: payment, allowPayments: true }),
    );
    expect(staleError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_IDENTITY_MISMATCH",
    ]);

    const twoPaymentPlan = buildPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
      ],
    });
    const identities = [...paymentIdentitiesForPlan(twoPaymentPlan).values()];
    const swapped = makeAdapter(twoPaymentPlan, {
      paymentIdentities: new Map<string, PaymentIdentity>([
        ["payment:0", identities[1] as PaymentIdentity],
        ["payment:1", identities[0] as PaymentIdentity],
      ]),
    });
    const swappedError = await captureAdapterError(
      swapped.prepareRequests({
        steps: [getStep(twoPaymentPlan, "payment:0")],
        allowPayments: true,
      }),
    );
    expect(swappedError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_IDENTITY_MISMATCH",
    ]);
  });

  it("propagates sanitized typed errors and returns no partial batch output", async () => {
    const plan = buildPlan();
    const badAddresses = new Map<string, string>(TEST_ADDRESSES);
    badAddresses.set("bob", TEST_ONLY_FAKE_SECRET);
    const adapter = makeAdapter(plan, { addresses: badAddresses });

    let resolved: unknown;
    let caught: unknown;
    try {
      resolved = await adapter.prepareRequests({
        steps: [getStep(plan, "payment:0")],
        allowPayments: true,
      });
    } catch (error) {
      caught = error;
    }
    expect(resolved).toBeUndefined();
    expect(caught).toBeInstanceOf(ExecutorTransactionAdapterError);
    if (caught instanceof ExecutorTransactionAdapterError) {
      expect(caught.code).toBe("MAPPING_FAILED");
      expect(caught.mappingErrors?.map((entry) => entry.code)).toEqual([
        "ADDRESS_INVALID",
      ]);
      expect(caught.message).not.toContain(TEST_ONLY_FAKE_SECRET);
      expect(JSON.stringify(caught)).not.toContain(TEST_ONLY_FAKE_SECRET);
    }

    // A valid step followed by a failing payment yields no partial output.
    const optInAdapter = makeAdapter(plan);
    let batchResolved: unknown;
    try {
      batchResolved = await optInAdapter.prepareRequests({
        steps: [getStep(plan, "account:bob"), getStep(plan, "payment:0")],
        allowPayments: false,
      });
    } catch {
      batchResolved = undefined;
    }
    expect(batchResolved).toBeUndefined();
  });

  it("rejects duplicate, empty, and unreconciled step inputs fail-closed", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);

    const emptyError = await captureAdapterError(
      adapter.prepareRequests({ steps: [], allowPayments: false }),
    );
    expect(emptyError.code).toBe("INVALID_INPUT");

    const bob = getStep(plan, "account:bob");
    const duplicateError = await captureAdapterError(
      adapter.prepareRequests({ steps: [bob, bob], allowPayments: false }),
    );
    expect(duplicateError.code).toBe("INVALID_INPUT");

    const withoutTrustline = makeAdapter(plan, {
      reconciledSteps: reconciledView(plan).filter(
        (entry) => entry.step.id !== "trustline:0",
      ),
    });
    const missingError = await captureAdapterError(
      withoutTrustline.prepareRequests({
        steps: [getStep(plan, "trustline:0")],
        allowPayments: false,
      }),
    );
    expect(missingError.code).toBe("STEP_NOT_FOUND");

    expect(() =>
      createExecutorTransactionPortAdapter({
        network: "testnet",
        plan,
        reconciledSteps: [
          reconciled(bob, "missing", "create"),
          reconciled(bob, "missing", "create"),
        ],
        addresses: TEST_ADDRESSES,
      }),
    ).toThrow(ExecutorTransactionAdapterError);
    expect(() =>
      makeAdapter(plan, { network: "futurenet" }),
    ).toThrow(ExecutorTransactionAdapterError);
  });

  it("marks repeated RPC sources for sequential fetching without invoking the provider", async () => {
    const plan = buildPlan();
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const rpcProvider: RpcSourceAccountProvider = {
      config: { name: "testnet" },
      getAccountSummary,
    };
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: rpcProvider,
    });
    const requests = await adapter.prepareRequests({
      steps: [getStep(plan, "account:bob"), getStep(plan, "sac:0")],
      allowPayments: false,
    });
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.requiresSequentialSourceFetch).toBe(true);
      expect(request.request.sourceAccount.kind).toBe("rpc");
    }
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("fails closed on signing, submission, and observation with no side effects", async () => {
    const plan = buildPlan();
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: {
        config: { name: "testnet" },
        getAccountSummary,
      },
    });

    // prepare() maps and validates first, then refuses the signing stage.
    const prepareError = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "account:bob"), allowPayments: false }),
    );
    expect(prepareError.code).toBe("UNSUPPORTED_OPERATION");

    // Authorization failures surface as mapping errors, not unsupported.
    const optInError = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "payment:0"), allowPayments: false }),
    );
    expect(optInError.code).toBe("MAPPING_FAILED");
    expect(optInError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_OPT_IN_REQUIRED",
    ]);

    const prepared = {
      preparedTransactionId: "test-prepared",
      stepId: "account:bob",
      actionKind: "create",
      txHash: "a".repeat(64),
      sourceAccount: PK_A,
      transactionSequence: "11",
      operationTypes: ["createAccount"],
    } as ExecutorPreparedTransaction;
    const submitError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: true }),
    );
    expect(submitError.code).toBe("UNSUPPORTED_OPERATION");

    const observeError = await captureAdapterError(adapter.observe("a".repeat(64)));
    expect(observeError.code).toBe("UNSUPPORTED_OPERATION");
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("rejects multi-request steps at prepare() while prepareRequests preserves them", async () => {
    const plan = buildPlan({
      options: {
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
        ],
      },
    });
    const adapter = makeAdapter(plan);
    const step = getStep(plan, "account-options:carol");

    const requests = await adapter.prepareRequests({
      steps: [step],
      allowPayments: false,
    });
    expect(requests).toHaveLength(2);
    expect(requests.map((entry) => entry.applicationOrder)).toEqual([0, 1]);

    const error = await captureAdapterError(
      adapter.prepare({ step, allowPayments: false }),
    );
    expect(error.code).toBe("MULTI_REQUEST_STEP");
  });

  it("accepts canonical plan steps by identity and by structural copy", async () => {
    const plan = buildPlan();
    // Identity: reconciled view built from the plan's own step objects.
    const byIdentity = makeAdapter(plan);
    const identityRequests = await byIdentity.prepareRequests({
      steps: [getStep(plan, "account:bob")],
      allowPayments: false,
    });
    expect(identityRequests).toHaveLength(1);

    // Structural copy: deep-cloned steps with no shared references still
    // bind, because every execution-relevant field is identical.
    const clonedView = reconciledView(plan).map((entry) =>
      reconciled(
        JSON.parse(JSON.stringify(entry.step)) as ExecutionPlanStep,
        entry.status,
        entry.action.kind,
      ),
    );
    const byCopy = makeAdapter(plan, { reconciledSteps: clonedView });
    const copyRequests = await byCopy.prepareRequests({
      steps: [getStep(plan, "payment:0")],
      allowPayments: true,
    });
    expect(copyRequests).toHaveLength(1);
    const payment = copyRequests[0];
    if (payment?.kind !== "payment") {
      throw new Error("Expected payment request.");
    }
    expect(payment.request.amount).toBe("5");
  });

  it("rejects same-ID substituted account, trustline, and options steps at construction", () => {
    const plan = buildPlan();

    const substitutedAccount = (() => {
      const step = getStep(plan, "account:bob");
      if (step.kind !== "account" || step.account.funding?.method !== "createAccount") {
        throw new Error("Expected createAccount-funded account step.");
      }
      return {
        ...step,
        account: {
          ...step.account,
          funding: { ...step.account.funding, startingBalance: "999" },
        },
      } satisfies ExecutionPlanStep;
    })();
    expect(() =>
      makeAdapter(plan, {
        reconciledSteps: [
          ...reconciledView(plan).filter((entry) => entry.step.id !== "account:bob"),
          reconciled(substitutedAccount, "missing", "create"),
        ],
      }),
    ).toThrow(ExecutorTransactionAdapterError);
    try {
      makeAdapter(plan, {
        reconciledSteps: [
          ...reconciledView(plan).filter((entry) => entry.step.id !== "account:bob"),
          reconciled(substitutedAccount, "missing", "create"),
        ],
      });
    } catch (error) {
      expect(error).toBeInstanceOf(ExecutorTransactionAdapterError);
      if (error instanceof ExecutorTransactionAdapterError) {
        expect(error.code).toBe("INVALID_INPUT");
        expect(error.message).not.toContain("999");
      }
    }

    const trustlineStep = getStep(plan, "trustline:0");
    if (trustlineStep.kind !== "trustline") {
      throw new Error("Expected trustline step.");
    }
    const substitutedTrustline: ExecutionPlanStep = {
      ...trustlineStep,
      trustline: { ...trustlineStep.trustline, limit: "1" },
    };
    expect(() =>
      makeAdapter(plan, {
        reconciledSteps: [
          ...reconciledView(plan).filter((entry) => entry.step.id !== "trustline:0"),
          reconciled(substitutedTrustline, "missing", "establishTrustline"),
        ],
      }),
    ).toThrow(ExecutorTransactionAdapterError);

    const optionsStep = getStep(plan, "account-options:carol");
    if (optionsStep.kind !== "accountOptions") {
      throw new Error("Expected accountOptions step.");
    }
    const substitutedOptions: ExecutionPlanStep = {
      ...optionsStep,
      options: { ...optionsStep.options, homeDomain: "evil.example" },
    };
    expect(() =>
      makeAdapter(plan, {
        reconciledSteps: [
          ...reconciledView(plan).filter((entry) => entry.step.id !== "account-options:carol"),
          reconciled(substitutedOptions, "drifted", "update"),
        ],
      }),
    ).toThrow(ExecutorTransactionAdapterError);
  });

  it("cannot map altered data from a forged step passed to prepare or prepareRequests", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const canonicalPayment = getStep(plan, "payment:0");
    if (canonicalPayment.kind !== "payment") {
      throw new Error("Expected payment step.");
    }
    const forgedPayment: ExecutionPlanStep = {
      ...canonicalPayment,
      payment: { ...canonicalPayment.payment, amount: "6", to: "alice" },
    };

    // prepareRequests resolves by id to the bound canonical step: the
    // forged amount/destination never reach the mapper output.
    const requests = await adapter.prepareRequests({
      steps: [forgedPayment],
      allowPayments: true,
    });
    expect(requests).toHaveLength(1);
    const payment = requests[0];
    if (payment?.kind !== "payment") {
      throw new Error("Expected payment request.");
    }
    expect(payment.request.amount).toBe("5");
    expect(payment.request.destination).toBe(PK_C);
    expect(payment.paymentIdentity).toEqual(
      paymentIdentitiesForPlan(plan).get("payment:0"),
    );

    // prepare() likewise maps the canonical step (then fails closed at the
    // signing stage) rather than the forged payload.
    const error = await captureAdapterError(
      adapter.prepare({ step: forgedPayment, allowPayments: true }),
    );
    expect(error.code).toBe("UNSUPPORTED_OPERATION");
  });
});
