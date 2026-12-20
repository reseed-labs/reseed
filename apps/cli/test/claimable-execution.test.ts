import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildCreateClaimableBalanceTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
  type SubmitSignedTransactionInput,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type ExecutionPlan,
  type ExecutorAttemptHistory,
  type LedgerClaimableBalanceObservation,
  type LedgerStateReader,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import {
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "../src/executor-evidence-store.js";
import type { ExecutorRpcClient } from "../src/executor-rpc-client.js";
import {
  createExecutorTransactionPortAdapter,
  evaluateLedgerAuthorization,
  mapExecutionStepToRequests,
  runCli,
  CLI_EXIT_CODES,
  type CliRpcClient,
  type ExecutionRequestMappingContext,
} from "../src/index.js";
import { derivePredictedClaimableBalanceIds } from "../src/seed-helpers.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-claimable-execution-test-seed";
const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "issuer",
}).publicKey;

const PREDICTED_ID = `00000000${"11".repeat(32)}`;
const HEX_ID = `00000000${"ab".repeat(32)}`;
// Builder prediction for source admin@seq100 creating {native, "5",
// [{admin, unconditional}]} (fixture pinned by the adapter observe tests).
const FIXTURE_PREDICTED_ID =
  "00000000e95e368094c6c5ed3772fd8b1af10cb5599c366aff4e5c1e0817b12a34dffa88";
const MATCH_RESULT_XDR =
  "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAAOAAAAAAAAAADpXjaAlMbF7Tdy/Ysa8Qy1WZw2av9OXB4IF7EqNN/6iAAAAAA=";
const MISMATCH_RESULT_XDR =
  "AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAAOAAAAAAAAAADpXjaAlMbF7Tdy/Ysa8Qy1WZw2av9OXB4IF7EqNN/6AAAAAAA=";

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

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
    thresholds: { masterWeight: 1, low: 0, medium: 1, high: 1 },
    signers: [],
  };
}

function escrowManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "admin", source: "external", publicKey: PK_A },
      { alias: "issuer", source: "external", publicKey: PK_B },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
    claimableBalances: [
      {
        alias: "escrow",
        asset: "usdc",
        amount: "10.5",
        claimants: [
          { destination: "admin", predicate: { type: "unconditional" } },
          {
            destination: "issuer",
            predicate: { type: "beforeRelativeTime", seconds: "60" },
          },
        ],
      },
    ],
    claimableClaims: [{ claimant: "admin", balance: "escrow" }],
    ...overrides,
  };
}

function matchingObservation(
  overrides: Partial<LedgerClaimableBalanceObservation> = {},
): LedgerClaimableBalanceObservation {
  return {
    balanceIdHex: PREDICTED_ID,
    asset: { type: "issued", code: "USDC", issuer: PK_B },
    amountStroops: "105000000",
    claimants: [
      { destination: PK_A, predicate: { type: "unconditional" } },
      { destination: PK_B, predicate: { type: "beforeRelativeTime", seconds: "60" } },
    ],
    ...overrides,
  };
}

function makeCoreReader(
  balances: ReadonlyMap<string, LedgerClaimableBalanceObservation> = new Map(),
): LedgerStateReader {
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
    getClaimableBalance: (balanceIdHex) =>
      Promise.resolve(balances.get(balanceIdHex) ?? null),
  };
}

async function reconciledClaimable(
  manifest: unknown,
  stepId: string,
  balances: ReadonlyMap<string, LedgerClaimableBalanceObservation> = new Map(),
  predicted: ReadonlyMap<string, string> = new Map([["claimable:0", PREDICTED_ID]]),
) {
  const plan = validateAndBuildExecutionPlan(manifest);
  const report = await reconcileExecutionPlan(plan, makeCoreReader(balances), {
    predictedClaimableBalanceIds: predicted,
  });
  const reconciled = report.steps.find((candidate) => candidate.step.id === stepId);
  expect(reconciled, `step ${stepId}`).toBeDefined();
  return { plan, reconciled: reconciled as NonNullable<typeof reconciled> };
}

