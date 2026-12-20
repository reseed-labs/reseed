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
  type LedgerClaimableBalanceObservation,
  type LedgerStateReader,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const PK_A = deriveAccountPublicKey({
  rootSeed: "reseed-claimable-plan-reconcile-test-seed",
  network: "testnet",
  alias: "claim-admin",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: "reseed-claimable-plan-reconcile-test-seed",
  network: "testnet",
  alias: "claim-issuer",
}).publicKey;

const PREDICTED_ID = `00000000${"11".repeat(32)}`;
const HEX_ID = `00000000${"ab".repeat(32)}`;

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

function escrowManifest(overrides: Obj = {}): Obj {
  return baseManifest({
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
  });
}

interface FakeReaderOptions {
  readonly balances?: ReadonlyMap<string, LedgerClaimableBalanceObservation>;
  readonly throws?: boolean;
  readonly withReader?: boolean;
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
  if (options.withReader !== false) {
    reader.getClaimableBalance = (balanceIdHex) => {
      if (options.throws === true) {
        return Promise.reject(new Error("transport down"));
      }
      return Promise.resolve(options.balances?.get(balanceIdHex) ?? null);
    };
  }
  return reader;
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

const predicted = new Map([["claimable:0", PREDICTED_ID]]);

describe("claimable balance planning (ADR-0009 D5)", () => {
  it("emits claimable:<index> and claim:<index> steps with dependency edges", () => {
    const manifest = escrowManifest();
    const plan = validateAndBuildExecutionPlan(manifest);
    const second = validateAndBuildExecutionPlan(manifest);
    expect(second.steps).toEqual(plan.steps);

    const createSteps = plan.steps.filter((step) => step.kind === "claimableBalance");
    const claimSteps = plan.steps.filter((step) => step.kind === "claimableClaim");
    expect(createSteps.map((step) => step.id)).toEqual(["claimable:0"]);
    expect(claimSteps.map((step) => step.id)).toEqual(["claim:0"]);

    expect(createSteps[0]).toMatchObject({
      kind: "claimableBalance",
      path: "claimableBalances[0]",
      declarationIndex: 0,
      dependsOn: ["account:admin", "account:issuer", "asset:usdc"],
    });
    expect(createSteps[0]?.kind).toBe("claimableBalance");
    if (createSteps[0]?.kind === "claimableBalance") {
      expect(createSteps[0].balance.alias).toBe("escrow");
      expect(createSteps[0].balance.resolvedAsset.kind).toBe("issued");
    }

    expect(claimSteps[0]).toMatchObject({
      kind: "claimableClaim",
      path: "claimableClaims[0]",
      declarationIndex: 0,
      dependsOn: ["account:admin", "claimable:0"],
    });
    if (claimSteps[0]?.kind === "claimableClaim") {
      expect(claimSteps[0].claim.resolvedBalance).toEqual({
        kind: "claimableBalance",
        alias: "escrow",
        index: 0,
      });
    }

    const createWave = createSteps[0]?.wave ?? -1;
    for (const step of claimSteps) {
      expect(step.wave).toBeGreaterThan(createWave);
    }
  });

  it("gives hex-reference claims no create dependency and native creates no asset dependency", () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        claimableBalances: [
          {
            asset: "native",
            amount: "1",
            claimants: [{ destination: "admin", predicate: { type: "unconditional" } }],
          },
        ],
        claimableClaims: [{ claimant: "admin", balance: HEX_ID }],
      }),
    );
    const createStep = plan.steps.find((step) => step.kind === "claimableBalance");
    const claimStep = plan.steps.find((step) => step.kind === "claimableClaim");
    expect(createStep?.dependsOn).toEqual(["account:admin"]);
    expect(claimStep?.dependsOn).toEqual(["account:admin"]);
  });

  it("leaves plans unchanged when no claimable declarations exist", () => {
    const withoutClaimable = validateAndBuildExecutionPlan(baseManifest());
    const withClaimable = validateAndBuildExecutionPlan(escrowManifest());
    expect(
      withClaimable.steps.filter(
        (step) => step.kind !== "claimableBalance" && step.kind !== "claimableClaim",
      ).map((step) => step.id),
    ).toEqual(withoutClaimable.steps.map((step) => step.id));
    expect(
      withoutClaimable.steps.some(
        (step) => step.kind === "claimableBalance" || step.kind === "claimableClaim",
      ),
    ).toBe(false);
  });
});

