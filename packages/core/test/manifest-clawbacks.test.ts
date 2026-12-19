import { describe, expect, it } from "vitest";
import { buildExecutionPlan, parseManifestSchema, resolveManifestReferences, validateAndResolveManifest, validateManifestSchema } from "../src/index.js";

const base = {
  version: 2, network: "quickstart",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "issuer", source: "derived" }, { alias: "holder", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
};
const burn = { alias: "burn", type: "asset", issuer: "issuer", from: "holder", asset: "credit", amount: "2.5" };
const balanceId = `00000000${"12".repeat(32)}`;

describe("clawback manifest contract", () => {
  it("resolves issued assets and exact balance IDs without enabling execution", () => {
    const resolved = validateAndResolveManifest({ ...base, clawbacks: [burn,
      { alias: "balance-burn", type: "claimableBalance", issuer: "issuer", balance: balanceId }] });
    expect(resolved.clawbacks[0]?.resolvedAsset?.issuer).toBe("issuer");
    expect(resolved.clawbacks[1]?.resolvedBalance).toEqual({ kind: "balanceId", balanceIdHex: balanceId });
    const plan = buildExecutionPlan(resolved);
    expect(plan.ok).toBe(true);
    if (!plan.ok) throw new Error("Expected a plan.");
    expect(plan.plan.stepById["clawback:burn"]).toMatchObject({
      kind: "clawback",
    });
    expect(plan.plan.stepById["clawback:burn"]?.dependsOn).toEqual(expect.arrayContaining(["account:issuer", "account:holder"]));
  });

  it("rejects v1 declarations, zero amounts and unexpected fields", () => {
    expect(validateManifestSchema({ ...base, version: 1, clawbacks: [] }).ok).toBe(false);
    expect(validateManifestSchema({ ...base, clawbacks: [{ ...burn, amount: "0" }] }).ok).toBe(false);
    expect(validateManifestSchema({ ...base, clawbacks: [{ ...burn, balance: balanceId }] }).ok).toBe(false);
  });

  it("rejects an issuer mismatch and wrong resource references", () => {
    const mismatch = resolveManifestReferences(parseManifestSchema({ ...base, clawbacks: [{ ...burn, issuer: "holder", from: "issuer" }] }));
    expect(mismatch).toMatchObject({ ok: false, diagnostics: [{ code: "INVALID_CLAWBACK_ISSUER", path: "clawbacks[0].issuer" }] });
    const wrong = resolveManifestReferences(parseManifestSchema({ ...base, clawbacks: [{ ...burn, asset: "holder" }] }));
    expect(wrong).toMatchObject({ ok: false, diagnostics: [{ code: "WRONG_RESOURCE_TYPE", path: "clawbacks[0].asset" }] });
    const self = resolveManifestReferences(parseManifestSchema({ ...base, clawbacks: [{ ...burn, from: "issuer" }] }));
    expect(self).toMatchObject({ ok: false, diagnostics: [{ code: "SELF_REFERENCE", path: "clawbacks[0].from" }] });
  });

  it("checks the issuer of a declared claimable balance", () => {
    const claimableBalances = [{ alias: "fund", asset: "credit", amount: "1", claimants: [
      { destination: "holder", predicate: { type: "unconditional" } },
    ] }];
    const clawbacks = [{ alias: "burn-fund", type: "claimableBalance", issuer: "issuer", balance: "fund" }];
    const resolved = validateAndResolveManifest({ ...base, claimableBalances, clawbacks });
    expect(resolved.clawbacks[0]?.resolvedBalance).toEqual({ kind: "claimableBalance", alias: "fund", index: 0 });
    const mismatch = resolveManifestReferences(parseManifestSchema({ ...base, claimableBalances,
      clawbacks: [{ ...clawbacks[0], issuer: "holder" }] }));
    expect(mismatch).toMatchObject({ ok: false, diagnostics: [{ code: "INVALID_CLAWBACK_ISSUER" }] });
  });
});