function mappingContext(
  plan: ExecutionPlan,
  overrides: Partial<ExecutionRequestMappingContext> = {},
): ExecutionRequestMappingContext {
  return {
    network: "testnet",
    plan,
    addresses: new Map([
      ["admin", PK_A],
      ["issuer", PK_B],
    ]),
    sourceAccountSequences: new Map([[PK_A, "100"]]),
    allowPayments: true,
    fallbackSacSourceAlias: "admin",
    predictedClaimableBalanceIds: new Map([["claimable:0", PREDICTED_ID]]),
    ...overrides,
  };
}

describe("claimable balance execution-request mapping (ADR-0009 D6)", () => {
  it("maps a missing create to a createClaimableBalance request with resolved addresses", async () => {
    const { plan, reconciled } = await reconciledClaimable(escrowManifest(), "claimable:0");

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("createClaimableBalance");
      expect(request?.actionKind).toBe("createClaimableBalance");
      if (request?.kind === "createClaimableBalance") {
        expect(request.request.asset).toEqual({
          type: "issued",
          code: "USDC",
          issuer: PK_B,
        });
        expect(request.request.amount).toBeDefined();
        expect(request.request.claimants).toEqual([
          { destination: PK_A, predicate: { type: "unconditional" } },
          {
            destination: PK_B,
            predicate: { type: "beforeRelativeTime", seconds: "60" },
          },
        ]);
        expect(request.request.sourceAccount).toEqual({
          kind: "snapshot",
          accountId: PK_A,
          sequence: "100",
        });
      }
    }
  });

  it("refuses create mapping without payment opt-in", async () => {
    const { plan, reconciled } = await reconciledClaimable(escrowManifest(), "claimable:0");

    const result = mapExecutionStepToRequests(
      reconciled,
      mappingContext(plan, { allowPayments: false }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("PAYMENT_OPT_IN_REQUIRED");
    }
  });

  it("maps an actionable alias claim using the predicted BalanceID", async () => {
    const balances = new Map([[PREDICTED_ID, matchingObservation()]]);
    const { plan, reconciled } = await reconciledClaimable(
      escrowManifest(),
      "claim:0",
      balances,
    );
    expect(reconciled.action.kind).toBe("claimClaimableBalance");

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("claimClaimableBalance");
      if (request?.kind === "claimClaimableBalance") {
        expect(request.request.balanceIdHex).toBe(PREDICTED_ID);
        expect(request.request.sourceAccount).toEqual({
          kind: "snapshot",
          accountId: PK_A,
          sequence: "100",
        });
      }
    }
  });

  it("refuses alias-claim mapping without a predicted BalanceID", async () => {
    const balances = new Map([[PREDICTED_ID, matchingObservation()]]);
    const { plan, reconciled } = await reconciledClaimable(
      escrowManifest(),
      "claim:0",
      balances,
    );

    const result = mapExecutionStepToRequests(
      reconciled,
      mappingContext(plan, { predictedClaimableBalanceIds: new Map() }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INVALID_INPUT");
    }
  });

  it("maps explicit-BalanceID claims without predictions", async () => {
    const hexObservation: LedgerClaimableBalanceObservation = {
      balanceIdHex: HEX_ID,
      asset: { type: "native" },
      amountStroops: "5000000",
      claimants: [{ destination: PK_A, predicate: { type: "unconditional" } }],
    };
    const { plan, reconciled } = await reconciledClaimable(
      {
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "admin", source: "external", publicKey: PK_A },
          { alias: "issuer", source: "external", publicKey: PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        claimableClaims: [{ claimant: "admin", balance: HEX_ID }],
      },
      "claim:0",
      new Map([[HEX_ID, hexObservation]]),
      new Map(),
    );

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("claimClaimableBalance");
      if (request?.kind === "claimClaimableBalance") {
        expect(request.request.balanceIdHex).toBe(HEX_ID);
      }
    }
  });

  it("refuses to map present creates", async () => {
    const balances = new Map([[PREDICTED_ID, matchingObservation()]]);
    const { plan, reconciled } = await reconciledClaimable(
      escrowManifest(),
      "claimable:0",
      balances,
    );

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_EXECUTABLE");
    }
  });
});

