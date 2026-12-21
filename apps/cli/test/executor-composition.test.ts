import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deriveAttemptId,
  scheduleExecutionWaves,
  validateAttemptHistory,
  validateAndBuildExecutionPlan,
  type ExecutionPlan,
  type ExecutorAttemptHistory,
  type ExecutorSchedulingPolicy,
  type ManifestPayment,
  type PaymentIdentity,
  type PaymentPlanStep,
  type ReconciledPlanStep,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import {
  deriveAccountPublicKey,
  getExpectedPassphrase,
  type DecodedAccountEntry,
  type RpcAccountSummary,
  type StellarRpcClient,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  createExecutorComposition,
  evaluatePaymentDischarge,
  ExecutorCompositionError,
  type ExecutorComposition,
} from "../src/executor-composition.js";
import {
  createExecutorTransactionPortAdapter,
  ExecutorTransactionAdapterError,
} from "../src/executor-transaction-adapter.js";
import { derivePaymentIdentitiesByStepId, ExecutionRequestMappingError } from "../src/execution-requests.js";
import {
  createFilesystemExecutorEvidenceStore,
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-composition-seed-do-not-use-in-prod";

const PK_A = deriveAccountPublicKey({ rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet", alias: "alice" }).publicKey;
const PK_B = deriveAccountPublicKey({ rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet", alias: "bob" }).publicKey;
const PK_C = deriveAccountPublicKey({ rootSeed: TEST_ONLY_ROOT_SEED, network: "testnet", alias: "carol" }).publicKey;

const TEST_ADDRESSES: ReadonlyMap<string, string> = new Map([
  ["alice", PK_A],
  ["bob", PK_B],
  ["carol", PK_C],
]);

const INITIAL_SEQUENCES: ReadonlyMap<string, string> = new Map([
  [PK_A, "10"],
  [PK_B, "20"],
  [PK_C, "30"],
]);
// Ledger sequences observed by getAccountEntry after each source's tx lands.
const LEDGER_SEQUENCES: ReadonlyMap<string, string> = new Map([
  [PK_A, "11"],
  [PK_B, "21"],
  [PK_C, "31"],
]);

const ALLOW_POLICY: ExecutorSchedulingPolicy = {
  allowPayments: true,
  deliberatePaymentReauthorization: false,
  authorizedUnmatchedPaymentHistories: [],
};
const NO_PAYMENT_POLICY: ExecutorSchedulingPolicy = {
  allowPayments: false,
  deliberatePaymentReauthorization: false,
  authorizedUnmatchedPaymentHistories: [],
};

interface PlanOverrides {
  readonly payments?: readonly ManifestPayment[];
  readonly options?: {
    readonly signers?: readonly { readonly type: string; readonly alias?: string; readonly publicKey?: string; readonly weight: number }[];
  };
  readonly withSac?: boolean;
}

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
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
      },
      {
        alias: "carol",
        source: "derived",
        options: (overrides.options ?? { homeDomain: "reseed.local" }) as never,
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: [{ account: "bob", asset: "usdc", limit: "1000" }],
    sacs: overrides.withSac === false ? [] : [{ asset: "native", source: "alice" }],
    payments: overrides.payments ?? [{ from: "bob", to: "carol", asset: "native", amount: "5" }],
  });
}

function reconciledStep(
  step: ExecutionPlan["steps"][number],
  status: ReconciledPlanStep["status"],
  actionKind: ReconciledPlanStep["action"]["kind"],
): ReconciledPlanStep {
  return {
    step,
    status,
    action: { kind: actionKind, stepId: step.id, stepKind: step.kind, path: step.path, description: "test" },
    reasons: [],
  };
}

/** Smoke view: SAC already present so the adapter's unsupported deploySac is not scheduled. */
function reconciledView(plan: ExecutionPlan): readonly ReconciledPlanStep[] {
  return plan.steps.map((step) => {
    switch (step.kind) {
      case "account":
        return step.id === "account:bob"
          ? reconciledStep(step, "missing", "create")
          : reconciledStep(step, "present", "none");
      case "accountOptions":
        return reconciledStep(step, "drifted", "update");
      case "asset":
        return reconciledStep(step, "present", "none");
      case "trustline":
        return reconciledStep(step, "missing", "establishTrustline");
      case "sac":
        return reconciledStep(step, "present", "none");
      case "payment":
        return reconciledStep(step, "unknown", "none");
      case "dataEntry":
        return reconciledStep(step, "present", "none");
      case "claimableBalance":
      case "claimableClaim":
      case "bumpSequence":
      case "trustlineFlags":
      case "sponsorshipRevocation":
      case "poolShareTrustline":
      case "poolOperation":
      case "clawback":
        return reconciledStep(step, "unknown", "none");
      case "offer":
      case "pathPayment":
        return reconciledStep(step, "unknown", "none");
    }
  });
}

function allPresentView(plan: ExecutionPlan): readonly ReconciledPlanStep[] {
  return plan.steps.map((step) =>
    step.kind === "payment"
      ? reconciledStep(step, "unknown", "none")
      : reconciledStep(step, "present", "none"),
  );
}

function ledgerEntry(accountId: string, sequence: string): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "1000000",
    sequence,
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 1, medium: 1, high: 1 },
    signers: [],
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
    withHistory: (fn) => {
      try {
        const frozen: ExecutorAttemptHistory = structuredClone(history);
        freezeDeep(frozen);
        const outcome = fn(frozen);
        if ("history" in outcome) {
          const validated = validateAttemptHistory(outcome.history, "testnet");
          if (!validated.ok) {
            return Promise.reject(new ExecutorEvidenceStoreError("STORE_INVALID", "invalid history returned"));
          }
          history = validated.history;
        }
        return Promise.resolve(outcome.result);
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error("store failure"));
      }
    },
  };
  return { store, getHistory: () => structuredClone(history) };
}

