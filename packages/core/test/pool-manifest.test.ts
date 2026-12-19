import { describe, expect, it } from "vitest";
import { compareExecutionPlans, validateAndBuildExecutionPlan, buildExecutionPlan, buildExecutionPlanPreview, resolveManifestReferences, validateManifestSchema } from "../src/index.js";

const manifest = {
  version: 2, network: "quickstart",
  accounts: [{ alias: "holder", source: "derived" }],
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  assets: [{ alias: "credit", code: "TEST", issuer: "holder" }],
  liquidityPools: [{ alias: "pool", first: "native", second: "credit" }],
  poolShareTrustlines: [{ account: "holder", pool: "pool", limit: "100" }],
  poolOperations: [
    { alias: "deposit", type: "deposit", account: "holder", pool: "pool", maxAmountA: "1", maxAmountB: "2",
      minPrice: { numerator: "1", denominator: "2" }, maxPrice: { numerator: "2", denominator: "1" } },
    { alias: "withdraw", type: "withdraw", account: "holder", pool: "pool", amount: "1", minAmountA: "0", minAmountB: "0" },
  ],
};

describe("pool manifest contract", () => {
  it("resolves and plans v2 declarations with evidence required for execution", () => {
    const result = validateManifestSchema(manifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.poolOperations).toEqual(manifest.poolOperations);
    const resolved = resolveManifestReferences(result.manifest);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const planned = buildExecutionPlan(resolved.resolved);
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.plan.stepById["pool-operation:deposit"]?.dependsOn).toContain("pool-share-trustline:0");
    expect(planned.plan.stepById["pool-operation:withdraw"]?.dependsOn).toContain("pool-operation:deposit");
    expect(buildExecutionPlanPreview(planned.plan).steps.filter((s) => s.kind === "poolOperation").every((s) => s.disposition === "evidence_required")).toBe(true);
  });

  it("shows reserve changes under stable pool and action aliases", () => {
    const before = validateAndBuildExecutionPlan(manifest);
    const after = validateAndBuildExecutionPlan({ ...manifest,
      assets: [{ alias: "credit", code: "OTHER", issuer: "holder" }] });
    const changes = compareExecutionPlans(before, after).changed.filter((item) => item.id.startsWith("pool-"));
    expect(changes.map((item) => item.id)).toEqual([
      "pool-share-trustline:0", "pool-operation:deposit", "pool-operation:withdraw",
    ]);
    expect(changes.every((item) => item.payloadChanged)).toBe(true);
  });

  it("rejects duplicate pool identities and invalid references", () => {
    const duplicate = validateManifestSchema({ ...manifest, liquidityPools: [...manifest.liquidityPools,
      { alias: "other-pool", first: "credit", second: "native" }] });
    if (!duplicate.ok) throw new Error("Unexpected schema failure");
    const resolved = resolveManifestReferences(duplicate.manifest);
    expect(resolved.ok).toBe(false);
    expect(resolved.diagnostics.map((d) => d.code)).toContain("DUPLICATE_ASSET_IDENTITY");
    const missing = validateManifestSchema({ ...manifest, poolOperations: [{ ...manifest.poolOperations[1], pool: "missing" }] });
    if (!missing.ok) throw new Error("Unexpected schema failure");
    expect(resolveManifestReferences(missing.manifest).diagnostics.map((d) => d.code)).toContain("MISSING_REFERENCE");
  });

  it("rejects v1 fields, extra keys, duplicate reserves and invalid bounds", () => {
    for (const input of [
      { ...manifest, version: 1 },
      { ...manifest, liquidityPools: [{ alias: "pool", first: "native", second: "native" }] },
      { ...manifest, poolShareTrustlines: [{ account: "holder", pool: "pool", unexpected: true }] },
      { ...manifest, poolOperations: [{ ...manifest.poolOperations[0], minPrice: { numerator: "3", denominator: "1" } }] },
      { ...manifest, poolOperations: [{ ...manifest.poolOperations[0], maxAmountA: "0" }] },
      { ...manifest, poolOperations: [{ ...manifest.poolOperations[1], minAmountA: "-1" }] },
    ]) expect(validateManifestSchema(input).ok).toBe(false);
  });
});
