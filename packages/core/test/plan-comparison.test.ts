import { describe, expect, it } from "vitest";
import { buildExecutionPlanPreview, compareExecutionPlans, validateAndBuildExecutionPlan } from "../src/index.js";

// TEST-ONLY deterministic seed. Never use for funded accounts.
const TEST_ONLY_SEED = "reseed-plan-comparison-test-only";

function manifest(amount = "5") {
  return {
    version: 1, network: "testnet",
    seed: { mode: "inlineTestSeed", value: TEST_ONLY_SEED, testOnly: true },
    accounts: [{ alias: "alice", source: "derived" }, { alias: "bob", source: "derived" }],
    payments: [{ alias: "first", from: "alice", to: "bob", asset: "native", amount },
      { alias: "second", from: "alice", to: "bob", asset: "native", amount }],
  };
}

describe("plan comparison", () => {
  it("reports changed payloads and duplicate value movements without disclosing values", () => {
    const before = validateAndBuildExecutionPlan(manifest());
    const after = validateAndBuildExecutionPlan(manifest("6"));
    const comparison = compareExecutionPlans(before, after);
    expect(comparison.added).toEqual([]);
    expect(comparison.removed).toEqual([]);
    expect(comparison.changed).toHaveLength(2);
    expect(comparison.changed.every((step) => step.payloadChanged && !step.dependenciesChanged)).toBe(true);
    expect(comparison.duplicateActions).toHaveLength(1);
    expect(buildExecutionPlanPreview(after).duplicateActions).toEqual(comparison.duplicateActions);
    expect(JSON.stringify(comparison)).not.toContain(TEST_ONLY_SEED);
    expect(buildExecutionPlanPreview(after).summary.inclusionFeeEstimate).toMatchObject({
      baseFeeStroops: "100", knownOperationsStroops: "200", incomplete: false,
    });
  });

  it("rejects cross-network comparisons", () => {
    const before = validateAndBuildExecutionPlan(manifest());
    const after = validateAndBuildExecutionPlan({ ...manifest(), network: "futurenet" });
    expect(() => compareExecutionPlans(before, after)).toThrow("same network");
  });
});
