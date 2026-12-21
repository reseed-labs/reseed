import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBumpSequenceTransaction,
  buildSetTrustlineFlagsTransaction,
  deriveAccountPublicKey,
  getExpectedPassphrase,
  signTransactionInMemory,
  type DecodedAccountEntry,
  type DecodedTrustlineEntry,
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
const TEST_ONLY_ROOT_SEED = "reseed-bump-trustline-execution-test-seed";
function pk(alias: string): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias,
  }).publicKey;
}
const PK_ADMIN = pk("admin");
const PK_HOLDER = pk("holder");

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

function accountEntry(accountId: string, overrides: Partial<DecodedAccountEntry> = {}): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "100000000",
    sequence: "10",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
    signers: [],
    ...overrides,
  };
}

function trustlineEntry(overrides: Partial<DecodedTrustlineEntry> = {}): DecodedTrustlineEntry {
  return {
    type: "trustline",
    accountId: PK_HOLDER,
    asset: { type: "issued", code: "USDC", issuer: PK_ADMIN },
    balanceStroops: "0",
    limitStroops: "1000000000",
    flags: 0,
    ...overrides,
  };
}

function fakeReader(trustline: DecodedTrustlineEntry | null): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
    getTrustlineEntry: () => Promise.resolve(trustline),
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    network: "testnet",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [
      { alias: "admin", source: "derived" },
      { alias: "holder", source: "external", publicKey: PK_HOLDER },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
    ...overrides,
  };
}

function mappingContext(
  plan: ReturnType<typeof validateAndBuildExecutionPlan>,
): ExecutionRequestMappingContext {
  return {
    network: "testnet",
    plan,
    addresses: new Map([
      ["admin", PK_ADMIN],
      ["holder", PK_HOLDER],
    ]),
    sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
  };
}

describe("bump/trustline-flags execution-request mapping (ADR-0011 T1)", () => {
  it("maps a drifted bump step to a bumpSequence request", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({ bumpSequences: [{ account: "admin", bumpTo: "42" }] }),
    );
    const report = await reconcileExecutionPlan(plan, fakeReader(null), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "bump:0");
    expect(reconciled?.action.kind).toBe("bumpSequence");

    const result = mapExecutionStepToRequests(
      reconciled as NonNullable<typeof reconciled>,
      mappingContext(plan),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("bumpSequence");
      if (request?.kind === "bumpSequence") {
        expect(request.request.bumpTo).toBe("42");
        expect(request.request.sourceAccount).toEqual({
          kind: "snapshot",
          accountId: PK_ADMIN,
          sequence: "100",
        });
      }
    }
  });

  it("maps a drifted trustline-flags step to a setTrustlineFlags request", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true, clawbackEnabled: false },
          },
        ],
      }),
    );
    const report = await reconcileExecutionPlan(plan, fakeReader(trustlineEntry()), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(reconciled?.action.kind).toBe("setTrustlineFlags");

    const result = mapExecutionStepToRequests(
      reconciled as NonNullable<typeof reconciled>,
      mappingContext(plan),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      const request = result.requests[0];
      expect(request?.kind).toBe("setTrustLineFlags");
      if (request?.kind === "setTrustLineFlags") {
        expect(request.request.trustor).toBe(PK_HOLDER);
        expect(request.request.asset).toEqual({
          type: "issued",
          code: "USDC",
          issuer: PK_ADMIN,
        });
        expect(request.request.flags).toEqual({
          authorized: true,
          clawbackEnabled: false,
        });
        expect(request.request.sourceAccount).toEqual({
          kind: "snapshot",
          accountId: PK_ADMIN,
          sequence: "100",
        });
      }
    }
  });
});

