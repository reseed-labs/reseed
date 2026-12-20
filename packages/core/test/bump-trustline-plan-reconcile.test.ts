import {
  deriveAccountPublicKey,
  getExpectedPassphrase,
  type DecodedAccountEntry,
  type DecodedTrustlineEntry,
} from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  reconcileExecutionPlan,
  validateAndBuildExecutionPlan,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const PK_A = deriveAccountPublicKey({
  rootSeed: "reseed-bump-trustline-plan-test-seed",
  network: "testnet",
  alias: "bump-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-bump-trustline-plan-test-seed",
  network: "testnet",
  alias: "bump-holder",
}).publicKey;
const PK_OTHER = deriveAccountPublicKey({
  rootSeed: "reseed-bump-trustline-plan-test-seed",
  network: "testnet",
  alias: "bump-other",
}).publicKey;

type Obj = Record<string, unknown>;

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
    accountId: PK_B,
    asset: { type: "issued", code: "USDC", issuer: PK_A },
    balanceStroops: "0",
    limitStroops: "1000000000",
    flags: 0,
    ...overrides,
  };
}

interface FakeReaderOptions {
  readonly accounts?: ReadonlyMap<string, DecodedAccountEntry | null>;
  readonly trustline?: DecodedTrustlineEntry | null;
  readonly trustlineThrows?: boolean;
  readonly accountThrows?: boolean;
}

function fakeReader(options: FakeReaderOptions = {}): LedgerStateReader {
  return {
    getNetwork: () =>
      Promise.resolve({
        network: "testnet" as const,
        passphrase: getExpectedPassphrase("testnet"),
        protocolVersion: "23",
      }),
    getAccountEntry: (accountId) => {
      if (options.accountThrows === true) {
        return Promise.reject(new Error("transport down"));
      }
      const entry = options.accounts?.get(accountId);
      return Promise.resolve(entry === undefined ? accountEntry(accountId) : entry);
    },
    getTrustlineEntry: () => {
      if (options.trustlineThrows === true) {
        return Promise.reject(new Error("transport down"));
      }
      return Promise.resolve(options.trustline ?? null);
    },
    getContractDataEntry: () => Promise.resolve(null),
  };
}

function baseManifest(overrides: Obj = {}): Obj {
  return {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "admin", source: "external", publicKey: PK_A },
      { alias: "holder", source: "external", publicKey: PK_B },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
    ...overrides,
  };
}

describe("bump/trustline-flags planning (ADR-0011 T1)", () => {
  it("emits bump:<index> and trustline-flags:<index> steps with dependencies", () => {
    const manifest = baseManifest({
      trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
      bumpSequences: [{ account: "admin", bumpTo: "42" }],
      trustlineFlags: [
        {
          issuer: "admin",
          trustor: "holder",
          asset: "usdc",
          flags: { authorized: true, clawbackEnabled: false },
        },
      ],
    });
    const plan = validateAndBuildExecutionPlan(manifest);
    const second = validateAndBuildExecutionPlan(manifest);
    expect(second.steps).toEqual(plan.steps);

    const bumpSteps = plan.steps.filter((step) => step.kind === "bumpSequence");
    const flagSteps = plan.steps.filter((step) => step.kind === "trustlineFlags");
    expect(bumpSteps.map((step) => step.id)).toEqual(["bump:0"]);
    expect(flagSteps.map((step) => step.id)).toEqual(["trustline-flags:0"]);
    expect(bumpSteps[0]).toMatchObject({
      kind: "bumpSequence",
      path: "bumpSequences[0]",
      declarationIndex: 0,
      dependsOn: ["account:admin"],
    });
    expect(flagSteps[0]).toMatchObject({
      kind: "trustlineFlags",
      path: "trustlineFlags[0]",
      declarationIndex: 0,
      // DAG edge on the matching trustline step (not just stage order).
      dependsOn: ["account:admin", "account:holder", "asset:usdc", "trustline:0"],
    });

    const accountWave = plan.steps.find((step) => step.id === "account:admin")?.wave ?? -1;
    expect(bumpSteps[0]?.wave).toBeGreaterThan(accountWave);
    const trustlineWave = plan.steps.find((step) => step.id === "trustline:0")?.wave ?? -1;
    // The DAG edge guarantees a strictly later wave than the trustline step.
    expect(flagSteps[0]?.wave).toBeGreaterThan(trustlineWave);
    expect(flagSteps[0]?.wave).toBeGreaterThan(accountWave);
  });

  it("depends on the correct trustline index when several trustlines are declared", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: "admin", source: "external", publicKey: PK_A },
        { alias: "holder", source: "external", publicKey: PK_B },
        { alias: "other", source: "external", publicKey: PK_OTHER },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      trustlines: [
        { account: "other", asset: "usdc", limit: "10" },
        { account: "holder", asset: "usdc", limit: "100" },
      ],
      trustlineFlags: [
        { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
      ],
    });
    const flagStep = plan.steps.find((step) => step.kind === "trustlineFlags");
    expect(flagStep?.dependsOn).toContain("trustline:1");
    expect(flagStep?.dependsOn).not.toContain("trustline:0");
    const matchingWave = plan.steps.find((step) => step.id === "trustline:1")?.wave ?? -1;
    expect(flagStep?.wave).toBeGreaterThan(matchingWave);
  });

  it("adds no trustline dependency when no matching declaration exists", () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlineFlags: [
          { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
        ],
      }),
    );
    const flagStep = plan.steps.find((step) => step.kind === "trustlineFlags");
    expect(flagStep?.dependsOn).toEqual(["account:admin", "account:holder", "asset:usdc"]);
  });

  it("leaves plans unchanged when no bump/trustline-flag declarations exist", () => {
    const withoutNew = validateAndBuildExecutionPlan(baseManifest());
    const withNew = validateAndBuildExecutionPlan(
      baseManifest({
        bumpSequences: [{ account: "admin", bumpTo: "42" }],
        trustlineFlags: [
          { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
        ],
      }),
    );
    expect(
      withNew.steps
        .filter((step) => step.kind !== "bumpSequence" && step.kind !== "trustlineFlags")
        .map((step) => step.id),
    ).toEqual(withoutNew.steps.map((step) => step.id));
  });
});

