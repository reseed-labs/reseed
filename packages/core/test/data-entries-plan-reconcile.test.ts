import {
  deriveAccountPublicKey,
  getExpectedPassphrase,
  type DecodedAccountEntry,
} from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import {
  reconcileExecutionPlan,
  scheduleExecutionWaves,
  validateAndBuildExecutionPlan,
  type LedgerDataEntryObservation,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const PK_A = deriveAccountPublicKey({
  rootSeed: "reseed-data-plan-reconcile-test-seed",
  network: "testnet",
  alias: "data-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-data-plan-reconcile-test-seed",
  network: "testnet",
  alias: "data-issuer",
}).publicKey;

type Obj = Record<string, unknown>;

function accountEntry(accountId: string): DecodedAccountEntry {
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
  };
}

function baseManifest(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "admin", source: "external", publicKey: PK_A },
      { alias: "issuer", source: "external", publicKey: PK_B },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
    ...overrides,
  };
}

function toBase64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

interface FakeReaderOptions {
  readonly data?: ReadonlyMap<string, LedgerDataEntryObservation>;
  readonly dataThrows?: boolean;
  readonly withDataReader?: boolean;
}

function fakeReader(options: FakeReaderOptions = {}): LedgerStateReader {
  const reader: LedgerStateReader = {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet",
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
  };
  if (options.withDataReader !== false) {
    reader.getDataEntry = (accountId, name) => {
      if (options.dataThrows === true) {
        return Promise.reject(new Error("transport down"));
      }
      return Promise.resolve(options.data?.get(`${accountId}|${name}`) ?? null);
    };
  }
  return reader;
}

function observation(value: string): LedgerDataEntryObservation {
  return { accountId: PK_A, name: "config", valueBase64: toBase64(value) };
}

