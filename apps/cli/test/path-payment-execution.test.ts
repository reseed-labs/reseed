import {
  buildPathPaymentStrictReceiveTransaction,
  buildPathPaymentStrictSendTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
  type SubmitSignedTransactionInput,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed/stellar";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type ExecutorAttemptHistory,
  type LedgerStateReader,
} from "@reseed/core";
import { describe, expect, it, vi } from "vitest";
import { createExecutorTransactionPortAdapter } from "../src/executor-transaction-adapter.js";
import { evaluateLedgerAuthorization } from "../src/ledger-authorization.js";
import {
  mapExecutionStepToRequests,
  type ExecutionRequestMappingContext,
} from "../src/execution-requests.js";
import type { ExecutorRpcClient } from "../src/executor-rpc-client.js";
import {
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-path-payment-execution-test-seed";
function pk(alias: string): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias,
  }).publicKey;
}
const PK_SENDER = pk("sender");
const PK_RECEIVER = pk("receiver");

function accountEntry(accountId: string): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "100000000",
    sequence: "100",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
    signers: [],
  };
}

function fakeReader(): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function manifest(): Record<string, unknown> {
  return {
    version: 1,
    network: "testnet",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [
      { alias: "sender", source: "derived" },
      { alias: "receiver", source: "derived" },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "sender" }],
    trustlines: [{ account: "receiver", asset: "usdc" }],
    pathPayments: [
      {
        type: "strictSend",
        from: "sender",
        to: "receiver",
        sendAsset: "native",
        sendAmount: "10",
        destAsset: "usdc",
        destMin: "1",
      },
      {
        type: "strictReceive",
        from: "sender",
        to: "receiver",
        sendAsset: "usdc",
        sendMax: "20",
        destAsset: "native",
        destAmount: "5",
      },
    ],
  };
}

const addresses = new Map<string, string>([
  ["sender", PK_SENDER],
  ["receiver", PK_RECEIVER],
]);

function mappingContext(
  plan: ReturnType<typeof validateAndBuildExecutionPlan>,
  allowPayments: boolean,
): ExecutionRequestMappingContext {
  return {
    network: "testnet",
    plan,
    addresses,
    sourceAccountSequences: new Map([[PK_SENDER, "100"]]),
    allowPayments,
  };
}

async function reconciledPathSteps() {
  const plan = validateAndBuildExecutionPlan(manifest());
  const report = await reconcileExecutionPlan(plan, fakeReader());
  const sendStep = report.steps.find((s) => s.step.id === "path-payment:0");
  const receiveStep = report.steps.find((s) => s.step.id === "path-payment:1");
  expect(sendStep?.status).toBe("unknown");
  expect(receiveStep?.status).toBe("unknown");
  return {
    plan,
    sendStep: sendStep as NonNullable<typeof sendStep>,
    receiveStep: receiveStep as NonNullable<typeof receiveStep>,
  };
}

describe("path payment execution-request mapping (ADR-0011 T2)", () => {
  it("maps both variants to single requests with resolved assets and path", async () => {
    const { plan, sendStep, receiveStep } = await reconciledPathSteps();

    const sendResult = mapExecutionStepToRequests(sendStep, mappingContext(plan, true));
    expect(sendResult.ok).toBe(true);
    if (sendResult.ok) {
      const request = sendResult.requests[0];
      expect(request?.kind).toBe("pathPaymentStrictSend");
      if (request?.kind === "pathPaymentStrictSend") {
        expect(request.request.destination).toBe(PK_RECEIVER);
        expect(request.request.sendAsset).toEqual({ type: "native" });
        expect(request.request.destAsset).toEqual({
          type: "issued",
          code: "USDC",
          issuer: PK_SENDER,
        });
        expect(request.request.path).toBeUndefined();
      }
    }

    const receiveResult = mapExecutionStepToRequests(
      receiveStep,
      mappingContext(plan, true),
    );
    expect(receiveResult.ok).toBe(true);
    if (receiveResult.ok) {
      expect(receiveResult.requests[0]?.kind).toBe("pathPaymentStrictReceive");
    }
  });

  it("refuses mapping without explicit payment opt-in", async () => {
    const { plan, sendStep } = await reconciledPathSteps();
    const result = mapExecutionStepToRequests(sendStep, mappingContext(plan, false));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAYMENT_OPT_IN_REQUIRED");
    }
  });
});

function makeAdapter(
  plan: ReturnType<typeof validateAndBuildExecutionPlan>,
  reconciledSteps: Parameters<typeof createExecutorTransactionPortAdapter>[0]["reconciledSteps"],
  extra: Partial<Parameters<typeof createExecutorTransactionPortAdapter>[0]> = {},
) {
  return createExecutorTransactionPortAdapter({
    ...extra,
    network: "testnet",
    plan,
    reconciledSteps,
    addresses,
    sourceAccountSequences: new Map([[PK_SENDER, "100"]]),
    rootSeed: TEST_ONLY_ROOT_SEED,
  });
}