interface FakeStellarRpc {
  readonly client: StellarRpcClient;
  readonly getNetwork: Mock<() => Promise<{ network: SupportedNetwork; passphrase: string; protocolVersion: string }>>;
  readonly getAccountEntry: Mock<(accountId: string) => Promise<DecodedAccountEntry | null>>;
  readonly getAccountSummary: Mock<(accountId: string) => Promise<RpcAccountSummary | null>>;
  readonly sendSignedTransaction: Mock<(input: { signedTransactionXdr: string; allowPayments?: boolean }) => Promise<TransactionExecutionResult>>;
  readonly getTransactionStatus: Mock<(txHash: string) => Promise<TransactionObservationResult>>;
}

function sendResultFor(txHash: string, overrides: Partial<TransactionExecutionResult> = {}): TransactionExecutionResult {
  return {
    outcome: "pending",
    ambiguous: true,
    resubmissionProhibited: true,
    network: "testnet",
    txHash,
    sourceAccount: PK_A,
    transactionSequence: "11",
    operationCount: 1,
    sendAttempts: 1,
    pollAttempts: 0,
    sendStatus: "PENDING",
    diagnostic: "",
    ...overrides,
  };
}

function makeFakeStellarRpc(): FakeStellarRpc {
  const getNetwork = vi.fn<() => Promise<{ network: SupportedNetwork; passphrase: string; protocolVersion: string }>>(() =>
    Promise.resolve({ network: "testnet", passphrase: getExpectedPassphrase("testnet"), protocolVersion: "20" }),
  );
  const getAccountEntry = vi.fn<(accountId: string) => Promise<DecodedAccountEntry | null>>((accountId) =>
    Promise.resolve(ledgerEntry(accountId, LEDGER_SEQUENCES.get(accountId) ?? "10")),
  );
  const getAccountSummary = vi.fn<(accountId: string) => Promise<RpcAccountSummary | null>>((accountId) =>
    Promise.resolve({
      accountId,
      sequence: INITIAL_SEQUENCES.get(accountId) ?? "10",
      balanceStroops: "1000000",
      numSubEntries: 0,
    }),
  );
  const sendSignedTransaction = vi.fn<
    (input: { signedTransactionXdr: string; allowPayments?: boolean }) => Promise<TransactionExecutionResult>
  >(() => Promise.reject(new Error("send mock not configured")));
  const getTransactionStatus = vi.fn<(txHash: string) => Promise<TransactionObservationResult>>((txHash) =>
    Promise.resolve({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 42,
      diagnostic: "",
    }),
  );
  const client = {
    config: { name: "testnet", passphrase: getExpectedPassphrase("testnet") },
    getNetwork,
    getAccountEntry,
    getAccountSummary,
    sendSignedTransaction,
    getTransactionStatus,
  } as unknown as StellarRpcClient;
  return { client, getNetwork, getAccountEntry, getAccountSummary, sendSignedTransaction, getTransactionStatus };
}

function pendingAttempt(overrides: Partial<TransactionAttemptEvidence> = {}): TransactionAttemptEvidence {
  const logicalIntentId = "a".repeat(64);
  const occurrenceId = "b".repeat(64);
  return {
    version: 1,
    attemptId: deriveAttemptId(logicalIntentId, occurrenceId, 1),
    logicalIntentId,
    occurrenceId,
    payloadFingerprint: "c".repeat(64),
    stepId: "account:bob",
    stepKind: "account",
    actionKind: "create",
    attemptNumber: 1,
    stage: "pending",
    txHash: "e".repeat(64),
    sourceAccount: PK_A,
    transactionSequence: "11",
    operationTypes: ["createAccount"],
    outcome: "pending",
    sendStatus: "PENDING",
    pollAttempts: 0,
    resubmissionProhibited: true,
    recordedAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    ...overrides,
  };
}

// Test-only. Both sides of the mock hash queue must build the same envelope
// even when the polling delay moves the wall clock into the next second.
const MOCK_TIMEOUT_SECONDS = 0;

/**
 * Deterministic probe preparation: a throwaway adapter with snapshot
 * sequences prepares each scheduled step so the fake send mock can return
 * the exact txHash the composition adapter will produce (building/signing
 * is deterministic; signatures do not affect the tx hash). Steps whose
 * probe preparation fails (deploySac, multi-request) are skipped — the
 * composition run must halt at those steps before any send.
 */