describe("claimable balance adapter preparation (ADR-0009 D3/D6)", () => {
  function derivedCreateManifest(): Record<string, unknown> {
    return {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "derived" },
        { alias: "issuer", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      claimableBalances: [
        {
          asset: "native",
          amount: "5",
          claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
        },
      ],
    };
  }

  it("prepares a signed createClaimableBalance tx matching the stellar builder+signer", async () => {
    const plan = validateAndBuildExecutionPlan(derivedCreateManifest());
    const step = plan.steps.find((candidate) => candidate.kind === "claimableBalance");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(), {
      predictedClaimableBalanceIds: new Map([["claimable:0", PREDICTED_ID]]),
    });
    const reconciled = report.steps.find((candidate) => candidate.step.id === "claimable:0");
    expect(reconciled).toBeDefined();

    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_A],
        ["issuer", PK_B],
      ]),
      sourceAccountSequences: new Map([[PK_A, "100"]]),
      fallbackSacSourceAlias: "admin",
      rootSeed: TEST_ONLY_ROOT_SEED,
    });

    // Freeze the clock so the adapter build and the independent builder
    // below produce identical time bounds (and therefore identical
    // signed transaction hashes) regardless of wall-clock timing.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: true,
    });
    expect(prepared.actionKind).toBe("createClaimableBalance");
    expect(prepared.operationTypes).toEqual(["createClaimableBalance"]);
    expect(prepared.sourceAccount).toBe(PK_A);

    const built = await buildCreateClaimableBalanceTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_A, sequence: "100" },
      asset: { type: "native" },
      amount: "5",
      claimants: [{ destination: PK_A, predicate: { type: "unconditional" } }],
    });
    expect(built.predictedBalanceIdHex).toBe(FIXTURE_PREDICTED_ID);
    const signed = signTransactionInMemory({
      network: "testnet",
      allowPayments: true,
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(signed.txHash);
  });

  it("refuses preparation without payment opt-in", async () => {
    const plan = validateAndBuildExecutionPlan(derivedCreateManifest());
    const step = plan.steps.find((candidate) => candidate.kind === "claimableBalance");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(), {
      predictedClaimableBalanceIds: new Map([["claimable:0", PREDICTED_ID]]),
    });
    const reconciled = report.steps.find((candidate) => candidate.step.id === "claimable:0");

    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_A],
        ["issuer", PK_B],
      ]),
      sourceAccountSequences: new Map([[PK_A, "100"]]),
      fallbackSacSourceAlias: "admin",
      rootSeed: TEST_ONLY_ROOT_SEED,
    });

    await expect(
      adapter.prepare({
        step: step as NonNullable<typeof step>,
        allowPayments: false,
      }),
    ).rejects.toThrow(/allowPayments/);
  });
});

// --- Lifecycle observe cross-check rig (mirrors executor-transaction-adapter tests) ---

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
  readonly client: ExecutorRpcClient;
  readonly sendSignedTransaction: Mock<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >;
  readonly getTransactionStatus: Mock<
    (txHash: string) => Promise<TransactionObservationResult>
  >;
}

