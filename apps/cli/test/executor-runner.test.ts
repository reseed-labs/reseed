import { createHash } from "node:crypto";
import {
  deriveAttemptId,
  derivePaymentIdentitiesForManifest,
  scheduleExecutionWaves,
  transitionAttempt,
  validateAndBuildExecutionPlan,
  type ExecutionPlan,
  type ExecutorActionKind,
  type ExecutorPreparedTransaction,
  type ExecutorSchedulingPolicy,
  type ExecutorSubmissionOutcome,
  type ExecutorTransactionPort,
  type PaymentIdentity,
  type PaymentIdentityInput,
  type PaymentPlanStep,
  type ReconciledPlanStep,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { ExecutorTransactionAdapterError } from "../src/executor-transaction-adapter.js";
import { executeScheduledPlan, type ExecutorRunnerInput } from "../src/executor-runner.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-runner-seed-do-not-use-in-prod";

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

const TEST_ADDRESSES: ReadonlyMap<string, string> = new Map([
  ["alice", PK_A],
  ["bob", PK_B],
  ["carol", PK_C],
]);

function buildDerivedPlan(): ExecutionPlan {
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
        options: { homeDomain: "reseed.local" },
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: [{ account: "bob", asset: "usdc", limit: "1000" }],
    sacs: [{ asset: "native", source: "alice" }],
    payments: [{ from: "bob", to: "carol", asset: "native", amount: "5" }],
  });
}

