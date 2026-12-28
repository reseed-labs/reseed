import {
  buildCreateAccountTransaction,
  buildDeploySacTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
  type RpcAccountSummary,
  type RpcSourceAccountProvider,
  type SubmitSignedTransactionInput,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

vi.mock("@reseed-labs/stellar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@reseed-labs/stellar")>();
  return {
    ...actual,
    buildDeploySacTransaction: vi.fn(actual.buildDeploySacTransaction),
    signTransactionInMemory: vi.fn(actual.signTransactionInMemory),
  };
});

const mockBuildDeploySac = vi.mocked(buildDeploySacTransaction);
const mockSignTransaction = vi.mocked(signTransactionInMemory);

beforeEach(() => {
  mockBuildDeploySac.mockClear();
  mockSignTransaction.mockClear();
});
import {
  derivePaymentIdentitiesForManifest,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type ExecutorAttemptHistory,
  type ExecutorPreparedTransaction,
  type ManifestAccountOptions,
  type ManifestPayment,
  type ManifestSacDeclaration,
  type ManifestTrustline,
  type PaymentIdentity,
  type PaymentIdentityInput,
  type PaymentPlanStep,
  type ReconciledPlanStep,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import {
  collectRequiredSignerPublicKeys,
  createExecutorTransactionPortAdapter,
  deriveNonPaymentAttemptIdentity,
  ExecutorTransactionAdapterError,
  type ExecutorTransactionAdapterDeps,
  type ExecutorTransactionPortAdapter,
} from "../src/executor-transaction-adapter.js";
import {
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";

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
  readonly startingBalance?: string;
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
        funding: {
          method: "createAccount",
          from: "alice",
          startingBalance: overrides.startingBalance ?? "10",
        },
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

/** Same shape as buildPlan, but accounts are derived from the test seed so they can sign. */
function buildDerivedPlan(overrides: PlanOverrides = {}): ExecutionPlan {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
    accounts: [
      { alias: "alice", source: "derived" },
      {
        alias: "bob",
        source: "derived",
        funding: {
          method: "createAccount",
          from: "alice",
          startingBalance: overrides.startingBalance ?? "10",
        },
      },
      {
        alias: "carol",
        source: "derived",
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
      case "dataEntry":
        return reconciled(step, "present", "none");
      case "claimableBalance":
      case "claimableClaim":
      case "bumpSequence":
      case "trustlineFlags":
        return reconciled(step, "present", "none");
      case "sponsorshipRevocation":
      case "poolShareTrustline":
      case "poolOperation":
      case "clawback":
        return reconciled(step, "unknown", "none");
      case "offer":
      case "pathPayment":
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
    rootSeed: overrides.rootSeed ?? TEST_ONLY_ROOT_SEED,
    ...(overrides.evidenceStore !== undefined
      ? { evidenceStore: overrides.evidenceStore }
      : {}),
    ...(overrides.rpcClient !== undefined ? { rpcClient: overrides.rpcClient } : {}),
    ...(overrides.now !== undefined ? { now: overrides.now } : {}),
    ...(overrides.deliberatePaymentReauthorization !== undefined
      ? { deliberatePaymentReauthorization: overrides.deliberatePaymentReauthorization }
      : {}),
    ...(overrides.authorizedUnmatchedPaymentHistories !== undefined
      ? { authorizedUnmatchedPaymentHistories: overrides.authorizedUnmatchedPaymentHistories }
      : {}),
    ...(overrides.feeStroops !== undefined ? { feeStroops: overrides.feeStroops } : {}),
    ...(overrides.timeoutSeconds !== undefined
      ? { timeoutSeconds: overrides.timeoutSeconds }
      : {}),
  };
  return createExecutorTransactionPortAdapter(deps);
}

function ledgerEntry(
  accountId: string,
  overrides: Partial<DecodedAccountEntry> = {},
): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "1000000",
    sequence: TEST_SEQUENCES.get(accountId) ?? "10",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 1, medium: 1, high: 1 },
    signers: [],
    ...overrides,
  };
}

function makeMemoryEvidenceStore(
  initialAttempts: readonly TransactionAttemptEvidence[] = [],
): { readonly store: ExecutorEvidenceStore; readonly getHistory: () => ExecutorAttemptHistory } {
  let history: ExecutorAttemptHistory = {
    version: 1,
    network: "testnet",
    networkPassphrase: getExpectedPassphrase("testnet"),
    attempts: [...initialAttempts],
  };
  const freezeDeep = (value: unknown): void => {
    if (value !== null && typeof value === "object") {
      for (const child of Object.values(value)) freezeDeep(child);
      Object.freeze(value);
    }
  };
  const store: ExecutorEvidenceStore = {
    load: () => Promise.resolve(structuredClone(history)),
    persist: (attempt) => {
      history = {
        ...history,
        attempts: [
          ...history.attempts.filter((existing) => existing.attemptId !== attempt.attemptId),
          structuredClone(attempt),
        ],
      };
      return Promise.resolve();
    },
    withHistory<T>(
      fn: (history: ExecutorAttemptHistory) =>
        | { readonly result: T }
        | { readonly history: ExecutorAttemptHistory; readonly result: T },
    ): Promise<T> {
      try {
        const frozen: ExecutorAttemptHistory = structuredClone(history);
        freezeDeep(frozen);
        const outcome = fn(frozen);
        if ("history" in outcome) {
          const validated = validateAttemptHistory(outcome.history, "testnet");
          if (!validated.ok) {
            throw new ExecutorEvidenceStoreError(
              "STORE_INVALID",
              "Evidence history returned by the transaction callback is invalid.",
            );
          }
          history = validated.history;
        }
        return Promise.resolve(outcome.result);
      } catch (error) {
        return Promise.reject(
          error instanceof Error ? error : new Error("Evidence store operation failed."),
        );
      }
    },
  };
  return { store, getHistory: () => structuredClone(history) };
}

interface FakeRpcClient {
  readonly client: NonNullable<ExecutorTransactionAdapterDeps["rpcClient"]>;
  readonly sendSignedTransaction: Mock<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >;
  readonly getTransactionStatus: Mock<
    (txHash: string) => Promise<TransactionObservationResult>
  >;
  readonly getAccountEntry: Mock<
    (accountId: string) => Promise<DecodedAccountEntry | null>
  >;
  readonly getNetwork: Mock<
    () => Promise<{ network: SupportedNetwork; passphrase: string; protocolVersion: string }>
  >;
}

