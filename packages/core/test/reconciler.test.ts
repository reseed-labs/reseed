import {
  MainnetRefusedError,
  NetworkMismatchError,
  STELLAR_ACCOUNT_FLAGS,
  deriveAccountPublicKey,
  deriveSacId,
  getExpectedPassphrase,
  type DecodedAccountEntry,
  type DecodedContractDataEntry,
  type DecodedTrustlineEntry,
} from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import {
  accountNodeId,
  accountOptionsNodeId,
  assetNodeId,
  paymentNodeId,
  reconcileExecutionPlan,
  sacNodeId,
  trustlineNodeId,
  validateAndBuildExecutionPlan,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only root seed vector and fake secret (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";
const TEST_ONLY_FAKE_SECRET = `S${"B".repeat(55)}`;

// Known Stellar StrKey vectors matching sha256Hash("aa...a") and preAuthTx("bb...b").
const TEST_ONLY_SHA256_STRKEY = "XCVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKVKV6IF";
const TEST_ONLY_PREAUTH_STRKEY = "TC53XO53XO53XO53XO53XO53XO53XO53XO53XO53XO53XO53XO53WJUV";
const TEST_ONLY_SIGNED_PAYLOAD =
  "PDCXGR75VMRZBKBQ44J6W7KWYTQ2OD2JHH2QZ3OACCYXUJFCFL7PIAAAAACWQZLMNRXQAAAA2D3Q";

const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");

function buildTestnetDeployer(): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias: "deployer",
  }).publicKey;
}

function buildTestnetIssuer(): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias: "issuer",
  }).publicKey;
}

function buildTestnetCosigner(): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias: "cosigner",
  }).publicKey;
}

function createFakeReader(overrides: Partial<LedgerStateReader> = {}): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet",
        passphrase: TESTNET_PASSPHRASE,
        protocolVersion: "23",
      }),
    getHealth: () =>
      Promise.resolve({
        status: "healthy",
        latestLedger: 500,
        oldestLedger: 1,
        ledgerRetentionWindow: 120960,
      }),
    getLatestLedger: () =>
      Promise.resolve({
        id: "ledger-hash-500",
        sequence: 500,
        protocolVersion: "23",
        closeTime: "1700001000",
      }),
    getAccountEntry: () => Promise.resolve(null),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
    ...overrides,
  };
}