function makeFakeRpcClient(): FakeRpcClient {
  const sendSignedTransaction = vi.fn<
    (input: SubmitSignedTransactionInput) => Promise<TransactionExecutionResult>
  >(() => Promise.reject(new Error("send mock not configured")));
  const getTransactionStatus = vi.fn<
    (txHash: string) => Promise<TransactionObservationResult>
  >(() => Promise.reject(new Error("observe mock not configured")));
  const client = {
    config: { name: "testnet" as SupportedNetwork, passphrase: getExpectedPassphrase("testnet") },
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

describe("claimable balance observe double-anchor (ADR-0009 D5)", () => {
  async function submittedCreate(resultXdr: string) {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "derived" },
        { alias: "issuer", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      claimableBalances: [
        {
          asset: "native",
          amount: "5",
          claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
        },
      ],
    });
    const step = plan.steps.find((candidate) => candidate.kind === "claimableBalance");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(), {
      predictedClaimableBalanceIds: new Map([["claimable:0", PREDICTED_ID]]),
    });
    const reconciled = report.steps.find((candidate) => candidate.step.id === "claimable:0");
    expect(reconciled).toBeDefined();

    const memory = makeMemoryEvidenceStore();
    const fake = makeFakeRpcClient();
    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciled as NonNullable<typeof reconciled>],
      addresses: new Map([
        ["admin", PK_A],
        ["issuer", PK_B],
      ]),
      sourceAccountSequences: new Map([[PK_A, "100"]]),
      fallbackSacSourceAlias: "admin",
      rootSeed: TEST_ONLY_ROOT_SEED,
      evidenceStore: memory.store,
      rpcClient: fake.client,
      now: () => "2026-12-12T00:00:00.000Z",
    });
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: true,
    });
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
    fake.getTransactionStatus.mockResolvedValue({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash: prepared.txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      resultXdr,
      ledger: 123,
      diagnostic: "",
    });
    return { adapter, memory, prepared };
  }

  it("accepts a success whose result BalanceID matches the predicted ID", async () => {
    const { adapter, memory, prepared } = await submittedCreate(MATCH_RESULT_XDR);
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("success");
    expect(memory.getHistory().attempts[0]?.stage).toBe("success");
  });

  it("keeps the attempt ambiguous when the result BalanceID does not match", async () => {
    const { adapter, memory, prepared } = await submittedCreate(MISMATCH_RESULT_XDR);
    const observed = await adapter.observe(prepared.txHash);
    expect(observed.outcome).toBe("unknown");
    expect(memory.getHistory().attempts[0]?.stage).toBe("ambiguous");
  });
});

describe("claimable balance ledger authorization thresholds (ADR-0009 D6)", () => {
  it("requires medium threshold for creates and low threshold for claims", () => {
    const entry: DecodedAccountEntry = {
      ...accountEntry(PK_A),
      thresholds: { masterWeight: 1, low: 1, medium: 2, high: 1 },
      signers: [{ type: "ed25519", key: PK_B, weight: 1 }],
    };
    const entries = new Map([[PK_A, entry]]);

    const createMasterOnly = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "createClaimableBalance", sourceAccountId: PK_A }],
      entriesByAccountId: entries,
      signerPublicKeys: [PK_A],
    });
    expect(createMasterOnly.authorized).toBe(false);

    const claimMasterOnly = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "claimClaimableBalance", sourceAccountId: PK_A }],
      entriesByAccountId: entries,
      signerPublicKeys: [PK_A],
    });
    expect(claimMasterOnly.authorized).toBe(true);

    const createBothSigners = evaluateLedgerAuthorization({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "createClaimableBalance", sourceAccountId: PK_A }],
      entriesByAccountId: entries,
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(createBothSigners.authorized).toBe(true);
  });
});