function makeFakeRpcClient(
  entries: ReadonlyMap<string, DecodedAccountEntry | null> = new Map(),
): FakeRpcClient {
  const sendSignedTransaction = vi.fn<(input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>>(
    () => Promise.reject(new Error("send mock not configured")),
  );
  const getTransactionStatus = vi.fn<(txHash: string) => Promise<TransactionObservationResult>>(
    () => Promise.reject(new Error("observe mock not configured")),
  );
  const getAccountEntry = vi.fn((accountId: string): Promise<DecodedAccountEntry | null> => {
    const entry = entries.get(accountId);
    return Promise.resolve(entry === undefined ? ledgerEntry(accountId) : entry);
  });
  const getNetwork = vi.fn<
    () => Promise<{ network: SupportedNetwork; passphrase: string; protocolVersion: string }>
  >(() =>
    Promise.resolve({
      network: "testnet",
      passphrase: getExpectedPassphrase("testnet"),
      protocolVersion: "20",
    }),
  );
  return {
    client: {
      config: { name: "testnet", passphrase: getExpectedPassphrase("testnet") },
      getNetwork,
      getAccountEntry,
      sendSignedTransaction,
      getTransactionStatus,
    } as unknown as FakeRpcClient["client"],
    sendSignedTransaction,
    getTransactionStatus,
    getAccountEntry,
    getNetwork,
  };
}

function sendResultFor(
  prepared: { readonly txHash: string; readonly sourceAccount: string; readonly transactionSequence: string },
  overrides: Partial<TransactionExecutionResult> = {},
): TransactionExecutionResult {
  return {
    outcome: "pending",
    ambiguous: true,
    resubmissionProhibited: true,
    network: "testnet",
    txHash: prepared.txHash,
    sourceAccount: prepared.sourceAccount,
    transactionSequence: prepared.transactionSequence,
    operationCount: 1,
    sendAttempts: 1,
    pollAttempts: 0,
    sendStatus: "PENDING",
    diagnostic: "",
    ...overrides,
  };
}

function observationFor(
  prepared: { readonly txHash: string },
  overrides: Partial<TransactionObservationResult> = {},
): TransactionObservationResult {
  return {
    outcome: "pending",
    ambiguous: true,
    network: "testnet",
    txHash: prepared.txHash,
    getStatus: "NOT_FOUND",
    diagnostic: "",
    ...overrides,
  };
}

/**
 * Leaves a durable intent_recorded attempt: the post-send evidence transition
 * write fails (simulating a crash/persistence failure after the send), so the
 * attempt stays intent_recorded with a known txHash for observe() recovery.
 */
async function prepareIntentRecordedAttempt(): Promise<{
  readonly adapter: ExecutorTransactionPortAdapter;
  readonly memory: ReturnType<typeof makeMemoryEvidenceStore>;
  readonly fake: FakeRpcClient;
  readonly prepared: Awaited<ReturnType<ExecutorTransactionPortAdapter["prepare"]>>;
}> {
  const plan = buildDerivedPlan();
  const memory = makeMemoryEvidenceStore();
  const fake = makeFakeRpcClient();
  let withHistoryCalls = 0;
  const store: ExecutorEvidenceStore = {
    load: () => memory.store.load(),
    persist: (attempt) => memory.store.persist(attempt),
    withHistory: (fn) => {
      withHistoryCalls += 1;
      if (withHistoryCalls === 2) {
        return Promise.reject(
          new ExecutorEvidenceStoreError("STORE_UNREADABLE", "post-send write failed"),
        );
      }
      return memory.store.withHistory(fn);
    },
  };
  const adapter = makeLifecycleAdapter(plan, fake, { store });
  const prepared = await adapter.prepare({
    step: getStep(plan, "account:bob"),
    allowPayments: false,
  });
  fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
  const error = await captureAdapterError(adapter.submit({ prepared, allowPayments: false }));
  expect(error.code).toBe("TRANSITION_FAILED");
  expect(memory.getHistory().attempts[0]?.stage).toBe("intent_recorded");
  return { adapter, memory, fake, prepared };
}

function makeLifecycleAdapter(
  plan: ExecutionPlan,
  fake: FakeRpcClient,
  memory: { readonly store: ExecutorEvidenceStore },
  overrides: Partial<ExecutorTransactionAdapterDeps> = {},
): ExecutorTransactionPortAdapter {
  return makeAdapter(plan, {
    evidenceStore: memory.store,
    rpcClient: fake.client,
    now: () => "2026-12-07T00:02:00.000Z",
    ...overrides,
  });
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

  it("prepares and signs in memory while submit and observe remain fail-closed", async () => {
    const plan = buildDerivedPlan();
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const adapter = makeAdapter(plan, {
      rpcSourceAccountProvider: {
        config: { name: "testnet" },
        getAccountSummary,
      },
    });

    // prepare() now builds and signs in memory and returns real metadata.
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    expect(prepared.txHash).toMatch(/^[0-9a-f]{64}$/);
    expect(prepared.sourceAccount).toBe(PK_A);
    expect(prepared.transactionSequence).toBe("11");
    expect(prepared.operationTypes).toEqual(["createAccount"]);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);

    // Authorization failures surface before building/signing as mapping errors.
    const optInError = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "payment:0"), allowPayments: false }),
    );
    expect(optInError.code).toBe("MAPPING_FAILED");
    expect(optInError.mappingErrors?.map((entry) => entry.code)).toEqual([
      "PAYMENT_OPT_IN_REQUIRED",
    ]);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);

    // Without evidence-store/RPC lifecycle deps, submit/observe fail closed.
    const submitError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: true }),
    );
    expect(submitError.code).toBe("INVALID_INPUT");

    const observeError = await captureAdapterError(adapter.observe("a".repeat(64)));
    expect(observeError.code).toBe("INVALID_INPUT");
    // Snapshot sources were used throughout: the RPC provider stayed untouched.
    expect(getAccountSummary).not.toHaveBeenCalled();
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
  });

  it("maps multi-signer steps to one convergence request; prepare fails closed without observed-entry access", async () => {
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
    // ADR-0010 D5: exactly one convergence request (never per-signer txs).
    expect(requests).toHaveLength(1);
    expect(requests[0]?.kind).toBe("setOptionsConvergence");
    expect(requests.map((entry) => entry.applicationOrder)).toEqual([0]);

    // Without an RPC client the adapter cannot fetch the observed entry to
    // compute the differential, so prepare fails closed (BUILD_FAILED).
    const error = await captureAdapterError(
      adapter.prepare({ step, allowPayments: false }),
    );
    expect(error.code).toBe("BUILD_FAILED");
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
    const plan = buildDerivedPlan();
    const adapter = makeAdapter(plan, { timeoutSeconds: 0 });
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

    // prepare() likewise signs the canonical payload, producing exactly the
    // transaction of the canonical step — never the forged amount/destination.
    const forgedPrepared = await adapter.prepare({
      step: forgedPayment,
      allowPayments: true,
    });
    const canonicalPrepared = await makeAdapter(plan, { timeoutSeconds: 0 }).prepare({
      step: canonicalPayment,
      allowPayments: true,
    });
    expect(forgedPrepared).not.toBe(canonicalPrepared);
    expect(forgedPrepared.txHash).toBe(canonicalPrepared.txHash);
    expect(forgedPrepared.sourceAccount).toBe(PK_B);
    expect(forgedPrepared.paymentIdentity).toEqual(
      paymentIdentitiesForPlan(plan).get("payment:0"),
    );
  });

  it("prepares and signs every approved operation kind with correct metadata", async () => {
    const plan = buildDerivedPlan();
    const cases = [
      {
        stepId: "account:bob",
        actionKind: "create",
        sourceAccount: PK_A,
        transactionSequence: "11",
        operationTypes: ["createAccount"],
        allowPayments: false,
      },
      {
        stepId: "account-options:carol",
        actionKind: "update",
        sourceAccount: PK_C,
        transactionSequence: "31",
        operationTypes: ["setOptions"],
        allowPayments: false,
      },
      {
        stepId: "trustline:0",
        actionKind: "establishTrustline",
        sourceAccount: PK_B,
        transactionSequence: "21",
        operationTypes: ["changeTrust"],
        allowPayments: false,
      },
      {
        stepId: "payment:0",
        actionKind: "payment",
        sourceAccount: PK_B,
        transactionSequence: "21",
        operationTypes: ["payment"],
        allowPayments: true,
      },
    ] as const;
    for (const expected of cases) {
      // Fresh adapter per case: the sequence guard blocks a second
      // preparation for a source with a non-terminal prepared transaction.
      // The fake RPC client supplies the observed entry the convergence
      // path needs to compute its differential (ADR-0010 D5).
      const caseAdapter = makeAdapter(plan, {
        timeoutSeconds: 600,
        rpcClient: makeFakeRpcClient().client,
      });
      const prepared = await caseAdapter.prepare({
        step: getStep(plan, expected.stepId),
        allowPayments: expected.allowPayments,
      });
      expect(prepared.stepId).toBe(expected.stepId);
      expect(prepared.actionKind).toBe(expected.actionKind);
      expect(prepared.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect(prepared.preparedTransactionId).toBe(`prepared:${prepared.txHash}`);
      expect(prepared.sourceAccount).toBe(expected.sourceAccount);
      expect(prepared.transactionSequence).toBe(expected.transactionSequence);
      expect(prepared.operationTypes).toEqual(expected.operationTypes);
      expect(prepared.timeoutSeconds).toBe(600);
      expect(JSON.stringify(prepared)).not.toContain("transactionXdr");
      expect(JSON.stringify(prepared)).not.toContain(TEST_ONLY_ROOT_SEED);
      if (expected.stepId === "payment:0") {
        expect(prepared.paymentIdentity).toEqual(
          paymentIdentitiesForPlan(plan).get("payment:0"),
        );
      } else {
        expect(prepared.paymentIdentity).toBeUndefined();
      }
    }
    expect(mockSignTransaction).toHaveBeenCalledTimes(4);
  });

  it("returns metadata matching an independently rebuilt and signed transaction", async () => {
    const plan = buildDerivedPlan();
    // Test the envelope comparison independently of when the wall-clock second changes.
    const adapter = makeAdapter(plan, { timeoutSeconds: 0 });
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });

    const mapped = await adapter.prepareRequests({
      steps: [getStep(plan, "account:bob")],
      allowPayments: false,
    });
    const request = mapped[0];
    if (request?.kind !== "createAccount") {
      throw new Error("Expected createAccount request.");
    }
    const built = await buildCreateAccountTransaction(request.request);
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [
        {
          kind: "derived",
          alias: "alice",
          rootSeed: TEST_ONLY_ROOT_SEED,
          network: "testnet",
        },
      ],
      allowPayments: false,
    });
    expect(prepared.txHash).toBe(signed.txHash);
    expect(prepared.sourceAccount).toBe(signed.sourceAccount);
    expect(prepared.transactionSequence).toBe(signed.transactionSequence);
    expect(prepared.operationTypes).toEqual([...signed.operationTypes]);
    expect(prepared.timeoutSeconds).toBe(built.timeoutSeconds);
  });

  it("keeps signed XDR private to the exact prepared object", async () => {
    const plan = buildDerivedPlan();
    const adapter = makeAdapter(plan);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(Object.keys(prepared).sort()).toEqual(
      [
        "actionKind",
        "operationTypes",
        "preparedTransactionId",
        "sourceAccount",
        "stepId",
        "timeoutSeconds",
        "transactionSequence",
        "txHash",
      ].sort(),
    );
    const copy = { ...prepared };
    expect(copy).not.toBe(prepared);
    expect(JSON.stringify(prepared)).not.toContain("transactionXdr");
    expect(JSON.stringify(prepared)).not.toContain("AAAA");
    expect(JSON.stringify(copy)).not.toContain("transactionXdr");
  });

  it("rejects deploySac without invoking its builder or signing", async () => {
    const plan = buildDerivedPlan();
    const adapter = makeAdapter(plan);
    const error = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "sac:0"), allowPayments: false }),
    );
    expect(error.code).toBe("UNSUPPORTED_OPERATION");
    expect(mockBuildDeploySac).not.toHaveBeenCalled();
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it("fails closed for external signers with the typed stellar cause", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const error = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "account:bob"), allowPayments: false }),
    );
    expect(error.code).toBe("SIGNING_FAILED");
    expect(error.causeCode).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
    expect(error.message).not.toContain(PK_A);
    expect(error.message).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
  });

  it("fails closed when signing material is missing, wrong, or secret-shaped", async () => {
    const plan = buildDerivedPlan();
    const step = getStep(plan, "account:bob");

    const withoutSeed = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: reconciledView(plan),
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: TEST_SEQUENCES,
      paymentIdentities: paymentIdentitiesForPlan(plan),
      fallbackSacSourceAlias: "alice",
    });
    const missingError = await captureAdapterError(
      withoutSeed.prepare({ step, allowPayments: false }),
    );
    expect(missingError.code).toBe("SIGNING_FAILED");
    expect(mockSignTransaction).not.toHaveBeenCalled();

    const wrongSeed = "reseed-test-only-wrong-seed-do-not-use-in-prod";
    const wrongAdapter = makeAdapter(plan, { rootSeed: wrongSeed });
    const wrongError = await captureAdapterError(
      wrongAdapter.prepare({ step, allowPayments: false }),
    );
    expect(wrongError.code).toBe("SIGNING_FAILED");
    expect(wrongError.message).not.toContain(wrongSeed);
    expect(mockSignTransaction).not.toHaveBeenCalled();

    const canaryAdapter = makeAdapter(plan, { rootSeed: TEST_ONLY_FAKE_SECRET });
    const canaryError = await captureAdapterError(
      canaryAdapter.prepare({ step, allowPayments: false }),
    );
    expect(canaryError.code).toBe("SIGNING_FAILED");
    expect(canaryError.message).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(JSON.stringify(canaryError)).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it("refuses mainnet at construction", () => {
    const plan = buildDerivedPlan();
    let caught: unknown;
    try {
      makeAdapter(plan, { network: "mainnet" as unknown as SupportedNetwork });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ExecutorTransactionAdapterError);
    if (caught instanceof ExecutorTransactionAdapterError) {
      expect(caught.code).toBe("INVALID_INPUT");
    }

    // A forged matched mainnet pair (plan network forged to mainnet too) is
    // refused at construction, not merely by the equality check.
    const forgedMainnetPlan = {
      ...plan,
      network: "mainnet",
    } as unknown as ExecutionPlan;
    let caughtMatched: unknown;
    try {
      createExecutorTransactionPortAdapter({
        network: "mainnet" as unknown as SupportedNetwork,
        plan: forgedMainnetPlan,
        reconciledSteps: reconciledView(plan),
        addresses: TEST_ADDRESSES,
        sourceAccountSequences: TEST_SEQUENCES,
        rootSeed: TEST_ONLY_ROOT_SEED,
      });
    } catch (error) {
      caughtMatched = error;
    }
    expect(caughtMatched).toBeInstanceOf(ExecutorTransactionAdapterError);
    if (caughtMatched instanceof ExecutorTransactionAdapterError) {
      expect(caughtMatched.code).toBe("INVALID_INPUT");
      expect(caughtMatched.message).not.toContain("mainnet");
    }
  });

  it("collects required signer keys from source and operation source", () => {
    expect(collectRequiredSignerPublicKeys({ sourceAccount: PK_A })).toEqual([PK_A]);
    expect(
      collectRequiredSignerPublicKeys({
        sourceAccount: PK_A,
        operationSourceAccount: PK_B,
      }),
    ).toEqual([PK_A, PK_B]);
    expect(
      collectRequiredSignerPublicKeys(
        { sourceAccount: PK_A, operationSourceAccount: PK_B },
        PK_B,
      ),
    ).toEqual([PK_A, PK_B]);
    expect(collectRequiredSignerPublicKeys({ sourceAccount: PK_A }, PK_C)).toEqual([
      PK_A,
      PK_C,
    ]);
  });

  it("builds via an RPC source fetch at prepare time without submitting", async () => {
    const plan = buildDerivedPlan();
    const getAccountSummary = vi.fn(
      (accountId: string): Promise<RpcAccountSummary | null> =>
        Promise.resolve({
          accountId,
          sequence: "10",
          balanceStroops: "1000000",
          numSubEntries: 0,
        }),
    );
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: { config: { name: "testnet" }, getAccountSummary },
    });
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    expect(prepared.transactionSequence).toBe("11");
    expect(getAccountSummary).toHaveBeenCalledTimes(1);
    expect(getAccountSummary).toHaveBeenCalledWith(PK_A);

    const submitError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(submitError.code).toBe("INVALID_INPUT");
    const observeError = await captureAdapterError(adapter.observe(prepared.txHash));
    expect(observeError.code).toBe("INVALID_INPUT");
    // Still exactly one build-time fetch; submit/observe added none.
    expect(getAccountSummary).toHaveBeenCalledTimes(1);
  });

  it("wraps builder failures with their sanitized cause code", async () => {
    const plan = buildDerivedPlan();
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: { config: { name: "testnet" }, getAccountSummary },
    });
    const error = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "account:bob"), allowPayments: false }),
    );
    expect(error.code).toBe("BUILD_FAILED");
    expect(error.causeCode).toBe("SOURCE_ACCOUNT_NOT_FOUND");
    expect(error.message).toBe("Transaction build failed.");
    expect(mockSignTransaction).not.toHaveBeenCalled();
  });

  it("submits exactly once after persisting intent, before any send", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });

    let historyAtSend: ExecutorAttemptHistory | undefined;
    fake.sendSignedTransaction.mockImplementation(
      (input: SubmitSignedTransactionInput): Promise<TransactionExecutionResult> => {
        historyAtSend = memory.getHistory();
        expect(typeof input.signedTransactionXdr).toBe("string");
        expect(input.signedTransactionXdr.length).toBeGreaterThan(0);
        expect(input.allowPayments).toBe(false);
        return Promise.resolve(sendResultFor(prepared));
      },
    );

    const outcome = await adapter.submit({ prepared, allowPayments: false });
    expect(outcome).toMatchObject({
      txHash: prepared.txHash,
      outcome: "pending",
      sendStatus: "PENDING",
      pollAttempts: 0,
    });
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
    // Intent was already durable when the send was invoked.
    expect(historyAtSend?.attempts).toHaveLength(1);
    expect(historyAtSend?.attempts[0]?.stage).toBe("intent_recorded");
    expect(historyAtSend?.attempts[0]?.txHash).toBe(prepared.txHash);

    const persisted = memory.getHistory();
    expect(persisted.attempts).toHaveLength(1);
    const attempt = persisted.attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("pending");
    expect(attempt.stepId).toBe("account:bob");
    expect(attempt.actionKind).toBe("create");
    expect(attempt.sourceAccount).toBe(PK_A);
    expect(attempt.transactionSequence).toBe("11");
    expect(attempt.resubmissionProhibited).toBe(true);
    const serialized = JSON.stringify(persisted);
    expect(serialized).not.toContain("transactionXdr");
    expect(serialized).not.toContain(TEST_ONLY_ROOT_SEED);
  });

  it("sends nothing when intent persistence fails", async () => {
    const plan = buildDerivedPlan();
    const failingStore: ExecutorEvidenceStore = {
      load: () => Promise.reject(new ExecutorEvidenceStoreError("STORE_UNREADABLE", "unreadable")),
      persist: () => Promise.reject(new ExecutorEvidenceStoreError("STORE_UNREADABLE", "unreadable")),
      withHistory: () =>
        Promise.reject(new ExecutorEvidenceStoreError("STORE_UNREADABLE", "unreadable")),
    };
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, { store: failingStore });
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    const error = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(error.code).toBe("EVIDENCE_PERSISTENCE_FAILED");
    expect(error.causeCode).toBe("STORE_UNREADABLE");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
  });

  it("rejects concurrent and repeated submissions with exactly one send", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });

    let resolveSend: ((result: TransactionExecutionResult) => void) | undefined;
    fake.sendSignedTransaction.mockImplementation(
      (): Promise<TransactionExecutionResult> =>
        new Promise<TransactionExecutionResult>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const first = adapter.submit({ prepared, allowPayments: false });
    const second = adapter.submit({ prepared, allowPayments: false });
    const secondError = await captureAdapterError(second);
    expect(secondError.code).toBe("DUPLICATE_SUBMISSION");
    await vi.waitFor(() => {
      expect(resolveSend).toBeDefined();
    });
    resolveSend?.(sendResultFor(prepared));
    const firstOutcome = await first;
    expect(firstOutcome.outcome).toBe("pending");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);

    const thirdError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(thirdError.code).toBe("DUPLICATE_SUBMISSION");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("releases the reservation after a pre-send authorization failure", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const insufficient = new Map<string, DecodedAccountEntry | null>([
      [PK_A, ledgerEntry(PK_A, { thresholds: { masterWeight: 1, low: 1, medium: 5, high: 5 } })],
    ]);
    const fake = makeFakeRpcClient(insufficient);
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });

    const blocked = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(blocked.code).toBe("SUBMISSION_BLOCKED");
    expect(blocked.authorizationReason).toBe("INSUFFICIENT_WEIGHT");
    expect(blocked.accountId).toBe(PK_A);
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
    expect(memory.getHistory().attempts).toHaveLength(0);

    // Fix the ledger state and retry the same prepared object: allowed,
    // because the send was never invoked.
    fake.getAccountEntry.mockResolvedValue(ledgerEntry(PK_A));
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    const outcome = await adapter.submit({ prepared, allowPayments: false });
    expect(outcome.outcome).toBe("pending");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("never resubmits after ambiguous transport or TRY_AGAIN_LATER outcomes", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockRejectedValue(new Error("transport boom"));
    const outcome = await adapter.submit({ prepared, allowPayments: false });
    expect(outcome.outcome).toBe("unknown");
    expect(memory.getHistory().attempts[0]?.stage).toBe("ambiguous");

    const retryError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(retryError.code).toBe("DUPLICATE_SUBMISSION");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("forces unknown on hash mismatch and TRY_AGAIN_LATER send results", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(
      sendResultFor(prepared, { txHash: "f".repeat(64), outcome: "pending", sendStatus: "PENDING" }),
    );
    const outcome = await adapter.submit({ prepared, allowPayments: false });
    expect(outcome.outcome).toBe("unknown");
    expect(memory.getHistory().attempts[0]?.stage).toBe("ambiguous");
  });

  it("submits payments only with opt-in and persists payment evidence", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "payment:0"),
      allowPayments: true,
    });

    const blocked = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(blocked.code).toBe("SUBMISSION_BLOCKED");
    expect(blocked.blockedBasis).toBe("payment_opt_in_required");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();

    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    const outcome = await adapter.submit({ prepared, allowPayments: true });
    expect(outcome.outcome).toBe("pending");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.payment).toEqual({
      fromAccount: PK_B,
      toAccount: PK_C,
      asset: { kind: "native" },
      amountStroops: "50000000",
    });
    expect(attempt.logicalIntentId).toBe(prepared.paymentIdentity?.logicalIntentId);
    expect(attempt.payloadFingerprint).toBe(prepared.paymentIdentity?.payloadFingerprint);
  });

  it("blocks a changed payload under the same logical identity", async () => {
    const originalPlan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const first = makeLifecycleAdapter(originalPlan, fake, memory);
    const firstPrepared = await first.prepare({
      step: getStep(originalPlan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(
      sendResultFor(firstPrepared, {
        outcome: "failed",
        ambiguous: false,
        sendStatus: "ERROR",
        resultCode: "txBadSeq",
      }),
    );
    const failed = await first.submit({ prepared: firstPrepared, allowPayments: false });
    expect(failed.outcome).toBe("failed");
    expect(memory.getHistory().attempts[0]?.stage).toBe("terminal_failure");

    const changedPlan = buildDerivedPlan({ startingBalance: "11" });
    const second = makeLifecycleAdapter(changedPlan, fake, memory);
    const secondPrepared = await second.prepare({
      step: getStep(changedPlan, "account:bob"),
      allowPayments: false,
    });
    const error = await captureAdapterError(
      second.submit({ prepared: secondPrepared, allowPayments: false }),
    );
    expect(error.code).toBe("SUBMISSION_BLOCKED");
    expect(error.blockedBasis).toBe("payload_fingerprint_conflict");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("rejects copied or forged prepared metadata without sending", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });

    const copyError = await captureAdapterError(
      adapter.submit({ prepared: { ...prepared }, allowPayments: false }),
    );
    expect(copyError.code).toBe("UNKNOWN_PREPARED_TRANSACTION");

    const forged = {
      ...prepared,
      txHash: "f".repeat(64),
      preparedTransactionId: prepared.preparedTransactionId,
    } as ExecutorPreparedTransaction;
    const forgedError = await captureAdapterError(
      adapter.submit({ prepared: forged, allowPayments: false }),
    );
    expect(forgedError.code).toBe("UNKNOWN_PREPARED_TRANSACTION");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
    expect(memory.getHistory().attempts).toHaveLength(0);
  });

  it("observes terminal success and never downgrades it on a stale pending result", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: prepared.txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 123,
      diagnostic: "",
    });
    const success = await adapter.observe(prepared.txHash);
    expect(success.outcome).toBe("success");
    expect(success.pollAttempts).toBe(1);
    expect(memory.getHistory().attempts[0]?.stage).toBe("success");

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "pending",
      ambiguous: true,
      network: "testnet",
      txHash: prepared.txHash,
      getStatus: "NOT_FOUND",
      diagnostic: "",
    });
    const stale = await adapter.observe(prepared.txHash);
    expect(stale.outcome).toBe("success");
    expect(stale.pollAttempts).toBe(1);
    expect(memory.getHistory().attempts[0]?.stage).toBe("success");
    // Terminal re-observation returns the durable record without an RPC call.
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);
  });

  it("keeps NOT_FOUND pending and blocking, and rejects unknown hashes without RPC", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "pending",
      ambiguous: true,
      network: "testnet",
      txHash: prepared.txHash,
      getStatus: "NOT_FOUND",
      diagnostic: "",
    });
    const pending = await adapter.observe(prepared.txHash);
    expect(pending.outcome).toBe("pending");
    expect(pending.getStatus).toBe("NOT_FOUND");
    expect(pending.pollAttempts).toBe(1);
    expect(memory.getHistory().attempts[0]?.stage).toBe("pending");

    const unknownError = await captureAdapterError(adapter.observe("e".repeat(64)));
    expect(unknownError.code).toBe("ATTEMPT_NOT_FOUND");
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);

    const retryError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(retryError.code).toBe("DUPLICATE_SUBMISSION");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("fails closed on observation hash mismatch without transitioning", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: "f".repeat(64),
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      diagnostic: "",
    });
    const error = await captureAdapterError(adapter.observe(prepared.txHash));
    expect(error.code).toBe("TRANSITION_FAILED");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("pending");
    expect(attempt.pollAttempts).toBe(0);
  });

  it("persists NOT_FOUND from intent_recorded as ambiguous and increments the poll count", async () => {
    const { adapter, memory, fake, prepared } = await prepareIntentRecordedAttempt();

    fake.getTransactionStatus.mockResolvedValueOnce(observationFor(prepared));
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("unknown");
    expect(observed.getStatus).toBe("NOT_FOUND");
    expect(observed.pollAttempts).toBe(1);
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.outcome).toBe("unknown");
    expect(attempt.getStatus).toBe("NOT_FOUND");
    expect(attempt.sendStatus).toBeUndefined();
    expect(attempt.pollAttempts).toBe(1);
    // Still blocking: the same prepared transaction can never be resubmitted.
    const retryError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(retryError.code).toBe("DUPLICATE_SUBMISSION");
  });

  it("keeps NOT_FOUND from an ambiguous attempt ambiguous and increments the poll count", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockRejectedValue(new Error("transport boom"));
    const sent = await adapter.submit({ prepared, allowPayments: false });
    expect(sent.outcome).toBe("unknown");
    expect(memory.getHistory().attempts[0]?.stage).toBe("ambiguous");

    fake.getTransactionStatus.mockResolvedValueOnce(observationFor(prepared));
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("unknown");
    expect(observed.getStatus).toBe("NOT_FOUND");
    expect(observed.pollAttempts).toBe(1);
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.pollAttempts).toBe(1);
  });

  it("preserves valid pending semantics for NOT_FOUND from a pending attempt", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce(observationFor(prepared, { latestLedger: 42 }));
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("pending");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("pending");
    expect(attempt.sendStatus).toBe("PENDING");
    expect(attempt.pollAttempts).toBe(1);
  });

  it("resolves intent_recorded and ambiguous attempts on valid SUCCESS and FAILED evidence", async () => {
    // intent_recorded -> terminal_failure on valid FAILED evidence.
    const failedSetup = await prepareIntentRecordedAttempt();
    failedSetup.fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(failedSetup.prepared, {
        outcome: "failed",
        ambiguous: false,
        getStatus: "FAILED",
        resultCode: "txBadSeq",
        ledger: 77,
      }),
    );
    const failed = await failedSetup.adapter.observe(failedSetup.prepared.txHash);
    expect(failed.outcome).toBe("failed");
    expect(failedSetup.memory.getHistory().attempts[0]?.stage).toBe("terminal_failure");

    // intent_recorded -> success on valid SUCCESS evidence.
    const successSetup = await prepareIntentRecordedAttempt();
    successSetup.fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(successSetup.prepared, {
        outcome: "success",
        ambiguous: false,
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        ledger: 78,
      }),
    );
    const succeeded = await successSetup.adapter.observe(successSetup.prepared.txHash);
    expect(succeeded.outcome).toBe("success");
    expect(successSetup.memory.getHistory().attempts[0]?.stage).toBe("success");

    // ambiguous -> success / terminal_failure.
    for (const terminal of [
      { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", stage: "success" },
      { outcome: "failed", getStatus: "FAILED", resultCode: "txFailed", stage: "terminal_failure" },
    ] as const) {
      const plan = buildDerivedPlan();
      const memory = makeMemoryEvidenceStore();
      const fake = makeFakeRpcClient();
      const adapter = makeLifecycleAdapter(plan, fake, memory);
      const prepared = await adapter.prepare({
        step: getStep(plan, "account:bob"),
        allowPayments: false,
      });
      fake.sendSignedTransaction.mockRejectedValue(new Error("transport boom"));
      await adapter.submit({ prepared, allowPayments: false });
      expect(memory.getHistory().attempts[0]?.stage).toBe("ambiguous");

      fake.getTransactionStatus.mockResolvedValueOnce(
        observationFor(prepared, {
          outcome: terminal.outcome,
          ambiguous: false,
          getStatus: terminal.getStatus,
          resultCode: terminal.resultCode,
          ledger: 79,
        }),
      );
      const observed = await adapter.observe(prepared.txHash);
      expect(observed.outcome).toBe(terminal.outcome);
      expect(memory.getHistory().attempts[0]?.stage).toBe(terminal.stage);
    }
  });

  it("persists terminal_failure on FAILED observation and refreshes the source sequence", async () => {
    const plan = buildDerivedPlan();
    const refreshedEntry = ledgerEntry(PK_A, { sequence: "12" });
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient(new Map([[PK_A, refreshedEntry]]));
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(prepared, {
        outcome: "failed",
        ambiguous: false,
        getStatus: "FAILED",
        resultCode: "txBadSeq",
        ledger: 88,
      }),
    );
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("failed");
    expect(observed.resultCode).toBe("txBadSeq");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("terminal_failure");
    expect(attempt.resultCode).toBe("txBadSeq");

    // Refresh released the source reservation with the live sequence.
    const next = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    expect(next.transactionSequence).toBe("13");
  });

  it("persists transport failure as ambiguous and remains blocking", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockRejectedValueOnce(new Error("rpc unreachable"));
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("unknown");
    expect(observed.pollAttempts).toBe(1);
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.outcome).toBe("unknown");
    expect(attempt.getStatus).toBeUndefined();

    const retryError = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(retryError.code).toBe("DUPLICATE_SUBMISSION");
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });

  it("never inherits observation fields across snapshots (C2)", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    // Contradictory FAILED + txSuccess evidence: ambiguous, both fields kept.
    fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(prepared, {
        outcome: "unknown",
        getStatus: "FAILED",
        resultCode: "txSuccess",
        latestLedger: 90,
      }),
    );
    await adapter.observe(prepared.txHash);
    let attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.getStatus).toBe("FAILED");
    expect(attempt.resultCode).toBe("txSuccess");

    // SUCCESS-claiming observation without reliable result evidence omits
    // resultCode: the stale txSuccess must not be inherited into the pair.
    fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(prepared, { outcome: "unknown", getStatus: "SUCCESS", latestLedger: 91 }),
    );
    await adapter.observe(prepared.txHash);
    attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.getStatus).toBe("SUCCESS");
    expect(attempt.resultCode).toBeUndefined();
    expect(attempt.latestLedger).toBe(91);
    expect(validateAttemptHistory(memory.getHistory(), "testnet").ok).toBe(true);

    // A transport observation omits every observation field: all cleared.
    fake.getTransactionStatus.mockRejectedValueOnce(new Error("rpc unreachable"));
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("unknown");
    attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("ambiguous");
    expect(attempt.getStatus).toBeUndefined();
    expect(attempt.resultCode).toBeUndefined();
    expect(attempt.latestLedger).toBeUndefined();
    expect(attempt.ledger).toBeUndefined();
    expect(attempt.pollAttempts).toBe(3);
    expect(validateAttemptHistory(memory.getHistory(), "testnet").ok).toBe(true);
    // sendStatus is submit-path evidence and survives observation snapshots.
    expect(attempt.sendStatus).toBe("PENDING");
  });

  it("leaves prior evidence unchanged when observation persistence fails", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    // Fail only the transition write (observe's second withHistory call).
    let withHistoryCalls = 0;
    const failingStore: ExecutorEvidenceStore = {
      load: () => memory.store.load(),
      persist: (attempt) => memory.store.persist(attempt),
      withHistory: (fn) => {
        withHistoryCalls += 1;
        if (withHistoryCalls === 2) {
          return Promise.reject(
            new ExecutorEvidenceStoreError("STORE_UNREADABLE", "transition write failed"),
          );
        }
        return memory.store.withHistory(fn);
      },
    };
    const failingAdapter = makeLifecycleAdapter(plan, fake, { store: failingStore });
    fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(prepared, {
        outcome: "success",
        ambiguous: false,
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        ledger: 99,
      }),
    );
    const error = await captureAdapterError(failingAdapter.observe(prepared.txHash));
    expect(error.code).toBe("TRANSITION_FAILED");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("pending");
    expect(attempt.pollAttempts).toBe(0);
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);
  });

  it("retries sequence refresh on re-observation without another transaction-status call", async () => {
    for (const terminal of [
      {
        outcome: "success",
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        stage: "success",
      },
      {
        outcome: "failed",
        getStatus: "FAILED",
        resultCode: "txBadSeq",
        stage: "terminal_failure",
      },
    ] as const) {
      const plan = buildDerivedPlan();
      const memory = makeMemoryEvidenceStore();
      const fake = makeFakeRpcClient();
      const adapter = makeLifecycleAdapter(plan, fake, memory);
      const prepared = await adapter.prepare({
        step: getStep(plan, "account:bob"),
        allowPayments: false,
      });
      fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
      await adapter.submit({ prepared, allowPayments: false });

      fake.getTransactionStatus.mockResolvedValueOnce(
        observationFor(prepared, {
          outcome: terminal.outcome,
          ambiguous: false,
          getStatus: terminal.getStatus,
          resultCode: terminal.resultCode,
          ledger: 100,
        }),
      );
      fake.getAccountEntry.mockRejectedValueOnce(new Error("account entry unavailable"));
      const refreshError = await captureAdapterError(adapter.observe(prepared.txHash));
      expect(refreshError.code).toBe("SEQUENCE_CONFLICT");
      // Terminal evidence was persisted before the failed refresh.
      expect(memory.getHistory().attempts[0]?.stage).toBe(terminal.stage);
      expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);

      // Reservation retained: preparation stays blocked fail-closed.
      const blocked = await captureAdapterError(
        adapter.prepare({ step: getStep(plan, "account:bob"), allowPayments: false }),
      );
      expect(blocked.code).toBe("SEQUENCE_CONFLICT");

      // Retry: refresh succeeds from the durable terminal record without
      // another getTransactionStatus call (it would now reject unconfigured).
      fake.getAccountEntry.mockResolvedValue(ledgerEntry(PK_A, { sequence: "12" }));
      const observed = await adapter.observe(prepared.txHash);
      expect(observed.outcome).toBe(terminal.outcome);
      expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);
      const next = await adapter.prepare({
        step: getStep(plan, "account:bob"),
        allowPayments: false,
      });
      expect(next.transactionSequence).toBe("13");
    }
  });

  it("does not query transaction status when re-observing a terminal attempt", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    fake.getTransactionStatus.mockResolvedValueOnce(
      observationFor(prepared, {
        outcome: "failed",
        ambiguous: false,
        getStatus: "FAILED",
        resultCode: "txBadSeq",
        ledger: 101,
      }),
    );
    const first = await adapter.observe(prepared.txHash);
    expect(first.outcome).toBe("failed");
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);

    // Transaction-status RPC (and network verification) now unavailable:
    // the durable terminal outcome is still returned, with no status call,
    // and a stale SUCCESS claim cannot upgrade terminal_failure.
    fake.getTransactionStatus.mockRejectedValue(new Error("status rpc unavailable"));
    fake.getNetwork.mockRejectedValue(new Error("network rpc unavailable"));
    const again = await adapter.observe(prepared.txHash);
    expect(again.outcome).toBe("failed");
    expect(again.resultCode).toBe("txBadSeq");
    expect(fake.getTransactionStatus).toHaveBeenCalledTimes(1);
    expect(memory.getHistory().attempts[0]?.stage).toBe("terminal_failure");
  });

  it("makes zero RPC calls for invalid or unknown hashes", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);

    const invalid = await captureAdapterError(adapter.observe("not-a-hash"));
    expect(invalid.code).toBe("INVALID_INPUT");
    const unknown = await captureAdapterError(adapter.observe("e".repeat(64)));
    expect(unknown.code).toBe("ATTEMPT_NOT_FOUND");
    expect(fake.getNetwork).not.toHaveBeenCalled();
    expect(fake.getTransactionStatus).not.toHaveBeenCalled();
  });

  it("verifies the network before transaction-status lookup for known attempts", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });
    fake.getNetwork.mockClear();
    fake.getNetwork.mockResolvedValue({
      network: "futurenet",
      passphrase: getExpectedPassphrase("futurenet"),
      protocolVersion: "20",
    });

    const error = await captureAdapterError(adapter.observe(prepared.txHash));
    expect(error.code).toBe("INVALID_INPUT");
    expect(fake.getTransactionStatus).not.toHaveBeenCalled();
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("pending");
    expect(attempt.pollAttempts).toBe(0);
  });

  it("preserves terminal state for concurrent terminal-first and stale pending observations", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    let resolveStale: ((result: TransactionObservationResult) => void) | undefined;
    fake.getTransactionStatus
      .mockResolvedValueOnce(
        observationFor(prepared, {
          outcome: "failed",
          ambiguous: false,
          getStatus: "FAILED",
          resultCode: "txBadSeq",
          ledger: 110,
        }),
      )
      .mockImplementationOnce(
        (): Promise<TransactionObservationResult> =>
          new Promise<TransactionObservationResult>((resolve) => {
            resolveStale = resolve;
          }),
      );

    const terminalFirst = adapter.observe(prepared.txHash);
    const staleSecond = adapter.observe(prepared.txHash);
    const terminalOutcome = await terminalFirst;
    expect(terminalOutcome.outcome).toBe("failed");
    expect(memory.getHistory().attempts[0]?.stage).toBe("terminal_failure");

    // A stale SUCCESS claim resolving afterwards must not upgrade the
    // terminal failure or mutate the stored record.
    resolveStale?.(
      observationFor(prepared, {
        outcome: "success",
        ambiguous: false,
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        ledger: 111,
      }),
    );
    const staleOutcome = await staleSecond;
    expect(staleOutcome.outcome).toBe("failed");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("terminal_failure");
    expect(attempt.resultCode).toBe("txBadSeq");
    expect(attempt.pollAttempts).toBe(1);
  });

  it("blocks preparation while a same-source transaction is non-terminal, then refreshes sequence", async () => {
    const plan = buildDerivedPlan();
    const refreshedEntry = ledgerEntry(PK_A, { sequence: "12" });
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient(new Map([[PK_A, refreshedEntry]]));
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const step = getStep(plan, "account:bob");

    const first = await adapter.prepare({ step, allowPayments: false });
    expect(first.transactionSequence).toBe("11");
    const conflict = await captureAdapterError(adapter.prepare({ step, allowPayments: false }));
    expect(conflict.code).toBe("SEQUENCE_CONFLICT");

    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(first));
    await adapter.submit({ prepared: first, allowPayments: false });
    const stillBlocked = await captureAdapterError(adapter.prepare({ step, allowPayments: false }));
    expect(stillBlocked.code).toBe("SEQUENCE_CONFLICT");

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: first.txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      diagnostic: "",
    });
    const observed = await adapter.observe(first.txHash);
    expect(observed.outcome).toBe("success");

    const second = await adapter.prepare({ step, allowPayments: false });
    expect(second.transactionSequence).toBe("13");
  });

  it("derives stable non-payment identity independent of sequence, fee, and timeout", async () => {
    const plan = buildDerivedPlan();
    const step = getStep(plan, "account:bob");
    const adapterA = makeAdapter(plan, { feeStroops: "100", timeoutSeconds: 300 });
    const adapterB = makeAdapter(plan, { feeStroops: "999", timeoutSeconds: 600 });
    const [requestA] = await adapterA.prepareRequests({ steps: [step], allowPayments: false });
    const [requestB] = await adapterB.prepareRequests({ steps: [step], allowPayments: false });
    if (requestA === undefined || requestB === undefined) {
      throw new Error("Expected mapped requests.");
    }
    const identityA = deriveNonPaymentAttemptIdentity({
      network: "testnet",
      step,
      request: requestA,
      built: { sourceAccount: PK_A },
    });
    const identityB = deriveNonPaymentAttemptIdentity({
      network: "testnet",
      step,
      request: requestB,
      built: { sourceAccount: PK_A },
    });
    expect(identityB).toEqual(identityA);

    const changedPlan = buildDerivedPlan({ startingBalance: "11" });
    const changedAdapter = makeAdapter(changedPlan);
    const [changedRequest] = await changedAdapter.prepareRequests({
      steps: [getStep(changedPlan, "account:bob")],
      allowPayments: false,
    });
    if (changedRequest === undefined) {
      throw new Error("Expected mapped request.");
    }
    const changedIdentity = deriveNonPaymentAttemptIdentity({
      network: "testnet",
      step: getStep(changedPlan, "account:bob"),
      request: changedRequest,
      built: { sourceAccount: PK_A },
    });
    expect(changedIdentity.logicalIntentId).toBe(identityA.logicalIntentId);
    expect(changedIdentity.occurrenceId).toBe(identityA.occurrenceId);
    expect(changedIdentity.payloadFingerprint).not.toBe(identityA.payloadFingerprint);
  });

  it("applies concurrent observations monotonically without downgrading terminal success", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(prepared));
    await adapter.submit({ prepared, allowPayments: false });

    let resolveSuccess: ((result: TransactionObservationResult) => void) | undefined;
    fake.getTransactionStatus
      .mockImplementationOnce(
        (): Promise<TransactionObservationResult> =>
          new Promise<TransactionObservationResult>((resolve) => {
            resolveSuccess = resolve;
          }),
      )
      .mockResolvedValueOnce({
        outcome: "pending",
        ambiguous: true,
        network: "testnet",
        txHash: prepared.txHash,
        getStatus: "NOT_FOUND",
        diagnostic: "",
      });

    const slowSuccess = adapter.observe(prepared.txHash);
    const fastPending = adapter.observe(prepared.txHash);
    const pendingOutcome = await fastPending;
    expect(pendingOutcome.outcome).toBe("pending");
    expect(memory.getHistory().attempts[0]?.stage).toBe("pending");

    resolveSuccess?.({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: prepared.txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 456,
      diagnostic: "",
    });
    const successOutcome = await slowSuccess;
    expect(successOutcome.outcome).toBe("success");
    const attempt = memory.getHistory().attempts[0] as TransactionAttemptEvidence;
    expect(attempt.stage).toBe("success");
    expect(attempt.pollAttempts).toBe(2);
  });

  it("refuses submission when the live RPC network does not match", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    fake.getNetwork.mockResolvedValue({
      network: "futurenet",
      passphrase: getExpectedPassphrase("futurenet"),
      protocolVersion: "20",
    });
    const adapter = makeLifecycleAdapter(plan, fake, memory);
    const prepared = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    const error = await captureAdapterError(
      adapter.submit({ prepared, allowPayments: false }),
    );
    expect(error.code).toBe("INVALID_INPUT");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
    expect(memory.getHistory().attempts).toHaveLength(0);
  });

  it("reserves the source synchronously so concurrent preparations cannot both build", async () => {
    const plan = buildDerivedPlan();
    let resolveSummary: ((summary: RpcAccountSummary | null) => void) | undefined;
    const getAccountSummary = vi.fn(
      (): Promise<RpcAccountSummary | null> =>
        new Promise<RpcAccountSummary | null>((resolve) => {
          resolveSummary = resolve;
        }),
    );
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: { config: { name: "testnet" }, getAccountSummary },
    });
    const step = getStep(plan, "account:bob");

    const first = adapter.prepare({ step, allowPayments: false });
    const secondError = await captureAdapterError(
      adapter.prepare({ step, allowPayments: false }),
    );
    expect(secondError.code).toBe("SEQUENCE_CONFLICT");
    // The rejected preparation never built or signed.
    expect(mockSignTransaction).not.toHaveBeenCalled();
    expect(getAccountSummary).toHaveBeenCalledTimes(1);

    resolveSummary?.({
      accountId: PK_A,
      sequence: "10",
      balanceStroops: "1000000",
      numSubEntries: 0,
    });
    const prepared = await first;
    expect(prepared.transactionSequence).toBe("11");
    expect(mockSignTransaction).toHaveBeenCalledTimes(1);
  });

  it("releases the reservation on build failure so a retry can succeed and then blocks others", async () => {
    const plan = buildDerivedPlan();
    const getAccountSummary = vi.fn(
      (accountId: string): Promise<RpcAccountSummary | null> =>
        Promise.resolve({
          accountId,
          sequence: "10",
          balanceStroops: "1000000",
          numSubEntries: 0,
        }),
    );
    getAccountSummary.mockResolvedValueOnce(null);
    const adapter = makeAdapter(plan, {
      sourceAccountSequences: new Map(),
      rpcSourceAccountProvider: { config: { name: "testnet" }, getAccountSummary },
    });
    const step = getStep(plan, "account:bob");

    const buildError = await captureAdapterError(
      adapter.prepare({ step, allowPayments: false }),
    );
    expect(buildError.code).toBe("BUILD_FAILED");

    const prepared = await adapter.prepare({ step, allowPayments: false });
    expect(prepared.transactionSequence).toBe("11");

    // The successful retry now owns the source reservation.
    const conflict = await captureAdapterError(adapter.prepare({ step, allowPayments: false }));
    expect(conflict.code).toBe("SEQUENCE_CONFLICT");
  });

  it("releases the reservation on signing failure", async () => {
    const plan = buildPlan();
    const adapter = makeAdapter(plan);
    const step = getStep(plan, "account:bob");
    const first = await captureAdapterError(adapter.prepare({ step, allowPayments: false }));
    expect(first.code).toBe("SIGNING_FAILED");
    expect(first.causeCode).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
    // Reservation released: the retry reaches signing again (not a conflict).
    const second = await captureAdapterError(adapter.prepare({ step, allowPayments: false }));
    expect(second.code).toBe("SIGNING_FAILED");
    expect(second.causeCode).toBe("EXTERNAL_SIGNER_UNSUPPORTED");
  });

  it("prepares different sources concurrently without conflicts", async () => {
    const plan = buildDerivedPlan();
    const adapter = makeAdapter(plan);
    const [created, payment] = await Promise.all([
      adapter.prepare({ step: getStep(plan, "account:bob"), allowPayments: false }),
      adapter.prepare({ step: getStep(plan, "payment:0"), allowPayments: true }),
    ]);
    expect(created.sourceAccount).toBe(PK_A);
    expect(payment.sourceAccount).toBe(PK_B);
    expect(mockSignTransaction).toHaveBeenCalledTimes(2);
  });

  it("blocks a second adapter instance from submitting for a source with a non-terminal attempt", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fakeA = makeFakeRpcClient();
    const adapterA = makeLifecycleAdapter(plan, fakeA, memory);
    const paymentPrepared = await adapterA.prepare({
      step: getStep(plan, "payment:0"),
      allowPayments: true,
    });
    fakeA.sendSignedTransaction.mockResolvedValue(sendResultFor(paymentPrepared));
    await adapterA.submit({ prepared: paymentPrepared, allowPayments: true });
    expect(memory.getHistory().attempts).toHaveLength(1);

    const fakeB = makeFakeRpcClient();
    const adapterB = makeLifecycleAdapter(plan, fakeB, memory);
    const trustlinePrepared = await adapterB.prepare({
      step: getStep(plan, "trustline:0"),
      allowPayments: false,
    });
    const blocked = await captureAdapterError(
      adapterB.submit({ prepared: trustlinePrepared, allowPayments: false }),
    );
    expect(blocked.code).toBe("SUBMISSION_BLOCKED");
    expect(blocked.blockedBasis).toBe("source_attempt_blocking");
    expect(fakeB.sendSignedTransaction).not.toHaveBeenCalled();
    const history = memory.getHistory();
    expect(history.attempts).toHaveLength(1);
    expect(history.attempts[0]?.txHash).toBe(paymentPrepared.txHash);
    expect(history.attempts[0]?.stage).toBe("pending");
  });

  it("does not block a different source account across adapter instances", async () => {
    const plan = buildDerivedPlan();
    const memory = makeMemoryEvidenceStore();
    const fakeA = makeFakeRpcClient();
    const adapterA = makeLifecycleAdapter(plan, fakeA, memory);
    const paymentPrepared = await adapterA.prepare({
      step: getStep(plan, "payment:0"),
      allowPayments: true,
    });
    fakeA.sendSignedTransaction.mockResolvedValue(sendResultFor(paymentPrepared));
    await adapterA.submit({ prepared: paymentPrepared, allowPayments: true });

    const fakeB = makeFakeRpcClient();
    const adapterB = makeLifecycleAdapter(plan, fakeB, memory);
    const createPrepared = await adapterB.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    fakeB.sendSignedTransaction.mockResolvedValue(sendResultFor(createPrepared));
    const outcome = await adapterB.submit({ prepared: createPrepared, allowPayments: false });
    expect(outcome.outcome).toBe("pending");
    expect(fakeB.sendSignedTransaction).toHaveBeenCalledTimes(1);
    expect(memory.getHistory().attempts).toHaveLength(2);
  });

  it("does not block a new same-source transaction after terminal observation and refresh", async () => {
    const plan = buildDerivedPlan();
    const refreshedBob = ledgerEntry(PK_B, { sequence: "21" });
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient(new Map([[PK_B, refreshedBob]]));
    const adapter = makeLifecycleAdapter(plan, fake, memory);

    const paymentPrepared = await adapter.prepare({
      step: getStep(plan, "payment:0"),
      allowPayments: true,
    });
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(paymentPrepared));
    await adapter.submit({ prepared: paymentPrepared, allowPayments: true });

    fake.getTransactionStatus.mockResolvedValueOnce({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: paymentPrepared.txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      diagnostic: "",
    });
    const observed = await adapter.observe(paymentPrepared.txHash);
    expect(observed.outcome).toBe("success");

    const trustlinePrepared = await adapter.prepare({
      step: getStep(plan, "trustline:0"),
      allowPayments: false,
    });
    expect(trustlinePrepared.transactionSequence).toBe("22");
    fake.sendSignedTransaction.mockResolvedValue(sendResultFor(trustlinePrepared));
    const second = await adapter.submit({ prepared: trustlinePrepared, allowPayments: false });
    expect(second.outcome).toBe("pending");
    expect(memory.getHistory().attempts).toHaveLength(2);
  });

  it("leaves no reservation behind after mapping, deploySac, or multi-request failures", async () => {
    const plan = buildDerivedPlan();
    const adapter = makeAdapter(plan);

    // Mapping failure (payment opt-in) happens before any reservation.
    const optInError = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "payment:0"), allowPayments: false }),
    );
    expect(optInError.code).toBe("MAPPING_FAILED");
    const payment = await adapter.prepare({
      step: getStep(plan, "payment:0"),
      allowPayments: true,
    });
    expect(payment.txHash).toMatch(/^[0-9a-f]{64}$/);

    // deploySac rejection (also pre-reservation) does not leak alice's source.
    const sacError = await captureAdapterError(
      adapter.prepare({ step: getStep(plan, "sac:0"), allowPayments: false }),
    );
    expect(sacError.code).toBe("UNSUPPORTED_OPERATION");
    const created = await adapter.prepare({
      step: getStep(plan, "account:bob"),
      allowPayments: false,
    });
    expect(created.sourceAccount).toBe(PK_A);

    // Convergence prepare rejection leaves the same source (carol) usable.
    const multiPlan = buildDerivedPlan({
      options: {
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
        ],
      },
      trustlines: [{ account: "carol", asset: "usdc" }],
    });
    const multiAdapter = makeAdapter(multiPlan);
    const multiError = await captureAdapterError(
      multiAdapter.prepare({ step: getStep(multiPlan, "account-options:carol"), allowPayments: false }),
    );
    expect(multiError.code).toBe("BUILD_FAILED");
    const trustline = await multiAdapter.prepare({
      step: getStep(multiPlan, "trustline:0"),
      allowPayments: false,
    });
    expect(trustline.sourceAccount).toBe(PK_C);
  });
});