describe("claimable balance create reconciliation (ADR-0009 D5)", () => {
  it("classifies absent, matching, and drifted entries at the predicted BalanceID", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());

    const missing = await reconcileExecutionPlan(plan, fakeReader(), {
      predictedClaimableBalanceIds: predicted,
    });
    const missingStep = missing.steps.find((step) => step.step.id === "claimable:0");
    expect(missingStep?.status).toBe("missing");
    expect(missingStep?.action.kind).toBe("createClaimableBalance");
    expect(missingStep?.resolvedTargetAddress).toBe(PREDICTED_ID);

    const present = await reconcileExecutionPlan(
      plan,
      fakeReader({ balances: new Map([[PREDICTED_ID, matchingObservation()]]) }),
      { predictedClaimableBalanceIds: predicted },
    );
    const presentStep = present.steps.find((step) => step.step.id === "claimable:0");
    expect(presentStep?.status).toBe("present");
    expect(presentStep?.action.kind).toBe("none");

    const driftedAmount = await reconcileExecutionPlan(
      plan,
      fakeReader({
        balances: new Map([
          [PREDICTED_ID, matchingObservation({ amountStroops: "10000000" })],
        ]),
      }),
      { predictedClaimableBalanceIds: predicted },
    );
    const driftedStep = driftedAmount.steps.find((step) => step.step.id === "claimable:0");
    expect(driftedStep?.status).toBe("drifted");
    // Entries are immutable: drifted creates never get an executable action.
    expect(driftedStep?.action.kind).toBe("none");
    expect(driftedStep?.reasons.join(" ")).toContain("amount");

    const driftedClaimants = await reconcileExecutionPlan(
      plan,
      fakeReader({
        balances: new Map([
          [
            PREDICTED_ID,
            matchingObservation({
              claimants: [{ destination: PK_A, predicate: { type: "unconditional" } }],
            }),
          ],
        ]),
      }),
      { predictedClaimableBalanceIds: predicted },
    );
    const driftedClaimantStep = driftedClaimants.steps.find(
      (step) => step.step.id === "claimable:0",
    );
    expect(driftedClaimantStep?.status).toBe("drifted");
    expect(driftedClaimantStep?.action.kind).toBe("none");
    expect(driftedClaimantStep?.reasons.join(" ")).toContain("claimants");
  });

  it("marks creates unknown without a predicted BalanceID, reader, or on RPC failure", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());
    const getClaimableBalance = vi.fn(() => Promise.resolve(null));

    const noPrediction = await reconcileExecutionPlan(plan, {
      ...fakeReader(),
      getClaimableBalance,
    });
    const noPredictionStep = noPrediction.steps.find((step) => step.step.id === "claimable:0");
    expect(noPredictionStep?.status).toBe("unknown");
    expect(noPredictionStep?.reasons.join(" ")).toContain("Predicted BalanceID unavailable");
    expect(getClaimableBalance).not.toHaveBeenCalled();

    const incapable = await reconcileExecutionPlan(plan, fakeReader({ withReader: false }), {
      predictedClaimableBalanceIds: predicted,
    });
    const incapableStep = incapable.steps.find((step) => step.step.id === "claimable:0");
    expect(incapableStep?.status).toBe("unknown");
    expect(incapableStep?.reasons.join(" ")).toContain("getClaimableBalance");
    expect(
      incapable.diagnostics.some(
        (d) => d.code === "RPC_OBSERVATION_FAILED" && d.path === "claimableBalances[0]",
      ),
    ).toBe(true);

    const failed = await reconcileExecutionPlan(plan, fakeReader({ throws: true }), {
      predictedClaimableBalanceIds: predicted,
    });
    const failedStep = failed.steps.find((step) => step.step.id === "claimable:0");
    expect(failedStep?.status).toBe("unknown");
    expect(
      failed.diagnostics.some(
        (d) => d.code === "RPC_OBSERVATION_FAILED" && d.path === "claimableBalances[0]",
      ),
    ).toBe(true);
  });
});