async function probeTxHashQueue(
  plan: ExecutionPlan,
  reconciledSteps: readonly ReconciledPlanStep[],
  policy: ExecutorSchedulingPolicy,
): Promise<{ readonly order: readonly string[]; readonly hashes: readonly string[] }> {
  const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
  const schedule = scheduleExecutionWaves({
    plan,
    reconciliation: { network: plan.network, steps: reconciledSteps },
    paymentIdentities: identities,
    attempts: [],
    policy,
  });
  const order = schedule.waves.flatMap((wave) => wave.stepIds);
  const hashes: string[] = [];
  for (const stepId of order) {
    const step = plan.stepById[stepId] as ExecutionPlan["steps"][number];
    const sequences = new Map(INITIAL_SEQUENCES);
    if (step.kind === "payment") {
      // Composition adapter will have refreshed bob to ledger seq 21 by
      // the time the payment is prepared (trustline landed first).
      sequences.set(PK_B, "21");
    }
    const probe = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps,
      addresses: TEST_ADDRESSES,
      sourceAccountSequences: sequences,
      paymentIdentities: identities,
      fallbackSacSourceAlias: "alice",
      rootSeed: TEST_ONLY_ROOT_SEED,
      timeoutSeconds: MOCK_TIMEOUT_SECONDS,
      // Convergence steps fetch the observed entry at prepare time.
      rpcClient: makeFakeStellarRpc().client,
    });
    try {
      const prepared = await probe.prepare({ step, allowPayments: true });
      hashes.push(prepared.txHash);
    } catch {
      // Unsupported at prepare time; composition must halt before send.
    }
  }
  return { order, hashes };
}

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop() as string;
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeFsStore(): Promise<{ store: ExecutorEvidenceStore; dir: string; path: string }> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-composition-"));
  tempDirs.push(dir);
  const path = join(dir, "evidence.json");
  const store = createFilesystemExecutorEvidenceStore({ path, network: "testnet" });
  return { store, dir, path };
}

interface RigOptions {
  readonly plan?: ExecutionPlan;
  readonly steps?: readonly ReconciledPlanStep[];
  readonly policy?: ExecutorSchedulingPolicy;
  readonly rootSeed?: string | null;
  readonly initialAttempts?: readonly TransactionAttemptEvidence[];
  readonly fsStore?: boolean;
}

async function makeRig(options: RigOptions = {}): Promise<{
  readonly composition: ExecutorComposition;
  readonly fake: FakeStellarRpc;
  readonly memory: ReturnType<typeof makeMemoryEvidenceStore> | null;
  readonly fs: Awaited<ReturnType<typeof makeFsStore>> | null;
  readonly order: readonly string[];
}> {
  const plan = options.plan ?? buildDerivedPlan();
  const steps = options.steps ?? reconciledView(plan);
  const policy = options.policy ?? ALLOW_POLICY;
  const fake = makeFakeStellarRpc();
  const { order, hashes } = await probeTxHashQueue(plan, steps, policy);
  const queue = [...hashes];
  fake.sendSignedTransaction.mockImplementation(() => {
    const txHash = queue.shift();
    if (txHash === undefined) return Promise.reject(new Error("unexpected send call"));
    return Promise.resolve(sendResultFor(txHash));
  });

  let memory: ReturnType<typeof makeMemoryEvidenceStore> | null = null;
  let fs: Awaited<ReturnType<typeof makeFsStore>> | null = null;
  let evidenceStore: ExecutorEvidenceStore;
  if (options.fsStore === true) {
    fs = await makeFsStore();
    evidenceStore = fs.store;
    for (const attempt of options.initialAttempts ?? []) {
      await evidenceStore.persist(attempt);
    }
  } else {
    memory = makeMemoryEvidenceStore(options.initialAttempts ?? []);
    evidenceStore = memory.store;
  }

  const rootSeed = options.rootSeed === null ? undefined : (options.rootSeed ?? TEST_ONLY_ROOT_SEED);
  const composition = createExecutorComposition({
    plan,
    reconciliation: { network: plan.network, steps },
    addresses: TEST_ADDRESSES,
    rpcClient: fake.client,
    evidenceStore,
    ...(rootSeed !== undefined ? { rootSeed } : {}),
    policy,
    fallbackSacSourceAlias: "alice",
    timeoutSeconds: MOCK_TIMEOUT_SECONDS,
    now: () => "2026-12-07T00:02:00.000Z",
  });
  return { composition, fake, memory, fs, order };
}

function captureError(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("Expected function to throw.");
}

function codeOf(error: unknown): string | undefined {
  return error instanceof Error && "code" in error
    ? String((error as { readonly code?: unknown }).code)
    : undefined;
}

describe("derivePaymentIdentitiesByStepId", () => {
  it("derives identities for the complete multi-payment set with occurrence distinction", () => {
    const plan = buildDerivedPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "alice", to: "carol", asset: "native", amount: "7.0", alias: "grant" },
      ],
    });
    const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
    expect(identities.size).toBe(3);
    const values = [...identities.values()];
    const [first, second] = values as [NonNullable<typeof values[number]>, NonNullable<typeof values[number]>];
    // Intentionally identical payments share fingerprint, differ by occurrence.
    expect(first.payloadFingerprint).toBe(second.payloadFingerprint);
    expect(first.occurrenceId).not.toBe(second.occurrenceId);
  });

  it("is stable under declaration reordering of the complete set", () => {
    const a = { from: "bob", to: "carol", asset: "native", amount: "5" } as const;
    const b = { from: "alice", to: "bob", asset: "native", amount: "9" } as const;
    const forward = derivePaymentIdentitiesByStepId(
      buildDerivedPlan({ payments: [a, b] }),
      TEST_ADDRESSES,
    );
    const reversed = derivePaymentIdentitiesByStepId(
      buildDerivedPlan({ payments: [b, a] }),
      TEST_ADDRESSES,
    );
    const tuples = (m: ReadonlyMap<string, { logicalIntentId: string; occurrenceId: string; payloadFingerprint: string }>): string[] =>
      [...m.values()].map((i) => `${i.logicalIntentId}:${i.occurrenceId}:${i.payloadFingerprint}`).sort();
    expect(tuples(reversed)).toEqual(tuples(forward));
  });

  it("returns an empty map for a manifest with no payments", () => {
    const plan = buildDerivedPlan({ payments: [] });
    expect(derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES).size).toBe(0);
  });

  it("fails closed on a missing resolved address", () => {
    const plan = buildDerivedPlan();
    const addresses = new Map(TEST_ADDRESSES);
    addresses.delete("bob");
    const error = captureError(() => derivePaymentIdentitiesByStepId(plan, addresses));
    expect(error).toBeInstanceOf(ExecutionRequestMappingError);
    expect(codeOf(error)).toBe("ADDRESS_UNAVAILABLE");
  });

  it("fails closed on an invalid payment amount", () => {
    const plan = structuredClone(buildDerivedPlan());
    const paymentStep = plan.steps.find((s): s is PaymentPlanStep => s.kind === "payment");
    if (paymentStep === undefined) throw new Error("Expected a payment step.");
    Object.assign(paymentStep.payment, { amount: "0" });
    const error = captureError(() => derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES));
    expect(error).toBeInstanceOf(ExecutionRequestMappingError);
    expect(codeOf(error)).toBe("INVALID_AMOUNT");
  });
});