describe("bump sequence reconciliation (ADR-0011 T1)", () => {
  const manifest = () =>
    baseManifest({ bumpSequences: [{ account: "admin", bumpTo: "42" }] });

  it("classifies at-or-beyond target as present and below as drifted with action", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());

    const present = await reconcileExecutionPlan(
      plan,
      fakeReader({ accounts: new Map([[PK_A, accountEntry(PK_A, { sequence: "42" })]]) }),
    );
    const presentStep = present.steps.find((s) => s.step.id === "bump:0");
    expect(presentStep?.status).toBe("present");
    expect(presentStep?.action.kind).toBe("none");

    const drifted = await reconcileExecutionPlan(
      plan,
      fakeReader({ accounts: new Map([[PK_A, accountEntry(PK_A, { sequence: "41" })]]) }),
    );
    const driftedStep = drifted.steps.find((s) => s.step.id === "bump:0");
    expect(driftedStep?.status).toBe("drifted");
    expect(driftedStep?.action.kind).toBe("bumpSequence");
    expect(driftedStep?.reasons.join(" ")).toContain("below bump target 42");
  });

  it("classifies missing accounts as missing with action, RPC failures as unknown", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());

    const missing = await reconcileExecutionPlan(
      plan,
      fakeReader({ accounts: new Map([[PK_A, null]]) }),
    );
    const missingStep = missing.steps.find((s) => s.step.id === "bump:0");
    expect(missingStep?.status).toBe("missing");
    expect(missingStep?.action.kind).toBe("bumpSequence");

    const failed = await reconcileExecutionPlan(plan, fakeReader({ accountThrows: true }));
    const failedStep = failed.steps.find((s) => s.step.id === "bump:0");
    expect(failedStep?.status).toBe("unknown");
    // The account-load failure is cached per account, so the diagnostic is
    // attributed to the first (account) step that triggered the load.
    expect(
      failed.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED"),
    ).toBe(true);
  });
});

describe("trustline flags reconciliation (ADR-0011 T1)", () => {
  const manifest = () =>
    baseManifest({
      trustlineFlags: [
        {
          issuer: "admin",
          trustor: "holder",
          asset: "usdc",
          flags: { authorized: true, clawbackEnabled: false },
        },
      ],
    });

  it("classifies matching flags as present", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());
    const report = await reconcileExecutionPlan(
      plan,
      fakeReader({ trustline: trustlineEntry({ flags: 0b0001 }) }),
    );
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("present");
    expect(step?.action.kind).toBe("none");
  });

  it("classifies missing-set and extra-set bits as drifted with per-flag reasons", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());
    // authorized (bit 1) clear but desired set; clawbackEnabled (bit 4) set
    // but desired cleared.
    const report = await reconcileExecutionPlan(
      plan,
      fakeReader({ trustline: trustlineEntry({ flags: 0b0100 }) }),
    );
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("drifted");
    expect(step?.action.kind).toBe("setTrustlineFlags");
    const reasons = step?.reasons.join(" ") ?? "";
    expect(reasons).toContain('Trustline flag "authorized" is not set on ledger (expected set).');
    expect(reasons).toContain(
      'Trustline flag "clawbackEnabled" is still set on ledger (expected cleared).',
    );
  });

  it("classifies a missing trustline with a planned creation step as missing with action", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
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
    const report = await reconcileExecutionPlan(plan, fakeReader({ trustline: null }));
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("missing");
    expect(step?.action.kind).toBe("setTrustlineFlags");
  });

  it("does not suggest flags remediation when no trustline creation step is planned", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());
    const report = await reconcileExecutionPlan(plan, fakeReader({ trustline: null }));
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("missing");
    expect(step?.action.kind).toBe("none");
    expect(step?.reasons.join(" ")).toContain(
      "create the trustline before changing its flags",
    );
  });

  it("marks steps unknown on RPC failure", async () => {
    const plan = validateAndBuildExecutionPlan(manifest());
    const report = await reconcileExecutionPlan(plan, fakeReader({ trustlineThrows: true }));
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("unknown");
    expect(
      report.diagnostics.some(
        (d) => d.code === "RPC_OBSERVATION_FAILED" && d.path === "trustlineFlags[0]",
      ),
    ).toBe(true);
  });

  it("marks steps unknown when the issuer public key cannot be resolved", async () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "derived" },
        { alias: "holder", source: "external", publicKey: PK_B },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      trustlineFlags: [
        { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
      ],
    });
    const report = await reconcileExecutionPlan(plan, fakeReader());
    const step = report.steps.find((s) => s.step.id === "trustline-flags:0");
    expect(step?.status).toBe("unknown");
    expect(step?.reasons.join(" ")).toContain("Issuer public key unavailable");
  });
});