describe("claimable claim reconciliation (ADR-0009 D5)", () => {
  it("marks matching alias claims actionable and absent entries present", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());

    const actionable = await reconcileExecutionPlan(
      plan,
      fakeReader({ balances: new Map([[PREDICTED_ID, matchingObservation()]]) }),
      { predictedClaimableBalanceIds: predicted },
    );
    const actionableStep = actionable.steps.find((step) => step.step.id === "claim:0");
    expect(actionableStep?.status).toBe("drifted");
    expect(actionableStep?.action.kind).toBe("claimClaimableBalance");
    expect(actionableStep?.resolvedTargetAddress).toBe(PREDICTED_ID);

    const absent = await reconcileExecutionPlan(plan, fakeReader(), {
      predictedClaimableBalanceIds: predicted,
    });
    const absentStep = absent.steps.find((step) => step.step.id === "claim:0");
    expect(absentStep?.status).toBe("present");
    expect(absentStep?.action.kind).toBe("none");
    expect(absentStep?.reasons.join(" ")).toContain("already effected");
  });

  it("blocks claims whose claimant or predicate does not match", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());

    const notListed = await reconcileExecutionPlan(
      plan,
      fakeReader({
        balances: new Map([
          [
            PREDICTED_ID,
            matchingObservation({
              claimants: [
                { destination: PK_B, predicate: { type: "beforeRelativeTime", seconds: "60" } },
              ],
            }),
          ],
        ]),
      }),
      { predictedClaimableBalanceIds: predicted },
    );
    const notListedStep = notListed.steps.find((step) => step.step.id === "claim:0");
    expect(notListedStep?.status).toBe("drifted");
    expect(notListedStep?.action.kind).toBe("none");
    expect(notListedStep?.reasons.join(" ")).toContain("not listed");

    const predicateMismatch = await reconcileExecutionPlan(
      plan,
      fakeReader({
        balances: new Map([
          [
            PREDICTED_ID,
            matchingObservation({
              claimants: [
                { destination: PK_A, predicate: { type: "beforeRelativeTime", seconds: "60" } },
                { destination: PK_B, predicate: { type: "beforeRelativeTime", seconds: "60" } },
              ],
            }),
          ],
        ]),
      }),
      { predictedClaimableBalanceIds: predicted },
    );
    const mismatchStep = predicateMismatch.steps.find((step) => step.step.id === "claim:0");
    expect(mismatchStep?.status).toBe("drifted");
    expect(mismatchStep?.action.kind).toBe("none");
    expect(mismatchStep?.reasons.join(" ")).toContain("differs from the desired create");
  });

  it("blocks alias claims by claimants the create does not declare", async () => {
    const plan = validateAndBuildExecutionPlan(
      escrowManifest({
        claimableBalances: [
          {
            alias: "escrow",
            asset: "native",
            amount: "1",
            claimants: [{ destination: "issuer", predicate: { type: "unconditional" } }],
          },
        ],
      }),
    );
    const report = await reconcileExecutionPlan(
      plan,
      fakeReader({
        balances: new Map([
          [
            PREDICTED_ID,
            {
              balanceIdHex: PREDICTED_ID,
              asset: { type: "native" },
              amountStroops: "10000000",
              claimants: [
                { destination: PK_A, predicate: { type: "unconditional" } },
                { destination: PK_B, predicate: { type: "unconditional" } },
              ],
            },
          ],
        ]),
      }),
      { predictedClaimableBalanceIds: predicted },
    );
    const step = report.steps.find((s) => s.step.id === "claim:0");
    expect(step?.status).toBe("drifted");
    expect(step?.action.kind).toBe("none");
    expect(step?.reasons.join(" ")).toContain("not a declared claimant");
  });

  it("reconciles explicit-BalanceID claims without any prediction", async () => {
    const plan = validateAndBuildExecutionPlan(
      baseManifest({
        claimableClaims: [{ claimant: "admin", balance: HEX_ID }],
      }),
    );
    const hexObservation: LedgerClaimableBalanceObservation = {
      balanceIdHex: HEX_ID,
      asset: { type: "native" },
      amountStroops: "5000000",
      claimants: [{ destination: PK_A, predicate: { type: "unconditional" } }],
    };

    const actionable = await reconcileExecutionPlan(
      plan,
      fakeReader({ balances: new Map([[HEX_ID, hexObservation]]) }),
    );
    const actionableStep = actionable.steps.find((step) => step.step.id === "claim:0");
    expect(actionableStep?.status).toBe("drifted");
    expect(actionableStep?.action.kind).toBe("claimClaimableBalance");

    const absent = await reconcileExecutionPlan(plan, fakeReader());
    const absentStep = absent.steps.find((step) => step.step.id === "claim:0");
    expect(absentStep?.status).toBe("present");
    expect(absentStep?.reasons.join(" ")).toContain("explicit BalanceID");
  });

  it("marks alias claims unknown when the referenced prediction is missing", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());
    const getClaimableBalance = vi.fn(() => Promise.resolve(null));
    const report = await reconcileExecutionPlan(plan, { ...fakeReader(), getClaimableBalance });
    const step = report.steps.find((s) => s.step.id === "claim:0");
    expect(step?.status).toBe("unknown");
    expect(step?.reasons.join(" ")).toContain("Predicted BalanceID unavailable");
    expect(getClaimableBalance).not.toHaveBeenCalled();
  });
});