describe("bump/trustline-flags adapter preparation (ADR-0011 T1)", () => {
  function makeAdapter(
    plan: ReturnType<typeof validateAndBuildExecutionPlan>,
    reconciledSteps: Parameters<typeof createExecutorTransactionPortAdapter>[0]["reconciledSteps"],
  ) {
    return createExecutorTransactionPortAdapter({
      network: "testnet",
      plan,
      reconciledSteps,
      addresses: new Map([
        ["admin", PK_ADMIN],
        ["holder", PK_HOLDER],
      ]),
      sourceAccountSequences: new Map([[PK_ADMIN, "100"]]),
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
  }

  it("prepares a signed bumpSequence transaction matching the stellar builder+signer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const plan = validateAndBuildExecutionPlan(
      baseManifest({ bumpSequences: [{ account: "admin", bumpTo: "42" }] }),
    );
    const step = plan.steps.find((s) => s.kind === "bumpSequence");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, fakeReader(null), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "bump:0");
    const adapter = makeAdapter(plan, [reconciled as NonNullable<typeof reconciled>]);
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    expect(prepared.actionKind).toBe("bumpSequence");
    expect(prepared.operationTypes).toEqual(["bumpSequence"]);

    const built = await buildBumpSequenceTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      bumpTo: "42",
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(signed.txHash);
  });

  it("prepares a signed setTrustlineFlags transaction matching the stellar builder+signer", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:00:00.000Z"));
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlineFlags: [
          {
            issuer: "admin",
            trustor: "holder",
            asset: "usdc",
            flags: { authorized: true, clawbackEnabled: false },
          },
        ],
      }),
    );
    const step = plan.steps.find((s) => s.kind === "trustlineFlags");
    expect(step).toBeDefined();
    const report = await reconcileExecutionPlan(plan, fakeReader(trustlineEntry()), {
      rootSeed: TEST_ONLY_ROOT_SEED,
    });
    const reconciled = report.steps.find((s) => s.step.id === "trustline-flags:0");
    const adapter = makeAdapter(plan, [reconciled as NonNullable<typeof reconciled>]);
    const prepared = await adapter.prepare({
      step: step as NonNullable<typeof step>,
      allowPayments: false,
    });
    expect(prepared.actionKind).toBe("setTrustlineFlags");
    expect(prepared.operationTypes).toEqual(["setTrustLineFlags"]);

    const built = await buildSetTrustlineFlagsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: PK_ADMIN, sequence: "100" },
      trustor: PK_HOLDER,
      asset: { type: "issued", code: "USDC", issuer: PK_ADMIN },
      flags: { authorized: true, clawbackEnabled: false },
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: built.transactionXdr,
      signers: [{ kind: "derived", alias: "admin", rootSeed: TEST_ONLY_ROOT_SEED }],
    });
    vi.useRealTimers();
    expect(prepared.txHash).toBe(signed.txHash);
  });
});

describe("bump/trustline-flags ledger authorization thresholds (ADR-0011 T1)", () => {
  it("requires the low threshold for both operations", () => {
    const entry = accountEntry(PK_ADMIN, {
      thresholds: { masterWeight: 1, low: 2, medium: 0, high: 0 },
    });
    const entries = new Map([[PK_ADMIN, entry]]);
    for (const operationType of ["bumpSequence", "setTrustLineFlags"]) {
      const insufficient = evaluateLedgerAuthorization({
        transactionSourceAccountId: PK_ADMIN,
        operations: [{ operationType, sourceAccountId: PK_ADMIN }],
        entriesByAccountId: entries,
        signerPublicKeys: [PK_ADMIN],
      });
      expect(insufficient.authorized).toBe(false);

      const sufficient = evaluateLedgerAuthorization({
        transactionSourceAccountId: PK_ADMIN,
        operations: [{ operationType, sourceAccountId: PK_ADMIN }],
        entriesByAccountId: new Map([
          [PK_ADMIN, accountEntry(PK_ADMIN, { thresholds: { masterWeight: 1, low: 1, medium: 0, high: 0 } })],
        ]),
        signerPublicKeys: [PK_ADMIN],
      });
      expect(sufficient.authorized).toBe(true);
    }
  });
});

describe("dry-run bump/trustline-flags previews (ADR-0011 T1)", () => {
  it("builds unsigned previews for both operations and submits nothing", async () => {
    const dir = await mkdtemp(join(tmpdir(), "reseed-bump-dryrun-"));
    tempDirs.push(dir);
    const manifestPath = join(dir, "bump-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "admin", source: "external", publicKey: PK_ADMIN },
          { alias: "holder", source: "external", publicKey: PK_HOLDER },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
        bumpSequences: [{ account: "admin", bumpTo: "42" }],
        trustlineFlags: [
          { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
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
      getAccountEntry: (accountId: string) =>
        Promise.resolve(accountEntry(accountId)),
      getTrustlineEntry: () => Promise.resolve(trustlineEntry()),
      getContractDataEntry: () => Promise.resolve(null),
      getAccountSummary: (accountId: string) =>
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
    const bumpPreview = payload.unsignedTransactions?.find((e) => e.stepId === "bump:0");
    expect(bumpPreview?.status).toBe("built");
    expect(bumpPreview?.transactions[0]?.operationType).toBe("bumpSequence");
    const flagsPreview = payload.unsignedTransactions?.find(
      (e) => e.stepId === "trustline-flags:0",
    );
    expect(flagsPreview?.status).toBe("built");
    expect(flagsPreview?.transactions[0]?.operationType).toBe("setTrustLineFlags");
    expect(flagsPreview?.transactions[0]?.signed).toBe(false);
    expect(flagsPreview?.transactions[0]?.submitted).toBe(false);
  });
});