describe("createExecutorComposition construction guards", () => {
  it("rejects an RPC client network mismatch via adapter validation", () => {
    const plan = buildDerivedPlan();
    const fake = makeFakeStellarRpc();
    (fake.client.config as { name: string }).name = "futurenet";
    const memory = makeMemoryEvidenceStore();
    const error = captureError(() =>
      createExecutorComposition({
        plan,
        reconciliation: { network: plan.network, steps: reconciledView(plan) },
        addresses: TEST_ADDRESSES,
        rpcClient: fake.client,
        evidenceStore: memory.store,
        rootSeed: TEST_ONLY_ROOT_SEED,
        policy: ALLOW_POLICY,
      }),
    );
    expect(error).toBeInstanceOf(ExecutorTransactionAdapterError);
    expect(codeOf(error)).toBe("INVALID_INPUT");
  });

  it("rejects a reconciliation network mismatch before adapter construction", () => {
    const rigPlan = buildDerivedPlan();
    const fake = makeFakeStellarRpc();
    const memory = makeMemoryEvidenceStore();
    const error = captureError(() =>
      createExecutorComposition({
        plan: rigPlan,
        reconciliation: { network: "futurenet", steps: reconciledView(rigPlan) },
        addresses: TEST_ADDRESSES,
        rpcClient: fake.client,
        evidenceStore: memory.store,
        rootSeed: TEST_ONLY_ROOT_SEED,
        policy: ALLOW_POLICY,
      }),
    );
    expect(error).toBeInstanceOf(ExecutorCompositionError);
    expect(codeOf(error)).toBe("RECONCILIATION_NETWORK_MISMATCH");
  });

  it("rejects duplicate reconciled steps via adapter validation", () => {
    const plan = buildDerivedPlan();
    const steps = reconciledView(plan);
    const fake = makeFakeStellarRpc();
    const memory = makeMemoryEvidenceStore();
    const error = captureError(() =>
      createExecutorComposition({
        plan,
        reconciliation: { network: plan.network, steps: [...steps, steps[0] as ReconciledPlanStep] },
        addresses: TEST_ADDRESSES,
        rpcClient: fake.client,
        evidenceStore: memory.store,
        rootSeed: TEST_ONLY_ROOT_SEED,
        policy: ALLOW_POLICY,
      }),
    );
    expect(error).toBeInstanceOf(ExecutorTransactionAdapterError);
    expect(codeOf(error)).toBe("INVALID_INPUT");
  });

  it("rejects a non-canonical reconciled step via adapter validation", () => {
    const plan = buildDerivedPlan();
    const steps = reconciledView(plan).map((r) =>
      r.step.id === "account:bob" ? { ...r, step: { ...r.step, declarationIndex: 999 } } : r,
    );
    const fake = makeFakeStellarRpc();
    const memory = makeMemoryEvidenceStore();
    const error = captureError(() =>
      createExecutorComposition({
        plan,
        reconciliation: { network: plan.network, steps },
        addresses: TEST_ADDRESSES,
        rpcClient: fake.client,
        evidenceStore: memory.store,
        rootSeed: TEST_ONLY_ROOT_SEED,
        policy: ALLOW_POLICY,
      }),
    );
    expect(error).toBeInstanceOf(ExecutorTransactionAdapterError);
    expect(codeOf(error)).toBe("INVALID_INPUT");
  });

  it("rejects a reconciliation view missing a plan step before execution", () => {
    const plan = buildDerivedPlan();
    const steps = reconciledView(plan).filter((r) => r.step.id !== "trustline:0");
    const fake = makeFakeStellarRpc();
    const memory = makeMemoryEvidenceStore();
    const error = captureError(() =>
      createExecutorComposition({
        plan,
        reconciliation: { network: plan.network, steps },
        addresses: TEST_ADDRESSES,
        rpcClient: fake.client,
        evidenceStore: memory.store,
        rootSeed: TEST_ONLY_ROOT_SEED,
        policy: ALLOW_POLICY,
      }),
    );
    expect(error).toBeInstanceOf(ExecutorCompositionError);
    expect(codeOf(error)).toBe("MISSING_RECONCILED_STEP");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
  });
});