describe("predicted BalanceID derivation and dry-run previews (ADR-0009 D5/D6)", () => {
  it("derives predicted BalanceIDs from builder-layer unsigned builds", async () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "admin", source: "external", publicKey: PK_A },
        { alias: "issuer", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      claimableBalances: [
        {
          asset: "native",
          amount: "5",
          claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
        },
      ],
    });
    const provider = {
      config: { name: "testnet" as const },
      getAccountSummary: (accountId: string) =>
        Promise.resolve({
          accountId,
          sequence: "100",
          balanceStroops: "100000000",
          numSubEntries: 0,
        }),
    };

    const predicted = await derivePredictedClaimableBalanceIds(
      plan,
      new Map([
        ["admin", PK_A],
        ["issuer", PK_B],
      ]),
      provider,
    );
    expect(predicted.get("claimable:0")).toBe(FIXTURE_PREDICTED_ID);
  });

  it("builds unsigned create/claim previews and submits nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-claimable-dryrun-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "claimable-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "admin", source: "external", publicKey: PK_A },
          { alias: "issuer", source: "external", publicKey: PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        claimableBalances: [
          {
            alias: "escrow",
            asset: "native",
            amount: "5",
            claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
          },
        ],
        claimableClaims: [{ claimant: "admin", balance: "escrow" }],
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
      getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
      getTrustlineEntry: () => Promise.resolve(null),
      getContractDataEntry: () => Promise.resolve(null),
      getClaimableBalance: () => Promise.resolve(null),
      getAccountSummary: (accountId) =>
        Promise.resolve({
          accountId,
          sequence: "100",
          balanceStroops: "100000000",
          numSubEntries: 0,
        }),
      sendSignedTransaction: sendSpy,
      getTransactionStatus: (txHash) =>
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
      [
        "apply",
        manifestPath,
        "--dry-run",
        "--rpc-url",
        "https://soroban-testnet.stellar.org",
        "--json",
      ],
      { stdout: (line) => stdoutLines.push(line), stderr: () => undefined },
      { env: {}, createRpcClient: () => fakeRpc },
    );

    expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy).not.toHaveBeenCalled();
    const payload = JSON.parse(stdoutLines.join("\n")) as {
      mode?: unknown;
      signed?: unknown;
      submitted?: unknown;
      unsignedTransactions?: {
        stepId: string;
        status: string;
        transactions: { operationType: string; signed: boolean; submitted: boolean }[];
      }[];
    };
    expect(payload.mode).toBe("dry-run");
    expect(payload.signed).toBe(false);
    expect(payload.submitted).toBe(false);
    const createPreview = payload.unsignedTransactions?.find(
      (entry) => entry.stepId === "claimable:0",
    );
    expect(createPreview?.status).toBe("built");
    expect(createPreview?.transactions[0]?.operationType).toBe("createClaimableBalance");
    const claimPreview = payload.unsignedTransactions?.find(
      (entry) => entry.stepId === "claim:0",
    );
    // The claim target entry is absent at its predicted ID, so the claim
    // reconciles present (already claimed) and has no preview transaction.
    expect(claimPreview?.status).toBeUndefined();
  });

  it("builds an unsigned claim preview when the entry is actionable", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-claimable-dryrun-claim-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "claimable-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "admin", source: "external", publicKey: PK_A },
          { alias: "issuer", source: "external", publicKey: PK_B },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        claimableBalances: [
          {
            alias: "escrow",
            asset: "native",
            amount: "5",
            claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
          },
        ],
        claimableClaims: [{ claimant: "admin", balance: "escrow" }],
      }),
      "utf8",
    );

    const existingEntry: LedgerClaimableBalanceObservation = {
      balanceIdHex: FIXTURE_PREDICTED_ID,
      asset: { type: "native" },
      amountStroops: "50000000",
      claimants: [{ destination: PK_A, predicate: { type: "unconditional" } }],
    };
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
      getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
      getTrustlineEntry: () => Promise.resolve(null),
      getContractDataEntry: () => Promise.resolve(null),
      getClaimableBalance: (balanceIdHex) =>
        Promise.resolve(balanceIdHex === FIXTURE_PREDICTED_ID ? existingEntry : null),
      getAccountSummary: (accountId) =>
        Promise.resolve({
          accountId,
          sequence: "100",
          balanceStroops: "100000000",
          numSubEntries: 0,
        }),
      sendSignedTransaction: sendSpy,
      getTransactionStatus: (txHash) =>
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
      [
        "apply",
        manifestPath,
        "--dry-run",
        "--rpc-url",
        "https://soroban-testnet.stellar.org",
        "--json",
      ],
      { stdout: (line) => stdoutLines.push(line), stderr: () => undefined },
      { env: {}, createRpcClient: () => fakeRpc },
    );

    expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy).not.toHaveBeenCalled();
    const payload = JSON.parse(stdoutLines.join("\n")) as {
      unsignedTransactions?: {
        stepId: string;
        status: string;
        transactions: { operationType: string; signed: boolean; submitted: boolean }[];
      }[];
    };
    const claimPreview = payload.unsignedTransactions?.find(
      (entry) => entry.stepId === "claim:0",
    );
    expect(claimPreview?.status).toBe("built");
    expect(claimPreview?.transactions[0]?.operationType).toBe("claimClaimableBalance");
    expect(claimPreview?.transactions[0]?.signed).toBe(false);
    expect(claimPreview?.transactions[0]?.submitted).toBe(false);
  });
});