describe("claimable scheduling authorization (ADR-0009 D6)", () => {
  const basePolicy = {
    deliberatePaymentReauthorization: false,
    authorizedUnmatchedPaymentHistories: [],
  } as const;

  it("blocks value-moving creates without payment opt-in but executes claims", async () => {
    const plan = validateAndBuildExecutionPlan(escrowManifest());

    const missingReport = await reconcileExecutionPlan(plan, fakeReader(), {
      predictedClaimableBalanceIds: predicted,
    });
    const blockedSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: missingReport.steps },
      policy: { ...basePolicy, allowPayments: false },
    });
    const createDecision = blockedSchedule.decisions.find((d) => d.stepId === "claimable:0");
    expect(createDecision?.disposition).toBe("blocked");
    expect(createDecision?.blockReason).toBe("EXECUTOR_PAYMENT_OPT_IN_REQUIRED");

    const allowedSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: missingReport.steps },
      policy: { ...basePolicy, allowPayments: true },
    });
    expect(
      allowedSchedule.decisions.find((d) => d.stepId === "claimable:0")?.disposition,
    ).toBe("execute");

    const actionableReport = await reconcileExecutionPlan(
      plan,
      fakeReader({ balances: new Map([[PREDICTED_ID, matchingObservation()]]) }),
      { predictedClaimableBalanceIds: predicted },
    );
    const claimSchedule = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: actionableReport.steps },
      policy: { ...basePolicy, allowPayments: false },
    });
    expect(
      claimSchedule.decisions.find((d) => d.stepId === "claim:0")?.disposition,
    ).toBe("execute");
    expect(
      claimSchedule.decisions.find((d) => d.stepId === "claimable:0")?.disposition,
    ).toBe("skip_present");
  });
});