describe("createExecutorComposition execution", () => {
  it("runs a full smoke pass through the real adapter, runner and memory store", async () => {
    const rig = await makeRig();
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(rig.order.length);
    const attempts = rig.memory?.getHistory().attempts ?? [];
    expect(attempts).toHaveLength(rig.order.length);
    expect(attempts.every((a) => a.stage === "success")).toBe(true);
    const payment = result.stepResults.find((r) => r.stepId === "payment:0");
    expect(payment?.execution).toBe("succeeded");
    expect([...rig.composition.paymentIdentities.keys()]).toEqual(["payment:0"]);
  });

  it("waits for a fresh pending hash to become visible without resending", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    try {
      const rig = await makeRig();
      rig.fake.getTransactionStatus.mockImplementationOnce((txHash) => Promise.resolve({
        network: "testnet", txHash, outcome: "pending", ambiguous: true,
        getStatus: "NOT_FOUND", diagnostic: "",
      }));
      // Probe and send may straddle a second boundary on slower CI runners.
      vi.setSystemTime(Date.now() + 1_000);
      const result = rig.composition.run();
      await vi.runAllTimersAsync();
      expect((await result).status).toBe("all_scheduled_steps_succeeded");
      expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(rig.order.length);
      const hashes = rig.fake.getTransactionStatus.mock.calls.map(([hash]) => hash);
      expect(hashes[0]).toBe(hashes[1]);
      expect(rig.memory?.getHistory().attempts.find((attempt) => attempt.txHash === hashes[0]))
        .toMatchObject({ pollAttempts: 2, stage: "success" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("bounds persistent NOT_FOUND and preserves a single pending attempt", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout"] });
    try {
      const rig = await makeRig();
      rig.fake.getTransactionStatus.mockImplementation((txHash) => Promise.resolve({
        network: "testnet", txHash, outcome: "pending", ambiguous: true,
        getStatus: "NOT_FOUND", diagnostic: "",
      }));
      const result = rig.composition.run();
      await vi.runAllTimersAsync();
      expect((await result).status).toBe("halted");
      expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
      expect(rig.fake.getTransactionStatus).toHaveBeenCalledTimes(30);
      expect(rig.memory?.getHistory().attempts).toMatchObject([{ stage: "pending", pollAttempts: 30 }]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hold the filesystem evidence-store lock across a deferred send RPC", async () => {
    const plan = buildDerivedPlan();
    const steps = reconciledView(plan);
    const { hashes } = await probeTxHashQueue(plan, steps, ALLOW_POLICY);
    const rig = await makeRig({ plan, steps, fsStore: true });

    let releaseSend: (() => void) | undefined;
    const queue = [...hashes];
    rig.fake.sendSignedTransaction.mockReset();
    rig.fake.sendSignedTransaction.mockImplementationOnce(
      () =>
        new Promise<TransactionExecutionResult>((resolve) => {
          releaseSend = () => {
            resolve(sendResultFor(queue.shift() as string));
          };
        }),
    );
    rig.fake.sendSignedTransaction.mockImplementation(() => {
      const txHash = queue.shift();
      if (txHash === undefined) return Promise.reject(new Error("unexpected send call"));
      return Promise.resolve(sendResultFor(txHash));
    });

    const runPromise = rig.composition.run();
    await vi.waitFor(() => {
      expect(rig.fake.sendSignedTransaction).toHaveBeenCalled();
    });
    // The send RPC is still in flight; the store lock must be free, the
    // intent record already durable, and loadAttempts must succeed.
    const duringSend = await rig.composition.loadAttempts();
    expect(duringSend).toHaveLength(1);
    expect(duringSend[0]?.stage).toBe("intent_recorded");

    releaseSend?.();
    const result = await runPromise;
    expect(result.status).toBe("all_scheduled_steps_succeeded");
  });

  it("loads validated attempts from the filesystem store and rejects a corrupt store without resetting it", async () => {
    const fs = await makeFsStore();
    const attempt = pendingAttempt();
    await fs.store.persist(attempt);
    const plan = buildDerivedPlan();
    const fake = makeFakeStellarRpc();
    const composition = createExecutorComposition({
      plan,
      reconciliation: { network: plan.network, steps: reconciledView(plan) },
      addresses: TEST_ADDRESSES,
      rpcClient: fake.client,
      evidenceStore: fs.store,
      rootSeed: TEST_ONLY_ROOT_SEED,
      policy: ALLOW_POLICY,
      fallbackSacSourceAlias: "alice",
    });
    const loaded = await composition.loadAttempts();
    expect(loaded).toEqual([attempt]);

    await writeFile(fs.path, "{not json", "utf8");
    await expect(composition.loadAttempts()).rejects.toMatchObject({ code: "STORE_CORRUPT" });
    const runResult = await composition.run();
    expect(runResult.status).toBe("halted");
    expect(runResult.halt?.phase).toBe("history_load");
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();
  });

  it("halts recovery-unresolved before any prepare or submit through the real adapter", async () => {
    const rig = await makeRig({ initialAttempts: [pendingAttempt()] });
    rig.fake.getTransactionStatus.mockImplementation((txHash) =>
      Promise.resolve({
        outcome: "pending",
        ambiguous: true,
        network: "testnet",
        txHash,
        getStatus: "NOT_FOUND",
        diagnostic: "",
      }),
    );
    const result = await rig.composition.run();
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("recovery");
    expect(rig.fake.getTransactionStatus).toHaveBeenCalledTimes(1);
    expect(rig.fake.sendSignedTransaction).not.toHaveBeenCalled();
    expect(rig.fake.getAccountSummary).not.toHaveBeenCalled();
  });

  it("never prepares or submits the payment when opt-in is absent", async () => {
    const rig = await makeRig({ policy: NO_PAYMENT_POLICY });
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    const payment = result.stepResults.find((r) => r.stepId === "payment:0");
    expect(payment?.disposition).toBe("blocked");
    expect(payment?.execution).toBe("not_executed");
    expect(payment?.outcome).toBeUndefined();
    // Sends = scheduled executes minus the blocked payment.
    const executeCount = result.decisions.filter((d) => d.disposition === "execute").length;
    expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(executeCount);
    const attempts = rig.memory?.getHistory().attempts ?? [];
    expect(attempts.some((a) => a.stepId === "payment:0")).toBe(false);
  });

  it("halts on deploySac at prepare without submitting it or later steps", async () => {
    const plan = buildDerivedPlan();
    const steps = plan.steps.map((step) => {
      switch (step.kind) {
        case "account":
          return step.id === "account:bob" ? reconciledStep(step, "missing", "create") : reconciledStep(step, "present", "none");
        case "accountOptions":
          return reconciledStep(step, "drifted", "update");
        case "asset":
          return reconciledStep(step, "present", "none");
        case "trustline":
          return reconciledStep(step, "missing", "establishTrustline");
        case "sac":
          return reconciledStep(step, "missing", "deploySac");
        case "payment":
          return reconciledStep(step, "unknown", "none");
        case "dataEntry":
          return reconciledStep(step, "present", "none");
        case "claimableBalance":
        case "claimableClaim":
        case "bumpSequence":
        case "trustlineFlags":
          return reconciledStep(step, "present", "none");
        case "sponsorshipRevocation":
        case "poolShareTrustline":
      case "poolOperation":
      case "clawback":
        case "offer":
        case "pathPayment":
          return reconciledStep(step, "unknown", "none");
      }
    });
    const rig = await makeRig({ plan, steps });
    const sacIndex = rig.order.indexOf("sac:0");
    const result = await rig.composition.run();
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("prepare");
    expect(result.halt?.code).toBe("UNSUPPORTED_OPERATION");
    expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(sacIndex);
    const sac = result.stepResults.find((r) => r.stepId === "sac:0");
    expect(sac?.execution).toBe("failed");
  });

  it("executes a multi-signer accountOptions step as one atomic transaction", async () => {
    const plan = buildDerivedPlan({
      options: {
        signers: [
          { type: "account", alias: "alice", weight: 1 },
          { type: "ed25519PublicKey", publicKey: PK_B, weight: 1 },
        ],
      },
    });
    const rig = await makeRig({ plan });
    const result = await rig.composition.run();
    // ADR-0010 D5: no MULTI_REQUEST_STEP halt — the convergence step
    // prepares/submits as one atomic multi-op transaction; the run later
    // halts at the (still unsupported) SAC deployment step instead.
    expect(result.halt?.code).not.toBe("MULTI_REQUEST_STEP");
    const optionsResult = result.stepResults.find((r) => r.stepId === "account-options:carol");
    expect(optionsResult?.execution).not.toBe("failed");
  });

  it("enforces observation hash binding through the real adapter", async () => {
    const rig = await makeRig();
    rig.fake.getTransactionStatus.mockImplementation(() =>
      Promise.resolve({
        outcome: "success",
        ambiguous: false,
        network: "testnet",
        txHash: "f".repeat(64),
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        diagnostic: "",
      }),
    );
    const result = await rig.composition.run();
    expect(result.status).toBe("halted");
    expect(rig.fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.execution).not.toBe("succeeded");
  });

  it("runs a no-op plan without a root seed", async () => {
    const plan = buildDerivedPlan();
    const rig = await makeRig({
      plan,
      steps: allPresentView(plan),
      policy: NO_PAYMENT_POLICY,
      rootSeed: null,
    });
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(rig.fake.sendSignedTransaction).not.toHaveBeenCalled();
    expect(rig.fake.getAccountSummary).not.toHaveBeenCalled();
  });

  it("refuses signing without the required root seed at prepare, before any send", async () => {
    const rig = await makeRig({ rootSeed: null });
    const result = await rig.composition.run();
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("prepare");
    expect(result.halt?.code).toBe("SIGNING_FAILED");
    expect(rig.fake.sendSignedTransaction).not.toHaveBeenCalled();
  });
});

describe("evaluatePaymentDischarge (ADR-0007 D6.4)", () => {
  // Evidence for these tests is generated by the real adapter/runner stack
  // (makeRig smoke run); variants are coherent clones of that real record
  // retargeted at other derived identities or with one evidence dimension
  // changed. Every clone used as store-loadable evidence is asserted to pass
  // the real validateAttemptHistory contract before discharge is evaluated.
  async function realPaymentAttempt(): Promise<TransactionAttemptEvidence> {
    const rig = await makeRig();
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    const attempts = await rig.composition.loadAttempts();
    const payment = attempts.find((a) => a.stepKind === "payment" && a.stepId === "payment:0");
    if (payment === undefined) throw new Error("rig did not produce a payment attempt");
    return payment;
  }

  function identityFor(plan: ExecutionPlan, stepId: string): PaymentIdentity {
    const identity = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES).get(stepId);
    if (identity === undefined) throw new Error(`no identity derived for ${stepId}`);
    return identity;
  }

  type MutableAttempt = {
    -readonly [K in keyof TransactionAttemptEvidence]: TransactionAttemptEvidence[K];
  };

  let txCounter = 0;
  function attemptForIdentity(
    base: TransactionAttemptEvidence,
    identity: PaymentIdentity,
    stepId: string,
    mutate?: (attempt: MutableAttempt) => void,
  ): TransactionAttemptEvidence {
    txCounter += 1;
    const clone: MutableAttempt = structuredClone(base);
    clone.logicalIntentId = identity.logicalIntentId;
    clone.occurrenceId = identity.occurrenceId;
    clone.payloadFingerprint = identity.payloadFingerprint;
    clone.stepId = stepId;
    clone.txHash = `${"f".repeat(60)}${String(txCounter).padStart(4, "0")}`;
    clone.attemptId = deriveAttemptId(identity.logicalIntentId, identity.occurrenceId, 1);
    mutate?.(clone);
    return clone;
  }

  function expectValidHistory(attempts: readonly TransactionAttemptEvidence[]): void {
    const validated = validateAttemptHistory(
      {
        version: 1,
        network: "testnet",
        networkPassphrase: getExpectedPassphrase("testnet"),
        attempts,
      },
      "testnet",
    );
    expect(validated.ok).toBe(true);
  }

  it("discharges a current-run terminal-success attempt for its exact identity", async () => {
    const plan = buildDerivedPlan();
    const rig = await makeRig({ plan });
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    const attempts = await rig.composition.loadAttempts();
    const payment = attempts.find((a) => a.stepKind === "payment");
    const identity = identityFor(plan, "payment:0");
    expect(payment?.logicalIntentId).toBe(identity.logicalIntentId);
    expect(payment?.occurrenceId).toBe(identity.occurrenceId);
    expect(payment?.payloadFingerprint).toBe(identity.payloadFingerprint);

    const discharge = evaluatePaymentDischarge({
      plan,
      paymentIdentities: rig.composition.paymentIdentities,
      attempts,
    });
    expect(discharge.applicable).toBe(true);
    expect(discharge.discharged).toBe(true);
    expect(discharge.payments).toEqual([
      { stepId: "payment:0", discharged: true, attemptId: payment?.attemptId },
    ]);
  });

  it("discharges prior recorded lineage on a later invocation without resubmission", async () => {
    const plan = buildDerivedPlan();
    const prior = await realPaymentAttempt();
    const rig = await makeRig({
      plan,
      steps: allPresentView(plan),
      initialAttempts: [prior],
    });
    const result = await rig.composition.run();
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(rig.fake.sendSignedTransaction).not.toHaveBeenCalled();
    const attempts = await rig.composition.loadAttempts();
    const discharge = evaluatePaymentDischarge({
      plan,
      paymentIdentities: rig.composition.paymentIdentities,
      attempts,
    });
    expect(discharge.applicable).toBe(true);
    expect(discharge.discharged).toBe(true);
    expect(discharge.payments).toEqual([
      { stepId: "payment:0", discharged: true, attemptId: prior.attemptId },
    ]);
  });

  it("requires independent discharge for every payment, with distinct occurrences for identical declarations", async () => {
    const base = await realPaymentAttempt();
    const plan = buildDerivedPlan({
      payments: [
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "bob", to: "carol", asset: "native", amount: "5" },
        { from: "alice", to: "carol", asset: "native", amount: "7.0", alias: "grant" },
      ],
    });
    const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
    expect([...identities.keys()]).toEqual(["payment:0", "payment:1", "payment:2"]);
    const id0 = identityFor(plan, "payment:0");
    const id1 = identityFor(plan, "payment:1");
    // Intentionally identical declarations: same payload fingerprint,
    // distinguished by occurrence (and, for unaliased payments, intent).
    expect(id1.payloadFingerprint).toBe(id0.payloadFingerprint);
    expect(id1.occurrenceId).not.toBe(id0.occurrenceId);
    expect(id1.logicalIntentId).not.toBe(id0.logicalIntentId);

    const attempts = [...identities.entries()].map(([stepId, identity]) =>
      attemptForIdentity(base, identity, stepId),
    );
    expectValidHistory(attempts);
    const complete = evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts });
    expect(complete.applicable).toBe(true);
    expect(complete.discharged).toBe(true);
    expect(complete.payments.every((p) => p.discharged)).toBe(true);

    // One undischarged payment (missing history) blocks the whole report.
    const incomplete = evaluatePaymentDischarge({
      plan,
      paymentIdentities: identities,
      attempts: attempts.filter((a) => a.stepId !== "payment:1"),
    });
    expect(incomplete.applicable).toBe(true);
    expect(incomplete.discharged).toBe(false);
    expect(incomplete.payments.find((p) => p.stepId === "payment:1")?.discharged).toBe(false);
    expect(incomplete.payments.find((p) => p.stepId === "payment:0")?.discharged).toBe(true);
  });

  it("does not discharge missing, pending, ambiguous, intent-recorded, or terminal-failure evidence", async () => {
    const base = await realPaymentAttempt();
    const plan = buildDerivedPlan();
    const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
    const identity = identityFor(plan, "payment:0");

    expect(
      evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts: [] }).discharged,
    ).toBe(false);

    const variants: readonly (readonly [
      string,
      (attempt: MutableAttempt) => void,
    ])[] = [
      [
        "pending",
        (a) => {
          a.stage = "pending";
          a.outcome = "pending";
          a.sendStatus = "PENDING";
          a.getStatus = "NOT_FOUND";
          delete a.resultCode;
        },
      ],
      [
        "ambiguous",
        (a) => {
          a.stage = "ambiguous";
          a.outcome = "unknown";
          a.getStatus = "NOT_FOUND";
          delete a.resultCode;
        },
      ],
      [
        "intent_recorded",
        (a) => {
          a.stage = "intent_recorded";
          delete a.outcome;
          delete a.sendStatus;
          delete a.getStatus;
          delete a.resultCode;
          a.pollAttempts = 0;
        },
      ],
      [
        "terminal_failure",
        (a) => {
          a.stage = "terminal_failure";
          a.outcome = "failed";
          a.getStatus = "FAILED";
          a.resultCode = "txFailed";
        },
      ],
    ];
    for (const [label, mutate] of variants) {
      const attempt = attemptForIdentity(base, identity, "payment:0", mutate);
      expectValidHistory([attempt]);
      const discharge = evaluatePaymentDischarge({
        plan,
        paymentIdentities: identities,
        attempts: [attempt],
      });
      expect(discharge.discharged, label).toBe(false);
      expect(discharge.payments).toEqual([{ stepId: "payment:0", discharged: false }]);
    }
  });

  it("does not discharge incomplete or contradictory terminal evidence", async () => {
    const base = await realPaymentAttempt();
    const plan = buildDerivedPlan();
    const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
    const identity = identityFor(plan, "payment:0");

    // Each mutation keeps stage "success" but breaks one leg of the required
    // terminal quadruple. Such records are rejected by store validation
    // (asserted) and, defense-in-depth, also refused by the evaluator.
    const variants: readonly (readonly [
      string,
      (attempt: MutableAttempt) => void,
    ])[] = [
      ["resultCode not txSuccess", (a) => { a.resultCode = "txFailed"; }],
      ["outcome not success", (a) => { a.outcome = "pending"; }],
      ["getStatus not SUCCESS", (a) => { a.getStatus = "NOT_FOUND"; }],
    ];
    for (const [label, mutate] of variants) {
      const attempt = attemptForIdentity(base, identity, "payment:0", mutate);
      const validated = validateAttemptHistory(
        {
          version: 1,
          network: "testnet",
          networkPassphrase: getExpectedPassphrase("testnet"),
          attempts: [attempt],
        },
        "testnet",
      );
      expect(validated.ok, label).toBe(false);
      expect(
        evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts: [attempt] })
          .discharged,
        label,
      ).toBe(false);
    }
  });

  it("does not discharge mismatched payload fingerprints, identity conflicts, or unmatched histories", async () => {
    const base = await realPaymentAttempt();
    const plan = buildDerivedPlan();
    const identities = derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES);
    const identity = identityFor(plan, "payment:0");
    const good = attemptForIdentity(base, identity, "payment:0");
    expectValidHistory([good]);

    // Single attempt whose fingerprint disagrees with the current identity.
    const mismatched = attemptForIdentity(base, identity, "payment:0", (a) => {
      a.payloadFingerprint = "d".repeat(64);
    });
    expectValidHistory([mismatched]);
    expect(
      evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts: [mismatched] })
        .discharged,
    ).toBe(false);

    // Payload-mismatch conflict: a second success attempt under the same
    // intent+occurrence carrying a different fingerprint (such a history is
    // itself rejected by store validation; discharge must still refuse).
    const conflicting: MutableAttempt = structuredClone(mismatched);
    conflicting.attemptNumber = 2;
    conflicting.attemptId = deriveAttemptId(conflicting.logicalIntentId, conflicting.occurrenceId, 2);
    expect(
      evaluatePaymentDischarge({
        plan,
        paymentIdentities: identities,
        attempts: [good, conflicting],
      }).discharged,
    ).toBe(false);

    // Unauthorized unmatched prior history: a valid success attempt for a
    // payment identity that is absent from the current manifest/plan.
    const otherPlan = buildDerivedPlan({
      payments: [{ from: "alice", to: "carol", asset: "native", amount: "7.0", alias: "grant" }],
    });
    const ghost = attemptForIdentity(base, identityFor(otherPlan, "payment:0"), "payment:0");
    expectValidHistory([good, ghost]);
    expect(
      evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts: [good, ghost] })
        .discharged,
    ).toBe(false);

    // Rename-bypass shape: ghost identity carrying the current fingerprint.
    const renamed = attemptForIdentity(base, identity, "payment:0", (a) => {
      a.logicalIntentId = "9".repeat(64);
      a.occurrenceId = "8".repeat(64);
      a.attemptId = deriveAttemptId(a.logicalIntentId, a.occurrenceId, 1);
    });
    expectValidHistory([good, renamed]);
    expect(
      evaluatePaymentDischarge({ plan, paymentIdentities: identities, attempts: [good, renamed] })
        .discharged,
    ).toBe(false);
  });

  it("returns applicable:false for plans without payments", () => {
    const plan = buildDerivedPlan({ payments: [] });
    const discharge = evaluatePaymentDischarge({
      plan,
      paymentIdentities: derivePaymentIdentitiesByStepId(plan, TEST_ADDRESSES),
      attempts: [],
    });
    expect(discharge).toEqual({ applicable: false, discharged: false, payments: [] });
  });
});
