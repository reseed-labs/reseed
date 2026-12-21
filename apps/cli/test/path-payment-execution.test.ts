import { verifyPathAttempts } from "../src/path-payment-evidence.js";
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
} from "@reseed-labs/stellar";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type ExecutorAttemptHistory,
  type LedgerStateReader,
} from "@reseed-labs/core";
import { describe, expect, it, vi } from "vitest";
import {
  createExecutorTransactionPortAdapter,
  deriveNonPaymentAttemptIdentity,
} from "../src/executor-transaction-adapter.js";
import { evaluateLedgerAuthorization } from "../src/ledger-authorization.js";
import {
  mapExecutionStepToRequests,
  type ExecutionRequestMappingContext,
} from "../src/execution-requests.js";
import { runCli, CLI_EXIT_CODES, type CliRpcClient } from "../src/index.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
      allowPayments: true,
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
      allowPayments: true,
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

describe("path payment dry-run previews (ADR-0011 T2 review)", () => {
  it("previews both variants with resolved assets, amounts, and ordered paths while never claiming settlement", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-path-dryrun-"));
    try {
      const manifestPath = join(dir, "path-manifest.json");
      await writeFile(
        manifestPath,
        JSON.stringify({
          version: 1,
          network: "testnet",
          accounts: [
            { alias: "sender", source: "external", publicKey: PK_SENDER },
            { alias: "receiver", source: "external", publicKey: PK_RECEIVER },
          ],
          assets: [
            { alias: "usdc", code: "USDC", issuer: "sender" },
            { alias: "eur", code: "EUR", issuer: "sender" },
          ],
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
              path: ["eur"],
            },
            {
              type: "strictReceive",
              from: "sender",
              to: "receiver",
              sendAsset: "usdc",
              sendMax: "20",
              destAsset: "native",
              destAmount: "5",
              path: ["eur", "usdc"],
            },
          ],
        }),
        "utf8",
      );

      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const fakeRpc: CliRpcClient = {
        config: { name: "testnet", rpcUrl: "https://soroban-testnet.stellar.org" },
        getNetwork: () =>
          Promise.resolve({
            network: "testnet" as const,
            passphrase: getExpectedPassphrase("testnet"),
            protocolVersion: "23",
          }),
        getHealth: () =>
          Promise.resolve({
            status: "healthy",
            latestLedger: 1200,
            oldestLedger: 100,
            ledgerRetentionWindow: 120960,
          }),
        getLatestLedger: () =>
          Promise.resolve({
            id: "ledger-1200",
            sequence: 1200,
            protocolVersion: "23",
            closeTime: "1700001000",
          }),
        getAccountEntry: (accountId: string) => Promise.resolve(accountEntry(accountId)),
        getTrustlineEntry: () => Promise.resolve(null),
        getContractDataEntry: () => Promise.resolve(null),
        getAccountSummary: (accountId: string) =>
          Promise.resolve({
            accountId,
            sequence: "100",
            balanceStroops: "100000000",
            numSubEntries: 0,
          }),
        sendSignedTransaction: sendSpy,
        getTransactionStatus: (txHash: string) =>
          Promise.resolve({
            outcome: "success" as const,
            ambiguous: false,
            network: "testnet" as const,
            txHash,
            getStatus: "SUCCESS" as const,
            resultCode: "txSuccess",
            ledger: 1200,
            diagnostic: "",
          }),
      };

      const stdoutLines: string[] = [];
      const exit = await runCli(
        ["apply", manifestPath, "--dry-run", "--rpc-url", "https://soroban-testnet.stellar.org", "--json"],
        { stdout: (line) => stdoutLines.push(line), stderr: () => undefined },
        { env: {}, createRpcClient: () => fakeRpc },
      );

      expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(sendSpy).not.toHaveBeenCalled();
      const payload = JSON.parse(stdoutLines.join("\n")) as {
        signed?: boolean;
        submitted?: boolean;
        unsignedTransactions?: {
          stepId: string;
          actionKind: string;
          status: string;
          transactions: { signed: boolean; submitted: boolean }[];
          pathPaymentPreview?: Record<string, unknown>;
        }[];
      };
      expect(payload.signed).toBe(false);
      expect(payload.submitted).toBe(false);

      const sendPreview = payload.unsignedTransactions?.find((e) => e.stepId === "path-payment:0");
      expect(sendPreview?.status).toBe("built");
      expect(sendPreview?.actionKind).toBe("pathPayment");
      expect(sendPreview?.transactions[0]).toMatchObject({ signed: false, submitted: false });
      expect(sendPreview?.pathPaymentPreview).toEqual({
        type: "strictSend",
        from: "sender",
        to: "receiver",
        sendAsset: "native",
        destAsset: `USDC:${PK_SENDER}`,
        path: [`EUR:${PK_SENDER}`],
        sendAmount: "10",
        destMin: "1",
      });

      const receivePreview = payload.unsignedTransactions?.find(
        (e) => e.stepId === "path-payment:1",
      );
      expect(receivePreview?.status).toBe("built");
      // Explicit path preserved in original order (never reordered).
      expect(receivePreview?.pathPaymentPreview).toEqual({
        type: "strictReceive",
        from: "sender",
        to: "receiver",
        sendAsset: `USDC:${PK_SENDER}`,
        destAsset: "native",
        path: [`EUR:${PK_SENDER}`, `USDC:${PK_SENDER}`],
        sendMax: "20",
        destAmount: "5",
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("path-sensitive attempt fingerprints (ADR-0011 T1 review)", () => {
  async function mappedRequest(sendPath: string[] | undefined, type: "strictSend" | "strictReceive") {
    const plan = validateAndBuildExecutionPlan(manifest());
    const report = await reconcileExecutionPlan(plan, fakeReader());
    const stepId = type === "strictSend" ? "path-payment:0" : "path-payment:1";
    const reconciled = report.steps.find((s) => s.step.id === stepId);
    expect(reconciled).toBeDefined();
    const result = mapExecutionStepToRequests(reconciled as NonNullable<typeof reconciled>, {
      ...mappingContext(plan, true),
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error("expected mapping success");
    }
    const request = result.requests[0];
    if (request === undefined) {
      throw new Error("expected a request");
    }
    const withPath = {
      ...request,
      request: {
        ...request.request,
        ...(sendPath !== undefined ? { path: sendPath.map((code) => ({ type: "issued" as const, code, issuer: PK_SENDER })) } : {}),
      },
    } as typeof request;
    return { plan, step: (reconciled as NonNullable<typeof reconciled>).step, request: withPath };
  }

  function fingerprint(
    step: Parameters<typeof deriveNonPaymentAttemptIdentity>[0]["step"],
    request: Parameters<typeof deriveNonPaymentAttemptIdentity>[0]["request"],
  ): string {
    return deriveNonPaymentAttemptIdentity({
      network: "testnet",
      step,
      request,
      built: { sourceAccount: PK_SENDER },
    }).payloadFingerprint;
  }

  it("strict-send with one intermediate asset (case 1) and strict-receive with one (case 2) map their paths", async () => {
    const send = await mappedRequest(["EUR"], "strictSend");
    const sendReq = send.request;
    if (sendReq.kind !== "pathPaymentStrictSend") throw new Error("expected strict send");
    expect(sendReq.request.path).toEqual([{ type: "issued", code: "EUR", issuer: PK_SENDER }]);

    const receive = await mappedRequest(["EUR"], "strictReceive");
    const receiveReq = receive.request;
    if (receiveReq.kind !== "pathPaymentStrictReceive") throw new Error("expected strict receive");
    expect(receiveReq.request.path).toEqual([{ type: "issued", code: "EUR", issuer: PK_SENDER }]);
  });

  it("changing only the path (case 3) or reordering it (case 4) changes the fingerprint", async () => {
    const none = await mappedRequest(undefined, "strictSend");
    const one = await mappedRequest(["EUR"], "strictSend");
    const other = await mappedRequest(["USDC"], "strictSend");

    const fpNone = fingerprint(none.step, none.request);
    const fpOne = fingerprint(one.step, one.request);
    const fpOther = fingerprint(other.step, other.request);
    expect(fpOne).not.toBe(fpNone);
    expect(fpOther).not.toBe(fpOne);

    const orderA = await mappedRequest(["EUR", "USDC"], "strictReceive");
    const orderB = await mappedRequest(["USDC", "EUR"], "strictReceive");
    expect(fingerprint(orderB.step, orderB.request)).not.toBe(
      fingerprint(orderA.step, orderA.request),
    );
  });

  it("empty path remains supported (case 5) and fingerprints include all economic parameters (case 6)", async () => {
    const empty = await mappedRequest([], "strictSend");
    const withPath = await mappedRequest(["EUR"], "strictSend");
    expect(fingerprint(empty.step, empty.request)).not.toBe(
      fingerprint(withPath.step, withPath.request),
    );

    const base = await mappedRequest(undefined, "strictSend");
    const baseReq = base.request;
    if (baseReq.kind !== "pathPaymentStrictSend") throw new Error("expected strict send");
    const changedAmount = {
      ...baseReq,
      request: { ...baseReq.request, sendAmount: "11" },
    } as typeof baseReq;
    expect(fingerprint(base.step, changedAmount)).not.toBe(
      fingerprint(base.step, baseReq),
    );

    // Path reordering also affects the fingerprint even when the multiset matches.
    const reordered = {
      ...baseReq,
      request: {
        ...baseReq.request,
        path: [
          { type: "issued" as const, code: "EUR", issuer: PK_SENDER },
          { type: "issued" as const, code: "USDC", issuer: PK_SENDER },
        ],
      },
    } as typeof baseReq;
    const reorderedSwapped = {
      ...baseReq,
      request: {
        ...baseReq.request,
        path: [
          { type: "issued" as const, code: "USDC", issuer: PK_SENDER },
          { type: "issued" as const, code: "EUR", issuer: PK_SENDER },
        ],
      },
    } as typeof baseReq;
    expect(fingerprint(base.step, reordered)).not.toBe(
      fingerprint(base.step, reorderedSwapped),
    );
  });
});

describe("path payment settlement", () => {
  it("blocks ambiguous, changed and duplicated history before asking RPC for settlement", async () => {
    const { plan, sendStep, receiveStep } = await reconciledPathSteps();
    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpc();
    const adapter = makeAdapter(plan, [sendStep], { evidenceStore: memory.store, rpcClient: fake.client });
    const prepared = await adapter.prepare({ step: sendStep.step, allowPayments: true });
    fake.sendSignedTransaction.mockResolvedValue({
      outcome: "pending", ambiguous: true, resubmissionProhibited: true, network: "testnet",
      txHash: prepared.txHash, sourceAccount: prepared.sourceAccount,
      transactionSequence: prepared.transactionSequence, operationCount: 1,
      sendAttempts: 1, pollAttempts: 0, sendStatus: "PENDING", diagnostic: "",
    });
    await adapter.submit({ prepared, allowPayments: true });
    const prior = memory.getHistory().attempts[0];
    if (!prior) throw new Error("Missing test attempt");
    const confirmed = { ...prior, stage: "success", outcome: "success", resultCode: "txSuccess", getStatus: "SUCCESS" } as const;
    const check = (history: ExecutorAttemptHistory["attempts"]) =>
      verifyPathAttempts(plan, [sendStep, receiveStep], addresses, history, fake.client);
    expect(await check([])).toEqual([
      { stepId: sendStep.step.id, discharged: false }, { stepId: receiveStep.step.id, discharged: false },
    ]);
    for (const invalid of [[prior], [confirmed, confirmed], [{ ...confirmed, stepId: "path-payment:2" }],
      [{ ...confirmed, payloadFingerprint: "0".repeat(64) }], [{ ...confirmed, logicalIntentId: "1".repeat(64) }],
      [{ ...confirmed, occurrenceId: "2".repeat(64) }], [{ ...confirmed, sourceAccount: PK_RECEIVER }],
      [{ ...confirmed, transactionSequence: "0" }]]) {
      await expect(check(invalid)).rejects.toThrow(/history/);
    }
    expect(fake.getTransactionStatus).not.toHaveBeenCalled();

    // Even a success status with the correct hash needs the actual XDR proof.
    fake.getTransactionStatus.mockResolvedValue({
      network: "testnet", txHash: confirmed.txHash, outcome: "success", ambiguous: false,
      getStatus: "SUCCESS", resultCode: "txSuccess", diagnostic: "",
    });
    await expect(check([confirmed])).rejects.toThrow(/settlement evidence/);
    expect(fake.getTransactionStatus).toHaveBeenCalledWith(confirmed.txHash);
    expect(fake.sendSignedTransaction).toHaveBeenCalledTimes(1);
  });
});