describe("data entry planning (ADR-0008 D5)", () => {
  it("emits deterministic data:<index> steps depending on the target account", () => {
    const manifest = baseManifest({
      dataEntries: [
        { account: "admin", name: "config", value: "on" },
        { account: "admin", name: "legacy", value: null },
      ],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const second = validateAndBuildExecutionPlan(manifest);
    expect(second.steps).toEqual(plan.steps);

    const dataSteps = plan.steps.filter((step) => step.kind === "dataEntry");
    expect(dataSteps.map((step) => step.id)).toEqual(["data:0", "data:1"]);
    expect(dataSteps[0]).toMatchObject({
      kind: "dataEntry",
      path: "dataEntries[0]",
      declarationIndex: 0,
      dependsOn: ["account:admin"],
      entry: { account: "admin", name: "config", value: "on", index: 0 },
    });
    expect(dataSteps[1]?.entry).toEqual({
      account: "admin",
      name: "legacy",
      value: null,
      index: 1,
    });

    const accountWave = plan.steps.find((step) => step.id === "account:admin")?.wave ?? -1;
    for (const step of dataSteps) {
      expect(step.wave).toBeGreaterThan(accountWave);
    }
  });

  it("leaves plans unchanged when no data entries are declared", () => {
    const withoutData = validateAndBuildExecutionPlan(baseManifest());
    const withData = validateAndBuildExecutionPlan(
      baseManifest({ dataEntries: [{ account: "admin", name: "config", value: "on" }] }),
    );
    expect(withoutData.steps.some((step) => step.kind === "dataEntry")).toBe(false);
    expect(
      withData.steps.filter((step) => step.kind !== "dataEntry").map((step) => step.id),
    ).toEqual(withoutData.steps.map((step) => step.id));
  });
});

describe("data entry reconciliation (ADR-0008 D5)", () => {
  it("classifies set desires against observed bytes", async () => {
    const manifest = baseManifest({
      dataEntries: [{ account: "admin", name: "config", value: "héllo" }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);

    const missing = await reconcileExecutionPlan(plan, fakeReader());
    const missingStep = missing.steps.find((step) => step.step.id === "data:0");
    expect(missingStep?.status).toBe("missing");
    expect(missingStep?.action.kind).toBe("create");

    const present = await reconcileExecutionPlan(
      plan,
      fakeReader({ data: new Map([[`${PK_A}|config`, observation("héllo")]]) }),
    );
    const presentStep = present.steps.find((step) => step.step.id === "data:0");
    expect(presentStep?.status).toBe("present");
    expect(presentStep?.action.kind).toBe("none");

    const drifted = await reconcileExecutionPlan(
      plan,
      fakeReader({ data: new Map([[`${PK_A}|config`, observation("other")]]) }),
    );
    const driftedStep = drifted.steps.find((step) => step.step.id === "data:0");
    expect(driftedStep?.status).toBe("drifted");
    expect(driftedStep?.action.kind).toBe("update");
  });

  it("classifies delete desires against observed entries", async () => {
    const manifest = baseManifest({
      dataEntries: [{ account: "admin", name: "config", value: null }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);

    const presentEntry = await reconcileExecutionPlan(
      plan,
      fakeReader({ data: new Map([[`${PK_A}|config`, observation("on")]]) }),
    );
    const driftedStep = presentEntry.steps.find((step) => step.step.id === "data:0");
    expect(driftedStep?.status).toBe("drifted");
    expect(driftedStep?.action.kind).toBe("delete");

    const absent = await reconcileExecutionPlan(plan, fakeReader());
    const absentStep = absent.steps.find((step) => step.step.id === "data:0");
    expect(absentStep?.status).toBe("present");
    expect(absentStep?.action.kind).toBe("none");
  });

  it("marks data steps unknown on RPC failure or missing reader capability", async () => {
    const manifest = baseManifest({
      dataEntries: [{ account: "admin", name: "config", value: "on" }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);

    const failed = await reconcileExecutionPlan(plan, fakeReader({ dataThrows: true }));
    const failedStep = failed.steps.find((step) => step.step.id === "data:0");
    expect(failedStep?.status).toBe("unknown");
    expect(
      failed.diagnostics.some(
        (d) => d.code === "RPC_OBSERVATION_FAILED" && d.path === "dataEntries[0]",
      ),
    ).toBe(true);

    const incapable = await reconcileExecutionPlan(
      plan,
      fakeReader({ withDataReader: false }),
    );
    const incapableStep = incapable.steps.find((step) => step.step.id === "data:0");
    expect(incapableStep?.status).toBe("unknown");
    expect(incapableStep?.reasons.join(" ")).toContain("getDataEntry");
  });

  it("marks data steps unknown when the account address cannot be derived", async () => {
    const getDataEntry = vi.fn(() => Promise.resolve(null));
    const manifest = {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "deployer", source: "derived" }],
      dataEntries: [{ account: "deployer", name: "config", value: "on" }],
    };
    const plan = validateAndBuildExecutionPlan(manifest);
    const reader = { ...fakeReader(), getDataEntry };
    const report = await reconcileExecutionPlan(plan, reader);

    const step = report.steps.find((s) => s.step.id === "data:0");
    expect(step?.status).toBe("unknown");
    expect(step?.reasons.join(" ")).toContain("rootSeed");
    expect(getDataEntry).not.toHaveBeenCalled();
  });
});

describe("data entry scheduling (ADR-0008 D6)", () => {
  const policy = {
    allowPayments: false,
    deliberatePaymentReauthorization: false,
    authorizedUnmatchedPaymentHistories: [],
  } as const;

  it("skips present entries, executes missing sets, and aborts on unknown", async () => {
    const manifest = baseManifest({
      dataEntries: [{ account: "admin", name: "config", value: "on" }],
    });
    const plan = validateAndBuildExecutionPlan(manifest);

    const presentReport = await reconcileExecutionPlan(
      plan,
      fakeReader({ data: new Map([[`${PK_A}|config`, observation("on")]]) }),
    );
    const presentSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: presentReport.steps },
      policy,
    });
    expect(
      presentSchedule.decisions.find((d) => d.stepId === "data:0")?.disposition,
    ).toBe("skip_present");

    const missingReport = await reconcileExecutionPlan(plan, fakeReader());
    const missingSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: missingReport.steps },
      policy,
    });
    expect(
      missingSchedule.decisions.find((d) => d.stepId === "data:0")?.disposition,
    ).toBe("execute");

    const unknownReport = await reconcileExecutionPlan(
      plan,
      fakeReader({ dataThrows: true }),
    );
    const unknownSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: unknownReport.steps },
      policy,
    });
    expect(unknownSchedule.preflight).toBe("abort");
    expect(
      unknownSchedule.decisions.find((d) => d.stepId === "data:0")?.blockReason,
    ).toBe("EXECUTOR_UNKNOWN_REQUIRED_RESOURCE");
  });
});