describe("packages/core Ledger-as-Truth reconciler", () => {
  it("classifies already-satisfied non-payment resources as present while marking all unverifiable payments unknown with zero payment actions", async () => {
    const deployerPk = buildTestnetDeployer();
    const issuerPk = buildTestnetIssuer();
    const cosignerPk = buildTestnetCosigner();
    const nativeSacId = deriveSacId({
      network: "testnet",
      asset: { type: "native" },
    }).contractId;
    const usdcSacId = deriveSacId({
      network: "testnet",
      asset: { type: "issued", code: "USDC", issuer: issuerPk },
    }).contractId;

    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
      accounts: [
        {
          alias: "deployer",
          source: "derived",
          funding: { method: "friendbot" },
        },
        {
          alias: "issuer",
          source: "derived",
          funding: { method: "createAccount", from: "deployer", startingBalance: "25" },
          options: {
            setFlags: ["required", "revocable"],
            clearFlags: ["clawbackEnabled"],
            thresholds: { masterWeight: 10, low: 1, medium: 5, high: 8 },
            homeDomain: "reseed.example",
            signers: [
              { type: "account", alias: "cosigner", weight: 2 },
              { type: "sha256Hash", hashHex: "a".repeat(64), weight: 4 },
              { type: "preAuthTx", hashHex: "b".repeat(64), weight: 5 },
              { type: "signedPayload", payloadStrKey: TEST_ONLY_SIGNED_PAYLOAD, weight: 6 },
            ],
          },
        },
        {
          alias: "cosigner",
          source: "external",
          publicKey: cosignerPk,
        },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [
        { account: "deployer", asset: "usdc", limit: "1000.5" },
        { account: "cosigner", asset: "usdc", limit: "0" }, // desired absent
      ],
      payments: [
        { from: "issuer", to: "deployer", asset: "usdc", amount: "200" },
        { from: "issuer", to: "deployer", asset: "usdc", amount: "50" },
      ],
      sacs: [
        { asset: "native", source: "deployer" },
        { asset: "usdc", source: "deployer" },
      ],
    });

    const accounts = new Map<string, DecodedAccountEntry>([
      [
        deployerPk,
        {
          type: "account",
          accountId: deployerPk,
          balanceStroops: "99000000000",
          sequence: "100",
          numSubEntries: 1,
          inflationDest: null,
          flags: 0,
          homeDomain: "",
          thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
          signers: [],
        },
      ],
      [
        issuerPk,
        {
          type: "account",
          accountId: issuerPk,
          balanceStroops: "240000000",
          sequence: "200",
          numSubEntries: 4,
          inflationDest: null,
          flags: STELLAR_ACCOUNT_FLAGS.required | STELLAR_ACCOUNT_FLAGS.revocable,
          homeDomain: "reseed.example",
          thresholds: { masterWeight: 10, low: 1, medium: 5, high: 8 },
          signers: [
            { type: "ed25519", key: cosignerPk, weight: 2 },
            { type: "sha256Hash", key: TEST_ONLY_SHA256_STRKEY, weight: 4 },
            { type: "preAuthTx", key: TEST_ONLY_PREAUTH_STRKEY, weight: 5 },
            { type: "signedPayload", key: TEST_ONLY_SIGNED_PAYLOAD, weight: 6 },
          ],
        },
      ],
      [
        cosignerPk,
        {
          type: "account",
          accountId: cosignerPk,
          balanceStroops: "50000000",
          sequence: "50",
          numSubEntries: 0,
          inflationDest: null,
          flags: 0,
          homeDomain: "",
          thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
          signers: [],
        },
      ],
    ]);

    const trustlines = new Map<string, DecodedTrustlineEntry>([
      [
        `${deployerPk}|USDC:${issuerPk}`,
        {
          type: "trustline",
          accountId: deployerPk,
          asset: { type: "issued", code: "USDC", issuer: issuerPk },
          balanceStroops: "2500000000", // 250 USDC covers 200 + 50 payments exactly
          limitStroops: "10005000000", // 1000.5 USDC
          flags: 1,
        },
      ],
    ]);

    const contracts = new Map<string, DecodedContractDataEntry>([
      [
        nativeSacId,
        {
          type: "contractData",
          contractId: nativeSacId,
          durability: "persistent",
          keyType: "scvLedgerKeyContractInstance",
          keyXdr: "AAA=",
          valType: "scvContractInstance",
          valXdr: "AAA=",
          instance: { executable: { type: "stellarAsset" } },
        },
      ],
      [
        usdcSacId,
        {
          type: "contractData",
          contractId: usdcSacId,
          durability: "persistent",
          keyType: "scvLedgerKeyContractInstance",
          keyXdr: "AAA=",
          valType: "scvContractInstance",
          valXdr: "AAA=",
          instance: { executable: { type: "stellarAsset" } },
        },
      ],
    ]);

    const report = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getAccountEntry: (id) => Promise.resolve(accounts.get(id) ?? null),
        getTrustlineEntry: (id, asset) =>
          Promise.resolve(trustlines.get(`${id}|${asset.code}:${asset.issuer}`) ?? null),
        getContractDataEntry: (id) => Promise.resolve(contracts.get(id) ?? null),
      }),
    );

    expect(report.signed).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.summary).toEqual({
      totalSteps: 11,
      present: 9,
      missing: 0,
      drifted: 0,
      unknown: 2,
      actionCount: 0,
    });
    expect(report.actions).toEqual([]);
    expect(report.steps.find((s) => s.step.id === paymentNodeId(0))?.status).toBe("unknown");
    expect(report.steps.find((s) => s.step.id === paymentNodeId(1))?.status).toBe("unknown");
    expect(
      report.diagnostics.filter((d) => d.code === "PAYMENT_UNVERIFIABLE").length,
    ).toBe(2);
  });

  it("classifies missing/drifted resources accurately while never inferring missing or emitting payment actions from balances", async () => {
    const deployerPk = buildTestnetDeployer();
    const issuerPk = buildTestnetIssuer();
    const cosignerPk = buildTestnetCosigner();
    const wrongContractId = deriveSacId({
      network: "testnet",
      asset: { type: "native" },
    }).contractId;

    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
        {
          alias: "issuer",
          source: "derived",
          funding: { method: "createAccount", from: "deployer", startingBalance: "25" },
          options: {
            setFlags: ["required"],
            // ADR-0010 D4: the target must remain satisfiable by the
            // resulting signer set (master weight 1, no additional signers).
            thresholds: { high: 0 },
            homeDomain: "expected.example",
          },
        },
        { alias: "cosigner", source: "external", publicKey: cosignerPk },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
      trustlines: [{ account: "cosigner", asset: "usdc", limit: "500" }],
      payments: [
        { from: "issuer", to: "cosigner", asset: "usdc", amount: "100" },
        { from: "deployer", to: "cosigner", asset: "native", amount: "10" },
      ],
      sacs: [
        { asset: "native", source: "deployer" },
        { asset: "usdc", source: "deployer" },
      ],
    });

    const issuerEntry: DecodedAccountEntry = {
      type: "account",
      accountId: issuerPk,
      balanceStroops: "250000000",
      sequence: "1",
      numSubEntries: 0,
      inflationDest: null,
      flags: 0, // drifted: missing required
      homeDomain: "wrong.example", // drifted
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 1 }, // drifted high threshold
      signers: [],
    };
    const cosignerEntry: DecodedAccountEntry = {
      type: "account",
      accountId: cosignerPk,
      balanceStroops: "200000000", // 20 XLM (>= 10 XLM, so native payment -> unknown)
      sequence: "5",
      numSubEntries: 1,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
      signers: [],
    };
    const cosignerTl: DecodedTrustlineEntry = {
      type: "trustline",
      accountId: cosignerPk,
      asset: { type: "issued", code: "USDC", issuer: issuerPk },
      balanceStroops: "400000000", // 40 USDC (< 100 USDC required)
      limitStroops: "2000000000", // 200 USDC (!= 500 limit -> drifted)
      flags: 1,
    };

    const report = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getAccountEntry: (id) => {
          if (id === deployerPk) return Promise.resolve(null); // missing Friendbot account
          if (id === issuerPk) return Promise.resolve(issuerEntry);
          if (id === cosignerPk) return Promise.resolve(cosignerEntry);
          return Promise.resolve(null);
        },
        getTrustlineEntry: () => Promise.resolve(cosignerTl),
        getContractDataEntry: (id) =>
          id === wrongContractId
            ? Promise.resolve({
                type: "contractData",
                contractId: id,
                durability: "persistent",
                keyType: "scvLedgerKeyContractInstance",
                keyXdr: "AAA=",
                valType: "scvContractInstance",
                valXdr: "AAA=",
                instance: { executable: { type: "wasm", wasmHashHex: "11".repeat(32) } },
              })
            : Promise.resolve(null),
      }),
      { rootSeed: TEST_ONLY_ROOT_SEED },
    );

    const stepStatus = (id: string) => report.steps.find((s) => s.step.id === id)?.status;
    const stepActionKind = (id: string) => report.steps.find((s) => s.step.id === id)?.action.kind;

    expect(stepStatus(accountNodeId("deployer"))).toBe("missing");
    expect(stepActionKind(accountNodeId("deployer"))).toBe("fund");

    expect(stepStatus(accountNodeId("issuer"))).toBe("present");
    expect(stepStatus(accountOptionsNodeId("issuer"))).toBe("drifted");
    expect(stepActionKind(accountOptionsNodeId("issuer"))).toBe("update");

    expect(stepStatus(assetNodeId("usdc"))).toBe("present");
    expect(stepStatus(trustlineNodeId(0))).toBe("drifted");
    expect(stepActionKind(trustlineNodeId(0))).toBe("establishTrustline");

    expect(stepStatus(paymentNodeId(0))).toBe("unknown");
    expect(stepActionKind(paymentNodeId(0))).toBe("none");

    expect(stepStatus(paymentNodeId(1))).toBe("unknown");
    expect(stepActionKind(paymentNodeId(1))).toBe("none");
    expect(report.actions.some((a) => a.kind === "payment")).toBe(false);
    expect(report.diagnostics.filter((d) => d.code === "PAYMENT_UNVERIFIABLE").length).toBe(2);

    expect(stepStatus(sacNodeId(0))).toBe("drifted");
    expect(stepStatus(sacNodeId(1))).toBe("missing");
    expect(stepActionKind(sacNodeId(1))).toBe("deploySac");
  });

  it("treats omitted env rootSeed, RPC failures, and inflationDest cleanly as unknown (never missing) and redacts secrets", async () => {
    const cosignerPk = buildTestnetCosigner();
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
        {
          alias: "ext",
          source: "external",
          publicKey: cosignerPk,
          options: { inflationDest: "ext-dest" },
        },
        { alias: "ext-dest", source: "external", publicKey: buildTestnetIssuer() },
      ],
      sacs: [{ asset: "native" }],
    });

    // 1. Omitted rootSeed leaves derived accounts unknown (no crash, never marked missing).
    const omittedSeedReport = await reconcileExecutionPlan(plan, createFakeReader());
    expect(omittedSeedReport.steps.find((s) => s.step.id === accountNodeId("deployer"))?.status).toBe(
      "unknown",
    );
    expect(
      omittedSeedReport.diagnostics.some((d) => d.code === "MISSING_ROOT_SEED"),
    ).toBe(true);

    // 2. RPC failures mark resources unknown & redact sensitive tokens/URLs in diagnostics.
    const spyAccount = vi.fn().mockRejectedValue(
      new Error(
        `Upstream failed with Bearer super-secret-jwt-token https://user:pass@rpc.example.com/rpc?apiKey=secret ${TEST_ONLY_FAKE_SECRET}`,
      ),
    );
    const spyHealth = vi.fn().mockRejectedValue(new Error("health timeout"));
    const spyLatest = vi.fn().mockRejectedValue(new Error("latest ledger timeout"));

    const errorReport = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getAccountEntry: spyAccount,
        getHealth: spyHealth,
        getLatestLedger: spyLatest,
        getContractDataEntry: () => Promise.reject(new Error("contract lookup failed")),
      }),
      { rootSeed: TEST_ONLY_ROOT_SEED },
    );

    expect(errorReport.summary.missing).toBe(0);
    expect(errorReport.summary.unknown).toBe(errorReport.summary.totalSteps);
    expect(errorReport.actions).toEqual([]);

    const serializedDiagnostics = JSON.stringify(errorReport.diagnostics);
    expect(serializedDiagnostics).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(serializedDiagnostics).not.toContain("super-secret-jwt-token");
    expect(serializedDiagnostics).not.toContain("user:pass");
    expect(serializedDiagnostics).not.toContain("apiKey=secret");
    expect(serializedDiagnostics).not.toContain(TEST_ONLY_ROOT_SEED);
  });

  it("marks mismatched inflationDest as drifted against the decoded entry (ADR-0010 D1)", async () => {
    const pkA = buildTestnetDeployer();
    const pkB = buildTestnetCosigner();
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        {
          alias: "alice",
          source: "external",
          publicKey: pkA,
          options: { inflationDest: "bob", homeDomain: "ok.example" },
        },
        { alias: "bob", source: "external", publicKey: pkB },
      ],
    });

    const report = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getAccountEntry: (id) =>
          Promise.resolve({
            type: "account",
            accountId: id,
            balanceStroops: "100000000",
            sequence: "10",
            numSubEntries: 0,
            inflationDest: null,
            flags: 0,
            homeDomain: "ok.example",
            thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
            signers: [],
          }),
      }),
    );

    const optStep = report.steps.find((s) => s.step.id === accountOptionsNodeId("alice"));
    // bob is external (resolvable) and the decoded entry exposes
    // inflationDest=null, so this is drift — not unobservable (ADR-0010 D1).
    expect(optStep?.status).toBe("drifted");
    expect(optStep?.action.kind).toBe("update");
    expect(optStep?.reasons.join(" ")).toContain(`inflationDest is null, expected "${pkB}" (bob)`);
    expect(
      report.diagnostics.some((d) => d.code === "UNOBSERVABLE_INFLATION_DEST"),
    ).toBe(false);
  });

  it("integrates reset detection when previousCheckpoint is supplied without submitting transactions", async () => {
    const pkA = buildTestnetDeployer();
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "deployer", source: "external", publicKey: pkA, funding: { method: "friendbot" } },
      ],
    });

    const report = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getLatestLedger: () =>
          Promise.resolve({
            id: "post-reset-12",
            sequence: 12,
            protocolVersion: "23",
            closeTime: "1700500000",
          }),
      }),
      {
        previousCheckpoint: {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 50000,
          ledgerId: "pre-reset-50000",
          closeTime: "1700000000",
        },
      },
    );

    expect(report.signed).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.currentCheckpoint?.ledgerSequence).toBe(12);
    expect(report.resetDetection?.status).toBe("suspected_reset");
    expect(report.resetDetection?.reasonCode).toBe("SEQUENCE_REGRESSION_FORWARD_TIME");
  });

  it("handles RPC getNetwork transport failures cleanly with sanitized diagnostics while still propagating governance mismatches", async () => {
    const pkA = buildTestnetDeployer();
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "deployer", source: "external", publicKey: pkA, funding: { method: "friendbot" } },
      ],
    });

    const netFailReport = await reconcileExecutionPlan(
      plan,
      createFakeReader({
        getNetwork: () =>
          Promise.reject(
            new Error(
              `getNetwork down Bearer net-secret https://user:pw@rpc.example.com/rpc?k=v ${TEST_ONLY_FAKE_SECRET}`,
            ),
          ),
      }),
      {
        previousCheckpoint: {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 50000,
          ledgerId: "pre-reset-50000",
          closeTime: "1700000000",
        },
      },
    );

    expect(netFailReport.summary).toEqual({
      totalSteps: 1,
      present: 0,
      missing: 0,
      drifted: 0,
      unknown: 1,
      actionCount: 0,
    });
    expect(netFailReport.resetDetection?.status).toBe("inconclusive");
    expect(netFailReport.resetDetection?.reasonCode).toBe("RPC_OBSERVATION_INCOMPLETE");
    const serialized = JSON.stringify(netFailReport);
    expect(serialized).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(serialized).not.toContain("net-secret");
    expect(serialized).not.toContain("user:pw");
    expect(serialized).not.toContain("k=v");

    await expect(
      reconcileExecutionPlan(
        plan,
        createFakeReader({
          getNetwork: () =>
            Promise.resolve({
              network: "quickstart",
              passphrase: getExpectedPassphrase("quickstart"),
              protocolVersion: "23",
            }),
        }),
      ),
    ).rejects.toThrow(NetworkMismatchError);

    await expect(
      reconcileExecutionPlan(
        plan,
        createFakeReader({
          getNetwork: () => Promise.reject(new MainnetRefusedError()),
        }),
      ),
    ).rejects.toThrow(MainnetRefusedError);
  });
});