describe("path payment adapter preparation (ADR-0011 T2)", () => {
  it("prepares strict-send and strict-receive transactions matching independent builds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const { plan, sendStep, receiveStep } = await reconciledPathSteps();

    const sendAdapter = makeAdapter(plan, [sendStep]);
    const preparedSend = await sendAdapter.prepare({
      step: sendStep.step,
      allowPayments: true,
    });
    expect(preparedSend.operationTypes).toEqual(["pathPaymentStrictSend"]);
    const builtSend = await buildPathPaymentStrictSendTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_SENDER, sequence: "100" },
      sendAsset: { type: "native" },
      sendAmount: "10",
      destination: PK_RECEIVER,
      destAsset: { type: "issued", code: "USDC", issuer: PK_SENDER },
      destMin: "1",
    });
    const signedSend = signTransactionInMemory({
      network: "testnet",
      transactionXdr: builtSend.transactionXdr,
      signers: [{ kind: "derived", alias: "sender", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    expect(preparedSend.txHash).toBe(signedSend.txHash);

    const receiveAdapter = makeAdapter(plan, [receiveStep]);
    const preparedReceive = await receiveAdapter.prepare({
      step: receiveStep.step,
      allowPayments: true,
    });
    expect(preparedReceive.operationTypes).toEqual(["pathPaymentStrictReceive"]);
    const builtReceive = await buildPathPaymentStrictReceiveTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_SENDER, sequence: "100" },
      sendAsset: { type: "issued", code: "USDC", issuer: PK_SENDER },
      sendMax: "20",
      destination: PK_RECEIVER,
      destAsset: { type: "native" },
      destAmount: "5",
    });
    const signedReceive = signTransactionInMemory({
      network: "testnet",
      transactionXdr: builtReceive.transactionXdr,
      signers: [{ kind: "derived", alias: "sender", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(preparedReceive.txHash).toBe(signedReceive.txHash);
  });
});

describe("path payment ledger authorization (ADR-0011 T2)", () => {
  it("requires the medium threshold for both variants", () => {
    const entries = new Map([
      [PK_SENDER, accountEntry(PK_SENDER)],
    ]);
    for (const operationType of ["pathPaymentStrictSend", "pathPaymentStrictReceive"]) {
      const strict = evaluateLedgerAuthorization({
        transactionSourceAccountId: PK_SENDER,
        operations: [{ operationType, sourceAccountId: PK_SENDER }],
        entriesByAccountId: new Map([
          [
            PK_SENDER,
            { ...accountEntry(PK_SENDER), thresholds: { masterWeight: 1, low: 0, medium: 2, high: 0 } },
          ],
        ]),
        signerPublicKeys: [PK_SENDER],
      });
      expect(strict.authorized).toBe(false);

      const sufficient = evaluateLedgerAuthorization({
        transactionSourceAccountId: PK_SENDER,
        operations: [{ operationType, sourceAccountId: PK_SENDER }],
        entriesByAccountId: new Map([
          [
            PK_SENDER,
            { ...accountEntry(PK_SENDER), thresholds: { masterWeight: 1, low: 0, medium: 1, high: 0 } },
          ],
        ]),
        signerPublicKeys: [PK_SENDER],
      });
      expect(sufficient.authorized).toBe(true);
    }
    expect(entries.size).toBe(1);
  });
});

// --- Submit rig (mirrors claimable-execution.test.ts) ---

interface FakeRpc {
  readonly client: ExecutorRpcClient;
  readonly sendSignedTransaction: ReturnType<
    typeof vi.fn<(input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>>
  >;
  readonly getTransactionStatus: ReturnType<
    typeof vi.fn<(txHash: string) => Promise<TransactionObservationResult>>
  >;
}

function makeFakeRpc(): FakeRpc {
  const sendSignedTransaction = vi.fn<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >(() => Promise.reject(new Error("send mock not configured")));
  const getTransactionStatus = vi.fn<
    (txHash: string) => Promise<TransactionObservationResult>
  >(() => Promise.reject(new Error("observe mock not configured")));
  const client = {
    config: { name: "testnet" as const, passphrase: getExpectedPassphrase("testnet") },
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "20",
      }),
    getAccountEntry: (accountId: string) => Promise.resolve(accountEntry(accountId)),
    sendSignedTransaction,
    getTransactionStatus,
  } as unknown as ExecutorRpcClient;
  return { client, sendSignedTransaction, getTransactionStatus };
}

function makeMemoryEvidenceStore(): {
  readonly store: ExecutorEvidenceStore;
  readonly getHistory: () => ExecutorAttemptHistory;
} {
  let history: ExecutorAttemptHistory = {
    version: 1,
    network: "testnet",
    networkPassphrase: getExpectedPassphrase("testnet"),
    attempts: [],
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

describe("path payment submission opt-in (ADR-0011 T2)", () => {
  it("blocks submission without allowPayments and sends with it", async () => {
    const { plan, sendStep } = await reconciledPathSteps();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpc();
    const adapter = makeAdapter(plan, [sendStep], {
      evidenceStore: memory.store,
      rpcClient: fake.client,
      now: () => "2026-12-12T00:00:00.000Z",
    });
    const prepared = await adapter.prepare({ step: sendStep.step, allowPayments: true });

    await expect(adapter.submit({ prepared, allowPayments: false })).rejects.toThrow(
      /allowPayments/,
    );
    expect(fake.sendSignedTransaction).not.toHaveBeenCalled();

    fake.sendSignedTransaction.mockResolvedValue({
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
    });
    await adapter.submit({ prepared, allowPayments: true });
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
    expect(memory.getHistory().attempts).toHaveLength(1);
  });
});
