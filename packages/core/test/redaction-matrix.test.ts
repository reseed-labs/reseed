import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  ManifestValidationError,
  PlanBuildError,
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  validateAndResolveManifest,
  type LedgerStateReader,
  type ManifestDiagnostic,
  type PlanDiagnostic,
  type ReconciliationReport,
} from "../src/index.js";

// Test-only root seed vector (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-core-redaction-seed-do-not-use";
// Test-only secret-shaped string (protocol-valid StrKey shape, never funded).
const TEST_ONLY_SECRET = `S${"Q".repeat(55)}`;
const TEST_ONLY_BEARER = "Bearer core-bearer-canary";
const TEST_ONLY_CREDENTIALED_URL =
  "https://core-user:core-pass@rpc.example.org/rpc?secret=core-query-canary#core-fragment-canary";
const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");
const TEST_PK = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "deployer",
}).publicKey;

const CANARY_VALUES: readonly string[] = [
  TEST_ONLY_SECRET,
  "core-bearer-canary",
  "core-user",
  "core-pass",
  "core-query-canary",
  "core-fragment-canary",
];

const EXTERNAL_MANIFEST = {
  version: 1,
  network: "testnet",
  accounts: [
    {
      alias: "deployer",
      source: "external",
      publicKey: TEST_PK,
      options: {
        // Adversarial but schema-valid homeDomain carrying a bearer token.
        homeDomain: TEST_ONLY_BEARER,
      },
    },
  ],
};

function makeRpcError(): Error {
  return new Error(
    `RPC transport failed with ${TEST_ONLY_SECRET} using ${TEST_ONLY_BEARER} at ${TEST_ONLY_CREDENTIALED_URL}`,
  );
}

function createReader(overrides: Partial<LedgerStateReader> = {}): LedgerStateReader {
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
    getAccountEntry: () => Promise.resolve(null),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
    ...overrides,
  };
}

function expectNoCanaries(value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const canary of CANARY_VALUES) {
    expect(text).not.toContain(canary);
  }
}

function collectReportText(report: ReconciliationReport): string {
  return [
    ...report.diagnostics.map((diagnostic) => `${diagnostic.path}\n${diagnostic.message}`),
    ...report.steps.flatMap((step) => [step.action.description, ...step.reasons]),
    ...(report.resetDetection?.diagnostics.map((diagnostic) => diagnostic.message) ?? []),
  ].join("\n");
}

describe("packages/core redaction matrix", () => {
  it("scrubs whitespace-padded secret seeds and hostile homeDomain values from ManifestValidationError diagnostics and message", () => {
    const paddedSecret = `  ${TEST_ONLY_SECRET}  `;
    const hostileHomeDomain = `${TEST_ONLY_BEARER} ${"x".repeat(300)}`;

    let caught: unknown;
    try {
      validateAndResolveManifest({
        version: 1,
        network: "testnet",
        seed: { mode: "inlineTestSeed", value: paddedSecret, testOnly: true },
        accounts: [
          {
            alias: "deployer",
            source: "external",
            publicKey: paddedSecret,
            options: { homeDomain: hostileHomeDomain },
          },
        ],
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ManifestValidationError);
    const validationError = caught as ManifestValidationError;
    const codes = validationError.diagnostics.map((diagnostic) => diagnostic.code);
    expect(codes).toContain("SECRET_NOT_ALLOWED");
    expect(codes).toContain("INVALID_HOME_DOMAIN");

    for (const diagnostic of validationError.diagnostics) {
      expectNoCanaries(`${diagnostic.path}\n${diagnostic.code}\n${diagnostic.message}`);
    }
    expectNoCanaries(validationError.message);
    expectNoCanaries(validationError.diagnostics);
  });

  it("scrubs hostile diagnostic summaries from PlanBuildError and ManifestValidationError constructors", () => {
    const hostileMessage = `unsafe ${TEST_ONLY_SECRET} ${TEST_ONLY_BEARER} ${TEST_ONLY_CREDENTIALED_URL}`;
    const planDiagnostic: PlanDiagnostic = {
      severity: "error",
      phase: "planner",
      code: "PLAN_INVALID_INPUT",
      path: "seed",
      message: hostileMessage,
    };
    const manifestDiagnostic: ManifestDiagnostic = {
      severity: "error",
      phase: "schema",
      code: "INVALID_SEED_CONFIG",
      path: "seed.value",
      message: hostileMessage,
    };

    const planError = new PlanBuildError([planDiagnostic]);
    expectNoCanaries(planError.message);
    expect(planError.message).toContain("[REDACTED_SECRET]");
    expect(planError.message).toContain("[REDACTED_TOKEN]");
    expect(planError.message).toContain("[REDACTED_USER]");

    const manifestError = new ManifestValidationError([manifestDiagnostic]);
    expectNoCanaries(manifestError.message);
    expect(manifestError.message).toContain("[REDACTED_SECRET]");
    expect(manifestError.message).toContain("[REDACTED_TOKEN]");
    expect(manifestError.message).toContain("[REDACTED_USER]");
  });

  it("scrubs credentialed getNetwork failures from reconcileExecutionPlan diagnostics, reasons, and report payloads", async () => {
    const plan = validateAndBuildExecutionPlan(EXTERNAL_MANIFEST);
    const report = await reconcileExecutionPlan(
      plan,
      createReader({ getNetwork: () => Promise.reject(makeRpcError()) }),
    );

    expect(report.signed).toBe(false);
    expect(report.submitted).toBe(false);
    expect(report.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED")).toBe(true);
    expectNoCanaries(collectReportText(report));
  });

  it("scrubs credentialed getLatestLedger, getHealth, and getAccountEntry failures without marking resources successful", async () => {
    const plan = validateAndBuildExecutionPlan(EXTERNAL_MANIFEST);
    const report = await reconcileExecutionPlan(
      plan,
      createReader({
        getLatestLedger: () => Promise.reject(makeRpcError()),
        getHealth: () => Promise.reject(makeRpcError()),
        getAccountEntry: () => Promise.reject(makeRpcError()),
      }),
    );

    const rpcFailures = report.diagnostics.filter((d) => d.code === "RPC_OBSERVATION_FAILED");
    expect(rpcFailures.length).toBeGreaterThanOrEqual(3);
    expect(report.steps.every((step) => step.status === "unknown")).toBe(true);
    expectNoCanaries(collectReportText(report));
  });

  it("sanitizes invalid whitespace-padded root seed diagnostics while keeping derived resources unknown", async () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
    });

    const report = await reconcileExecutionPlan(plan, createReader(), {
      rootSeed: `  ${TEST_ONLY_SECRET}  `,
    });

    expect(report.diagnostics.some((d) => d.code === "INVALID_ROOT_SEED")).toBe(true);
    expect(report.steps.every((step) => step.status === "unknown")).toBe(true);
    expectNoCanaries(collectReportText(report));
  });
});