function paymentIdentitiesForPlan(
  plan: ExecutionPlan,
): ReadonlyMap<string, PaymentIdentity> {
  const paymentSteps = plan.steps
    .filter((step): step is PaymentPlanStep => step.kind === "payment")
    .sort((a, b) => a.declarationIndex - b.declarationIndex);
  const inputs: PaymentIdentityInput[] = paymentSteps.map((step) => {
    const resolve = (alias: string): string => {
      const publicKey = TEST_ADDRESSES.get(alias);
      if (publicKey === undefined) throw new Error(`Missing alias ${alias}.`);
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
  return new Map(paymentSteps.map((step, index) => [step.id, identities[index] as PaymentIdentity]));
}

function reconciled(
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

const ALLOW_PAYMENTS_POLICY: ExecutorSchedulingPolicy = {
  allowPayments: true,
  deliberatePaymentReauthorization: false,
  authorizedUnmatchedPaymentHistories: [],
};
const NO_PAYMENTS_POLICY: ExecutorSchedulingPolicy = {
  allowPayments: false,
  deliberatePaymentReauthorization: false,
  authorizedUnmatchedPaymentHistories: [],
};

function hashForStep(stepId: string): string {
  return createHash("sha256").update(`runner-test:${stepId}`, "utf8").digest("hex");
}

const ACTION_KIND_BY_STEP_KIND: Readonly<Record<string, ExecutorActionKind>> = {
  account: "create",
  accountOptions: "update",
  trustline: "establishTrustline",
  payment: "payment",
  sac: "deploySac",
};

function outcomeFor(
  txHash: string,
  overrides: Partial<ExecutorSubmissionOutcome> = {},
): ExecutorSubmissionOutcome {
  return { txHash, outcome: "pending", sendStatus: "PENDING", pollAttempts: 0, ...overrides };
}

type RecordedCall =
  | { readonly method: "prepare"; readonly stepId: string }
  | { readonly method: "submit"; readonly txHash: string; readonly stepId: string }
  | { readonly method: "observe"; readonly txHash: string };

interface FakePortHandlers {
  readonly prepare?: (step: ExecutionPlan["steps"][number]) => Promise<ExecutorPreparedTransaction>;
  readonly submit?: (prepared: ExecutorPreparedTransaction) => Promise<ExecutorSubmissionOutcome>;
  readonly observe?: (txHash: string) => Promise<ExecutorSubmissionOutcome>;
}

function makeFakePort(handlers: FakePortHandlers = {}): {
  readonly port: ExecutorTransactionPort;
  readonly calls: readonly RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const port: ExecutorTransactionPort = {
    prepare: (input) => {
      calls.push({ method: "prepare", stepId: input.step.id });
      if (handlers.prepare !== undefined) return handlers.prepare(input.step);
      const actionKind = ACTION_KIND_BY_STEP_KIND[input.step.kind];
      if (actionKind === undefined) {
        return Promise.reject(new Error(`unexpected prepare for ${input.step.kind}`));
      }
      return Promise.resolve({
        preparedTransactionId: `prepared:${input.step.id}`,
        stepId: input.step.id,
        actionKind,
        txHash: hashForStep(input.step.id),
        sourceAccount: input.step.kind === "payment" ? PK_B : PK_A,
        transactionSequence: "11",
        operationTypes: ["createAccount"],
      });
    },
    submit: (input) => {
      calls.push({ method: "submit", stepId: input.prepared.stepId, txHash: input.prepared.txHash });
      if (handlers.submit !== undefined) return handlers.submit(input.prepared);
      return Promise.resolve(outcomeFor(input.prepared.txHash));
    },
    observe: (txHash) => {
      calls.push({ method: "observe", txHash });
      if (handlers.observe !== undefined) return handlers.observe(txHash);
      return Promise.resolve({
        txHash,
        outcome: "success",
        getStatus: "SUCCESS",
        resultCode: "txSuccess",
        ledger: 42,
        pollAttempts: 1,
      });
    },
  };
  return { port, calls };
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

function makeInput(
  overrides: Partial<ExecutorRunnerInput> = {},
): ExecutorRunnerInput {
  const plan = overrides.plan ?? buildDerivedPlan();
  return {
    plan,
    reconciliation: overrides.reconciliation ?? {
      network: plan.network,
      steps: reconciledView(plan),
    },
    paymentIdentities: overrides.paymentIdentities ?? paymentIdentitiesForPlan(plan),
    policy: overrides.policy ?? ALLOW_PAYMENTS_POLICY,
    transactionPort: overrides.transactionPort ?? makeFakePort().port,
    loadAttempts: overrides.loadAttempts ?? (() => Promise.resolve([])),
  };
}

function callMethods(calls: readonly RecordedCall[]): string {
  return calls.map((c) => c.method).join(",");
}
function prepares(calls: readonly RecordedCall[]): string[] {
  return calls.flatMap((c) => (c.method === "prepare" ? [c.stepId] : []));
}
function observesFor(calls: readonly RecordedCall[], txHash: string): number {
  return calls.filter((c) => c.method === "observe" && c.txHash === txHash).length;
}

describe("executeScheduledPlan", () => {
  it("aborts with zero prepare/submit calls when scheduler preflight aborts", async () => {
    const plan = buildDerivedPlan();
    const steps = reconciledView(plan).map((r) =>
      r.step.id === "trustline:0" ? reconciled(r.step, "unknown", "none") : r,
    );
    const fake = makeFakePort();
    const result = await executeScheduledPlan(
      makeInput({ plan, reconciliation: { network: plan.network, steps }, transactionPort: fake.port }),
    );
    expect(result.status).toBe("aborted");
    expect(result.halted).toBe(true);
    expect(result.halt?.phase).toBe("scheduling");
    expect(result.diagnostics.map((d) => d.code)).toContain("EXECUTOR_UNKNOWN_REQUIRED_RESOURCE");
    expect(fake.calls).toEqual([]);
    expect(result.stepResults.every((r) => r.execution === "not_executed")).toBe(true);
  });

  it("recovery resolves an unresolved attempt and reloads history before scheduling", async () => {
    let stored: TransactionAttemptEvidence[] = [pendingAttempt()];
    const fake = makeFakePort({
      observe: (txHash) => {
        if (txHash === "e".repeat(64)) {
          const current = stored[0] as TransactionAttemptEvidence;
          const transitioned = transitionAttempt(current, {
            stage: "success",
            outcome: "success",
            getStatus: "SUCCESS",
            resultCode: "txSuccess",
            ledger: 42,
            pollAttempts: 1,
            updatedAt: "2026-12-07T00:01:00.000Z",
            observationSnapshot: true,
          });
          if (!transitioned.ok) return Promise.reject(new Error("transition failed in fixture"));
          stored = [transitioned.attempt];
          return Promise.resolve(outcomeFor(txHash, { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 1 }));
        }
        return Promise.resolve(outcomeFor(txHash, { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 1 }));
      },
    });
    const loadAttempts = vi.fn(() => Promise.resolve(structuredClone(stored)));
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts }),
    );
    expect(result.recoveryObservations).toEqual([
      { txHash: "e".repeat(64), outcome: "success" },
    ]);
    expect(observesFor(fake.calls, "e".repeat(64))).toBe(1);
    expect(loadAttempts).toHaveBeenCalledTimes(2);
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(prepares(fake.calls).length).toBeGreaterThan(0);
  });

  it("halts before scheduling when recovery remains pending", async () => {
    const stored = [pendingAttempt()];
    const fake = makeFakePort({
      observe: (txHash) => Promise.resolve(outcomeFor(txHash, { outcome: "pending", getStatus: "NOT_FOUND", pollAttempts: 1 })),
    });
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts: () => Promise.resolve(stored) }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("recovery");
    expect(result.halt?.code).toBe("RECOVERY_UNRESOLVED");
    expect(prepares(fake.calls)).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "observe")).toHaveLength(1);
  });

  it("halts before scheduling when the recovery observation throws", async () => {
    const fake = makeFakePort({
      observe: () => Promise.reject(new Error("observe transport boom")),
    });
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts: () => Promise.resolve([pendingAttempt()]) }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("recovery");
    expect(result.halt?.code).toBe("EXECUTOR_RUNNER_ERROR");
    expect(prepares(fake.calls)).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
  });

  it("halts this invocation when recovery proves terminal failure, without retry", async () => {
    const fake = makeFakePort({
      observe: (txHash) =>
        Promise.resolve(outcomeFor(txHash, { outcome: "failed", getStatus: "FAILED", resultCode: "txBadSeq", pollAttempts: 1 })),
    });
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts: () => Promise.resolve([pendingAttempt()]) }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.code).toBe("RECOVERY_TERMINAL_FAILURE");
    expect(result.halt?.outcome?.outcome).toBe("failed");
    expect(prepares(fake.calls)).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "observe")).toHaveLength(1);
  });

  it("executes multiple waves sequentially: prepare → submit → observe per step", async () => {
    const plan = buildDerivedPlan();
    const input = makeInput({ plan });
    const expected = scheduleExecutionWaves({
      plan,
      reconciliation: input.reconciliation,
      paymentIdentities: paymentIdentitiesForPlan(plan),
      attempts: [],
      policy: ALLOW_PAYMENTS_POLICY,
    });
    const expectedOrder = expected.waves.flatMap((w) => w.stepIds);
    expect(expectedOrder.length).toBeGreaterThan(1);

    const fake = makeFakePort();
    const result = await executeScheduledPlan({ ...input, transactionPort: fake.port });

    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(result.halted).toBe(false);
    expect(prepares(fake.calls)).toEqual(expectedOrder);
    // Exact interleaving: prepare, submit, observe repeating per step.
    expect(callMethods(fake.calls)).toBe(expectedOrder.map(() => "prepare,submit,observe").join(","));
    for (const stepResult of result.stepResults) {
      if (stepResult.disposition === "execute") {
        expect(stepResult.execution).toBe("succeeded");
        expect(stepResult.outcome).toBe("success");
      } else {
        expect(stepResult.execution).toBe("not_executed");
      }
    }
  });

  it("does not observe when submit already returns terminal success", async () => {
    const fake = makeFakePort({
      submit: (prepared) =>
        Promise.resolve(outcomeFor(prepared.txHash, { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 0 })),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(fake.calls.filter((c) => c.method === "observe")).toEqual([]);
  });

  it("observes exactly once after a non-terminal submit", async () => {
    const fake = makeFakePort();
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    const stepIds = prepares(fake.calls);
    for (const stepId of stepIds) {
      expect(observesFor(fake.calls, hashForStep(stepId))).toBe(1);
    }
  });

  it("halts when observation returns pending and never prepares later steps", async () => {
    const fake = makeFakePort({
      observe: (txHash) => Promise.resolve(outcomeFor(txHash, { outcome: "pending", getStatus: "NOT_FOUND", pollAttempts: 1 })),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("observe");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "submit")).toHaveLength(1);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.submitOutcome).toBe("pending");
    expect(failed?.outcome).toBe("pending");
  });

  it("halts when submit returns terminal failure, observing zero times", async () => {
    const fake = makeFakePort({
      submit: (prepared) =>
        Promise.resolve(outcomeFor(prepared.txHash, { outcome: "failed", getStatus: "FAILED", resultCode: "txBadSeq" })),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("submit");
    expect(result.halt?.code).toBe("SUBMIT_TERMINAL_FAILURE");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "observe")).toEqual([]);
  });

  it.each(["submit", "observe"] as const)("explains an exact trustline reserve failure during %s without retry", async (phase) => {
    const failure = (hash: string): ExecutorSubmissionOutcome =>
      outcomeFor(hash, { outcome: "failed", resultCode: "txFailed", failureHint: "changeTrustLowReserve" });
    const fake = makeFakePort({
      submit: (prepared) => Promise.resolve(phase === "submit" ? failure(prepared.txHash)
        : outcomeFor(prepared.txHash, { outcome: "pending", sendStatus: "PENDING" })),
      observe: (hash) => Promise.resolve(failure(hash)),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.halt?.phase).toBe(phase);
    expect(result.halt?.message).toContain("trustor needs enough available test XLM");
    expect(fake.calls.filter((call) => call.method === "submit")).toHaveLength(1);
  });

  it("halts on the second step's failure with no later prepare/submit", async () => {
    let submitCount = 0;
    const fake = makeFakePort({
      submit: (prepared) => {
        submitCount += 1;
        return Promise.resolve(
          submitCount === 1
            ? outcomeFor(prepared.txHash)
            : outcomeFor(prepared.txHash, { outcome: "unknown" }),
        );
      },
      observe: (txHash) => {
        const outcome: ExecutorSubmissionOutcome =
          submitCount === 1
            ? { txHash, outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 1 }
            : outcomeFor(txHash, { outcome: "unknown", pollAttempts: 1 });
        return Promise.resolve(outcome);
      },
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("observe");
    expect(prepares(fake.calls)).toHaveLength(2);
    expect(fake.calls.filter((c) => c.method === "submit")).toHaveLength(2);
    expect(fake.calls.filter((c) => c.method === "observe")).toHaveLength(2);
  });

  it("halts when prepare throws, with no submit or later prepare", async () => {
    const fake = makeFakePort({
      prepare: () => Promise.reject(new Error("build boom")),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("prepare");
    expect(result.halt?.code).toBe("EXECUTOR_RUNNER_ERROR");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
  });

  it("preserves the factual outcome carried by a typed submit error", async () => {
    const fake = makeFakePort({
      submit: (prepared) =>
        Promise.reject(
          new ExecutorTransactionAdapterError("TRANSITION_FAILED", "Submission outcome could not be recorded.", {
            outcome: { txHash: prepared.txHash, outcome: "unknown", pollAttempts: 0 },
          }),
        ),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("submit");
    expect(result.halt?.code).toBe("TRANSITION_FAILED");
    expect(result.halt?.outcome?.outcome).toBe("unknown");
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.outcome).toBe("unknown");
    expect(failed?.errorCode).toBe("TRANSITION_FAILED");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "observe")).toEqual([]);
  });

  it("halts before any port call when history loading rejects", async () => {
    const fake = makeFakePort();
    const result = await executeScheduledPlan(
      makeInput({
        transactionPort: fake.port,
        loadAttempts: () => Promise.reject(new Error("store unreadable")),
      }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("history_load");
    expect(fake.calls).toEqual([]);
  });

  it("halts when history reload after recovery rejects", async () => {
    let stored: TransactionAttemptEvidence[] = [pendingAttempt()];
    const fake = makeFakePort({
      observe: (txHash) => {
        const current = stored[0] as TransactionAttemptEvidence;
        const transitioned = transitionAttempt(current, {
          stage: "success",
          outcome: "success",
          getStatus: "SUCCESS",
          resultCode: "txSuccess",
          pollAttempts: 1,
          updatedAt: "2026-12-07T00:01:00.000Z",
          observationSnapshot: true,
        });
        if (transitioned.ok) stored = [transitioned.attempt];
        return Promise.resolve(outcomeFor(txHash, { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 1 }));
      },
    });
    const loadAttempts = vi
      .fn()
      .mockResolvedValueOnce(structuredClone(stored))
      .mockRejectedValueOnce(new Error("store unreadable on reload"));
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("history_load");
    expect(result.recoveryObservations).toEqual([{ txHash: "e".repeat(64), outcome: "success" }]);
    expect(prepares(fake.calls)).toEqual([]);
  });

  it("never prepares or submits a payment without opt-in and reports blocked/skipped factually", async () => {
    const fake = makeFakePort();
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, policy: NO_PAYMENTS_POLICY }),
    );
    expect(result.status).toBe("all_scheduled_steps_succeeded");
    expect(prepares(fake.calls)).not.toContain("payment:0");

    const byId = new Map(result.stepResults.map((r) => [r.stepId, r]));
    const payment = byId.get("payment:0");
    expect(payment?.disposition).toBe("blocked");
    expect(payment?.execution).toBe("not_executed");
    expect(payment?.outcome).toBeUndefined();
    expect(payment?.txHash).toBeUndefined();
    expect(result.diagnostics.map((d) => d.code)).toContain("EXECUTOR_PAYMENT_OPT_IN_REQUIRED");
    expect(byId.get("account:alice")?.disposition).toBe("skip_present");
    expect(byId.get("account:alice")?.execution).toBe("not_executed");
    expect(byId.get("asset:usdc")?.disposition).toBe("skip_derived");
    expect(byId.get("asset:usdc")?.execution).toBe("not_executed");
  });

  it("is deterministic for identical inputs", async () => {
    const runOnce = async () => {
      const fake = makeFakePort();
      const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
      return { result, calls: fake.calls };
    };
    const first = await runOnce();
    const second = await runOnce();
    expect(second.result).toEqual(first.result);
    expect(second.calls).toEqual(first.calls);
  });

  it("halts on observe failure after a non-terminal submit without later steps", async () => {
    const fake = makeFakePort({
      observe: () => Promise.reject(new Error("observe boom")),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("observe");
    expect(result.halt?.code).toBe("EXECUTOR_RUNNER_ERROR");
    expect(prepares(fake.calls)).toHaveLength(1);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.submitOutcome).toBe("pending");
  });

  it("surfaces unsupported operations as a halt via prepare failure", async () => {
    const fake = makeFakePort({
      prepare: (step) =>
        step.kind === "sac"
          ? Promise.reject(new ExecutorTransactionAdapterError("UNSUPPORTED_OPERATION", "SAC deployment preparation is not supported by this adapter."))
          : Promise.resolve({
              preparedTransactionId: `prepared:${step.id}`,
              stepId: step.id,
              actionKind: ACTION_KIND_BY_STEP_KIND[step.kind] as ExecutorActionKind,
              txHash: hashForStep(step.id),
              sourceAccount: PK_A,
              transactionSequence: "11",
              operationTypes: ["createAccount"],
            }),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.code).toBe("UNSUPPORTED_OPERATION");
    const sac = result.stepResults.find((r) => r.stepId === "sac:0");
    expect(sac?.execution).toBe("failed");
  });

  it("halts before submit when prepare returns a transaction for a different step", async () => {
    const fake = makeFakePort({
      prepare: () =>
        Promise.resolve({
          preparedTransactionId: "prepared:other-step",
          stepId: "account:alice",
          actionKind: "create" as const,
          txHash: hashForStep("account:alice"),
          sourceAccount: PK_A,
          transactionSequence: "11",
          operationTypes: ["createAccount"],
        }),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("prepare");
    expect(result.halt?.code).toBe("PREPARED_STEP_MISMATCH");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "observe")).toEqual([]);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.stepId).toBe(prepares(fake.calls)[0]);
    expect(failed?.outcome).toBeUndefined();
  });

  it("never counts a submit hash mismatch as success, even when outcome is success", async () => {
    const fake = makeFakePort({
      submit: () =>
        Promise.resolve(
          outcomeFor("f".repeat(64), {
            outcome: "success",
            getStatus: "SUCCESS",
            resultCode: "txSuccess",
          }),
        ),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("submit");
    expect(result.halt?.code).toBe("SUBMIT_HASH_MISMATCH");
    expect(result.halt?.txHash).toBe(hashForStep(prepares(fake.calls)[0] as string));
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "submit")).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "observe")).toEqual([]);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.execution).not.toBe("succeeded");
    expect(failed?.outcome).toBeUndefined();
    expect(failed?.txHash).toBe(hashForStep(failed?.stepId as string));
  });

  it("never counts a post-submit observation hash mismatch as success", async () => {
    const fake = makeFakePort({
      observe: () =>
        Promise.resolve({
          txHash: "f".repeat(64),
          outcome: "success" as const,
          getStatus: "SUCCESS" as const,
          resultCode: "txSuccess",
          pollAttempts: 1,
        }),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("observe");
    expect(result.halt?.code).toBe("OBSERVATION_HASH_MISMATCH");
    expect(prepares(fake.calls)).toHaveLength(1);
    expect(fake.calls.filter((c) => c.method === "observe")).toHaveLength(1);
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.execution).not.toBe("succeeded");
    expect(failed?.outcome).toBeUndefined();
    expect(failed?.submitOutcome).toBe("pending");
    expect(failed?.txHash).toBe(hashForStep(failed?.stepId as string));
  });

  it("prevents scheduling and mutation when a recovery observation reports a different hash", async () => {
    const fake = makeFakePort({
      observe: () =>
        Promise.resolve({
          txHash: "f".repeat(64),
          outcome: "success" as const,
          getStatus: "SUCCESS" as const,
          resultCode: "txSuccess",
          pollAttempts: 1,
        }),
    });
    const loadAttempts = vi.fn(() => Promise.resolve([pendingAttempt()]));
    const result = await executeScheduledPlan(
      makeInput({ transactionPort: fake.port, loadAttempts }),
    );
    expect(result.status).toBe("halted");
    expect(result.halt?.phase).toBe("recovery");
    expect(result.halt?.code).toBe("RECOVERY_HASH_MISMATCH");
    expect(result.halt?.txHash).toBe("e".repeat(64));
    expect(result.recoveryObservations).toEqual([]);
    expect(loadAttempts).toHaveBeenCalledTimes(1);
    expect(prepares(fake.calls)).toEqual([]);
    expect(fake.calls.filter((c) => c.method === "submit")).toEqual([]);
  });

  it("does not trust an error-carried outcome whose hash differs from the prepared transaction", async () => {
    const fake = makeFakePort({
      submit: () =>
        Promise.reject(
          new ExecutorTransactionAdapterError("TRANSITION_FAILED", "Submission outcome could not be recorded.", {
            outcome: { txHash: "f".repeat(64), outcome: "success", pollAttempts: 0 },
          }),
        ),
    });
    const result = await executeScheduledPlan(makeInput({ transactionPort: fake.port }));
    expect(result.status).toBe("halted");
    expect(result.halt?.code).toBe("TRANSITION_FAILED");
    expect(result.halt?.outcome).toBeUndefined();
    expect(result.halt?.txHash).toBe(hashForStep(prepares(fake.calls)[0] as string));
    const failed = result.stepResults.find((r) => r.execution === "failed");
    expect(failed?.outcome).toBeUndefined();
    expect(failed?.execution).not.toBe("succeeded");
  });
});
