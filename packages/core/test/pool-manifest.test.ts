import { describe, expect, it } from "vitest";
import { resolveManifestReferences, validateManifestSchema } from "../src/index.js";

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
  it("validates v2 declarations and blocks planning until resolution is available", () => {
    const result = validateManifestSchema(manifest);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.poolOperations).toEqual(manifest.poolOperations);
    const resolved = resolveManifestReferences(result.manifest);
    expect(resolved.ok).toBe(false);
    expect(resolved.diagnostics.map((d) => d.code)).toContain("UNSUPPORTED_RESOURCE");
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
