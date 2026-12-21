import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildManageDataTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
} from "@reseed-labs/stellar";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  type LedgerStateReader,
} from "@reseed-labs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createExecutorTransactionPortAdapter,
  evaluateLedgerAuthorization,
  mapExecutionStepToRequests,
  runCli,
  CLI_EXIT_CODES,
  type CliRpcClient,
  type ExecutionRequestMappingContext,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-data-entry-execution-test-seed";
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

const tempDirs: string[] = [];

afterEach(async () => {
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

function manifestWith(entries: readonly unknown[]): unknown {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "admin", source: "external", publicKey: PK_A },
      { alias: "issuer", source: "external", publicKey: PK_B },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
    dataEntries: entries,
  };
}

function observed(value: string) {
  return {
    accountId: PK_A,
    name: "config",
    valueBase64: Buffer.from(value, "utf8").toString("base64"),
  };
}

function makeCoreReader(dataValue: string | null): LedgerStateReader {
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
    getDataEntry: (_accountId, name) =>
      Promise.resolve(
        dataValue === null ? null : { ...observed(dataValue), name },
      ),
  };
}

async function reconciledDataStep(
  entries: readonly unknown[],
  dataValue: string | null,
): Promise<{
  readonly plan: ReturnType<typeof validateAndBuildExecutionPlan>;
  readonly step: Extract<
    ReturnType<typeof validateAndBuildExecutionPlan>["steps"][number],
    { kind: "dataEntry" }
  >;
  readonly reconciled: Awaited<ReturnType<typeof reconcileExecutionPlan>>["steps"][number];
}> {
  const plan = validateAndBuildExecutionPlan(manifestWith(entries));
  const report = await reconcileExecutionPlan(plan, makeCoreReader(dataValue));
  const step = plan.steps.find(
    (candidate): candidate is Extract<typeof candidate, { kind: "dataEntry" }> =>
      candidate.kind === "dataEntry",
  );
  const reconciled = report.steps.find((candidate) => candidate.step.id === "data:0");
  expect(step).toBeDefined();
  expect(reconciled).toBeDefined();
  return {
    plan,
    step: step as Extract<
      ReturnType<typeof validateAndBuildExecutionPlan>["steps"][number],
      { kind: "dataEntry" }
    >,
    reconciled: reconciled as NonNullable<typeof reconciled>,
  };
}

function mappingContext(
  plan: ReturnType<typeof validateAndBuildExecutionPlan>,
): ExecutionRequestMappingContext {
  return {
    network: "testnet",
    plan,
    addresses: new Map([
      ["admin", PK_A],
      ["issuer", PK_B],
    ]),
    sourceAccountSequences: new Map([[PK_A, "100"]]),
  };
}

describe("data entry execution-request mapping (ADR-0008 D6)", () => {
  it("maps a missing set-desire to a manageData create request with byte-exact value encoding", async () => {
    const { plan, reconciled } = await reconciledDataStep(
      [{ account: "admin", name: "config", value: "héllo" }],
      null,
    );

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.requests).toHaveLength(1);
      const request = result.requests[0];
      expect(request?.kind).toBe("manageData");
      expect(request?.actionKind).toBe("create");
      if (request?.kind === "manageData") {
        expect(request.request.name).toBe("config");
        expect(request.request.valueBase64).toBe(
          Buffer.from("héllo", "utf8").toString("base64"),
        );
        expect(request.request.sourceAccount).toEqual({
          kind: "snapshot",
          accountId: PK_A,
          sequence: "100",
        });
      }
    }
  });

  it("maps a delete-desire to a manageData delete request with null value", async () => {
    const { plan, reconciled } = await reconciledDataStep(
      [{ account: "admin", name: "config", value: null }],
      "on",
    );

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("manageData");
      expect(request?.actionKind).toBe("delete");
      if (request?.kind === "manageData") {
        expect(request.request.valueBase64).toBeNull();
      }
    }
  });

  it("refuses to map present data steps", async () => {
    const { plan, reconciled } = await reconciledDataStep(
      [{ account: "admin", name: "config", value: "on" }],
      "on",
    );

    const result = mapExecutionStepToRequests(reconciled, mappingContext(plan));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_EXECUTABLE");
    }
  });
});

