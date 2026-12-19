import { describe, expect, it } from "vitest";
import {
  buildExecutionPlanPreview,
  validateAndBuildExecutionPlan,
  type ReconciledPlanStep,
} from "../src/index.js";

// TEST-ONLY entropy for deterministic fixtures. Never use for funded accounts.
const TEST_ONLY_SEED = "reseed-preview-test-only-seed";

function fixture() {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    seed: { mode: "inlineTestSeed", value: TEST_ONLY_SEED, testOnly: true },
    accounts: [
      { alias: "issuer", source: "derived", funding: { method: "friendbot" } },
      { alias: "alice", source: "derived", funding: { method: "createAccount", from: "issuer", startingBalance: "10.0000001" }, options: { homeDomain: "example.org" } },
      { alias: "bob", source: "derived", funding: { method: "createAccount", from: "issuer", startingBalance: "20.0000002" } },
    ],
    assets: [{ alias: "usd", code: "USD", issuer: "issuer" }],
    trustlines: [{ account: "alice", asset: "usd", limit: "100" }],
    payments: [{ from: "issuer", to: "alice", asset: "native", amount: "5" }],
  });
}

describe("execution plan preview", () => {
  it("explains dependencies, funding, grouping and risk without exposing seeds", () => {
    const plan = fixture();
    const preview = buildExecutionPlanPreview(plan);
    expect(preview.observation).toBe("static");
    expect(preview.steps.map((step) => step.id)).toEqual(plan.steps.map((step) => step.id));
    expect(preview.summary.requestedAccountFunding).toEqual([{ source: "issuer", nativeAmount: "30.0000003" }]);
    expect(preview.summary.friendbotAccounts).toEqual(["issuer"]);
    expect(preview.summary.operationCountUpperBound).toBeNull();
    expect(preview.steps.find((step) => step.kind === "accountOptions")).toMatchObject({
      grouping: "atomic_options", transactionUpperBound: 1, risk: "high",
    });
    expect(preview.steps.find((step) => step.kind === "payment")).toMatchObject({
      disposition: "evidence_required", risk: "high",
    });
    expect(preview.steps.find((step) => step.kind === "trustline")?.dependencies).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: "asset:usd", reason: "Issued asset prerequisite." })]),
    );
    expect(preview.waves.reduce((sum, wave) => sum + wave.transactionUpperBound, 0)).toBe(preview.summary.transactionUpperBound);
    expect(preview.operationGroups.reduce((sum, group) => sum + group.transactionUpperBound, 0)).toBe(preview.summary.transactionUpperBound);
    expect(JSON.stringify(preview)).not.toContain(TEST_ONLY_SEED);
    expect(buildExecutionPlanPreview(plan)).toEqual(preview);
  });

  it("prices sponsored creation as one transaction with three operations", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 2, network: "quickstart", seed: { mode: "env", envVar: "TEST_ONLY_SEED", testOnly: true },
      accounts: [{ alias: "payer", source: "derived" }, { alias: "recipient", source: "derived",
        funding: { method: "createAccount", from: "payer", startingBalance: "2.5" } }],
      sponsorships: [{ alias: "account", sponsor: "payer", targetStep: "account:recipient" }],
    });
    const step = plan.stepById["account:recipient"];
    if (step === undefined) throw new Error("Missing recipient.");
    const observed: ReconciledPlanStep = { step, status: "missing", reasons: [],
      action: { kind: "sponsor", stepId: step.id, stepKind: step.kind, path: step.path, description: "Create" } };
    for (const preview of [buildExecutionPlanPreview(plan), buildExecutionPlanPreview(plan, [observed])]) {
      expect(preview.summary).toMatchObject({ transactionUpperBound: 1, operationCountUpperBound: 3,
        inclusionFeeEstimate: { knownOperationsStroops: "300", incomplete: false },
        requestedAccountFunding: [{ source: "payer", nativeAmount: "2.5" }] });
    }
    expect(buildExecutionPlanPreview(plan, []).summary.operationCountUpperBound).toBe(0);
  });

  it("marks deployment as unsupported without estimating a live SAC transaction", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 1, network: "quickstart", seed: { mode: "env", envVar: "TEST_ONLY_SEED", testOnly: true },
      accounts: [{ alias: "issuer", source: "derived" }],
      sacs: [{ alias: "native-sac", asset: "native", source: "issuer" }],
    });
    const preview = buildExecutionPlanPreview(plan);
    expect(preview.steps.find((step) => step.kind === "sac")).toMatchObject({
      disposition: "blocked", transactionUpperBound: 0,
    });
    expect(preview.summary.inclusionFeeEstimate.incomplete).toBe(true);
  });

  it("uses observed status, excludes present funding and blocks missing observations", () => {
    const plan = fixture();
    const first = plan.steps[0];
    if (first === undefined) throw new Error("Expected a plan step.");
    const observed: ReconciledPlanStep = {
      step: first, status: "present",
      action: { kind: "none", stepId: first.id, stepKind: first.kind, path: first.path, description: "Present" },
      reasons: [],
    };
    const preview = buildExecutionPlanPreview(plan, [observed]);
    expect(preview.observation).toBe("reconciled");
    expect(preview.steps[0]).toMatchObject({ before: "present", disposition: "present", transactionUpperBound: 0 });
    expect(preview.steps.slice(1).every((step) => step.disposition === "blocked")).toBe(true);
    expect(preview.summary.transactionUpperBound).toBe(0);
    expect(preview.summary.requestedAccountFunding).toEqual([]);
  });
});
