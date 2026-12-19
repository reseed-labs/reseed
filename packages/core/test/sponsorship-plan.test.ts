import { describe, expect, it } from "vitest";
import { buildExecutionPlan, parseManifestSchema, validateAndResolveManifest, validateManifestSchema } from "../src/index.js";

const manifest = {
  version: 2, network: "quickstart", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "sponsor", source: "derived" }, { alias: "holder", source: "derived" },
    { alias: "issuer", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
  trustlines: [{ account: "holder", asset: "credit" }],
};

describe("sponsorship planning", () => {
  it("binds the sponsor and beneficiary to a declared target without duplicating it", () => {
    const resolved = validateAndResolveManifest({ ...manifest,
      sponsorships: [{ alias: "line", sponsor: "sponsor", targetStep: "trustline:0" }] });
    const result = buildExecutionPlan(resolved);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Expected a plan.");
    const step = result.plan.stepById["trustline:0"];
    expect(step?.sponsorship).toEqual({ alias: "line", sponsor: "sponsor", beneficiary: "holder", targetStep: "trustline:0" });
    expect(step?.dependsOn).toContain("account:sponsor");
    expect(result.plan.steps.filter((item) => item.id === "trustline:0")).toHaveLength(1);
  });

  it("rejects duplicate targets, missing sponsors, self sponsorship and non-reserve steps", () => {
    const line = { alias: "line", sponsor: "sponsor", targetStep: "trustline:0" };
    expect(validateManifestSchema({ ...manifest, version: 1, sponsorships: [line] }).ok).toBe(false);
    expect(validateManifestSchema({ ...manifest, sponsorships: [line, { ...line, alias: "other" }] }).ok).toBe(false);
    for (const change of [{ sponsor: "missing" }, { sponsor: "holder" }, { targetStep: "asset:credit" },
      { targetStep: "trustline:99" }]) {
      expect(buildExecutionPlan(validateAndResolveManifest({ ...manifest, sponsorships: [{ ...line, ...change }] })).ok).toBe(false);
    }
    expect(parseManifestSchema({ ...manifest, sponsorships: [line] }).sponsorships).toEqual([line]);
  });
});

describe("sponsored account funding", () => {
  const funded = { ...manifest, accounts: [...manifest.accounts,
    { alias: "new-account", source: "derived", funding: { method: "createAccount", from: "sponsor", startingBalance: "0" } }] };
  it("accepts zero only when the funding account sponsors the creation", () => {
    const sponsorships = [{ alias: "new-account", sponsor: "sponsor", targetStep: "account:new-account" }];
    expect(validateManifestSchema({ ...funded, sponsorships }).ok).toBe(true);
    expect(buildExecutionPlan(validateAndResolveManifest({ ...funded, sponsorships })).ok).toBe(true);
    expect(validateManifestSchema(funded).ok).toBe(false);
    expect(validateManifestSchema({ ...funded, sponsorships: [{ ...sponsorships[0], sponsor: "issuer" }] }).ok).toBe(false);
    expect(validateManifestSchema({ ...funded, version: 1 }).ok).toBe(false);
  });
});