describe("data entry adapter preparation (ADR-0008 D6)", () => {
  it("prepares a signed manageData transaction matching the stellar builder+signer", async () => {
    // Derived source account so the adapter can establish the signer from
    // the injected root seed (external accounts are never signable).
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "derived" },
        { alias: "issuer", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      dataEntries: [{ account: "admin", name: "config", value: "on" }],
    });
    const step = plan.steps.find(
      (candidate): candidate is Extract<typeof candidate, { kind: "dataEntry" }> =>
        candidate.kind === "dataEntry",
    );
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, makeCoreReader(null), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((candidate) => candidate.step.id === "data:0");
    expect(reconciled).toBeDefined();
    const dataStep = step as Extract<
      ReturnType<typeof validateAndBuildExecutionPlan>["steps"][number],
      { kind: "dataEntry" }
    >;
    const reconciledStep = reconciled as NonNullable<typeof reconciled>;

    const adapter = createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps: [reconciledStep],
      addresses: new Map([
        ["admin", PK_A],
        ["issuer", PK_B],
      ]),
      sourceAccountSequences: new Map([[PK_A, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
    });

    // Freeze wall-clock time so the adapter-built and independently built
    // transactions share identical time bounds (hashes are time-sensitive).
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    let prepared: Awaited<ReturnType<typeof adapter.prepare>>;
    let signed: ReturnType<typeof signTransactionInMemory>;
    try {
      prepared = await adapter.prepare({ step: dataStep, allowPayments: false });
    expect(prepared.actionKind).toBe("create");
    expect(prepared.operationTypes).toEqual(["manageData"]);
    expect(prepared.sourceAccount).toBe(PK_A);

    const built = await buildManageDataTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_A, sequence: "100" },
      name: "config",
      valueBase64: Buffer.from("on", "utf8").toString("base64"),
    });
    signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    expect(prepared.txHash).toBe(signed.txHash);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

describe("manageData ledger authorization threshold", () => {
  it("requires the medium threshold for manageData operations", () => {
    const entry: DecodedAccountEntry = {
      ...accountEntry(PK_A),
      thresholds: { masterWeight: 1, low: 0, medium: 2, high: 1 },
      signers: [{ type: "ed25519", key: PK_B, weight: 2 }],
    };
    const base = {
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "manageData", sourceAccountId: PK_A }],
      entriesByAccountId: new Map([[PK_A, entry]]),
    };

    // Master alone (weight 1) satisfies high (1) and low (0) but not medium (2).
    const insufficient = evaluateLedgerAuthorization({
      ...base,
      signerPublicKeys: [PK_A],
    });
    expect(insufficient.authorized).toBe(false);
    if (!insufficient.authorized) {
      expect(insufficient.reason).toBe("INSUFFICIENT_WEIGHT");
    }

    const authorized = evaluateLedgerAuthorization({
      ...base,
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(authorized.authorized).toBe(true);
  });
});

describe("CLI dry-run data entry preview", () => {
  it("builds an unsigned manageData preview and submits nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-data-dryrun-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "data-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify(
        manifestWith([{ account: "admin", name: "config", value: "on" }]),
      ),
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
      getDataEntry: () => Promise.resolve(null),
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
      [ "apply", manifestPath, "--dry-run", "--rpc-url", "https://soroban-testnet.stellar.org", "--json" ],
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
    const preview = payload.unsignedTransactions?.find((entry) => entry.stepId === "data:0");
    expect(preview?.status).toBe("built");
    expect(preview?.transactions[0]?.operationType).toBe("manageData");
    expect(preview?.transactions[0]?.signed).toBe(false);
    expect(preview?.transactions[0]?.submitted).toBe(false);
  });
});
