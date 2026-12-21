import { deriveAccountPublicKey, deriveLiquidityPoolIdentity, getExpectedPassphrase, type DecodedPoolShareTrustlineEntry } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import { reconcileExecutionPlan, validateAndBuildExecutionPlan, type LedgerStateReader } from "../src/index.js";

// Test-only keys for isolated ledger observations.
const key = (alias: string) => deriveAccountPublicKey({ rootSeed: "pool-share-test-only", network: "testnet", alias }).publicKey;
const issuer = key("issuer");
const holder = key("holder");
const poolId = deriveLiquidityPoolIdentity({ type: "native" }, { type: "issued", code: "TEST", issuer }).poolId;
const manifest = {
  version: 2, network: "testnet",
  accounts: [{ alias: "issuer", source: "external", publicKey: issuer }, { alias: "holder", source: "external", publicKey: holder }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
  trustlines: [{ account: "holder", asset: "credit" }],
  liquidityPools: [{ alias: "pool", first: "native", second: "credit" }],
  poolShareTrustlines: [{ account: "holder", pool: "pool", limit: "100" }],
};
function reader(entry: DecodedPoolShareTrustlineEntry | null, fail = false): LedgerStateReader {
  return {
    getNetwork: () => Promise.resolve({ network: "testnet", passphrase: getExpectedPassphrase("testnet"), protocolVersion: "23" }),
    getAccountEntry: () => Promise.resolve(null),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
    getPoolShareTrustlineEntry: (account, id) => {
      expect([account, id]).toEqual([holder, poolId]);
      return fail ? Promise.reject(new Error("unavailable")) : Promise.resolve(entry);
    },
  };
}
const entry: DecodedPoolShareTrustlineEntry = { type: "poolShareTrustline", accountId: holder, poolId, balanceStroops: "0", limitStroops: "1000000000", flags: 0 };
async function observe(value: DecodedPoolShareTrustlineEntry | null, fail = false) {
  const report = await reconcileExecutionPlan(validateAndBuildExecutionPlan(manifest), reader(value, fail));
  return report.steps.find((step) => step.step.id === "pool-share-trustline:0");
}
describe("pool share reconciliation", () => {
  it("compares exact pool share limits and proposes changes", async () => {
    expect(await observe(null)).toMatchObject({ status: "missing", action: { kind: "establishTrustline" } });
    expect(await observe(entry)).toMatchObject({ status: "present", action: { kind: "none" } });
    expect(await observe({ ...entry, limitStroops: "1" })).toMatchObject({ status: "drifted", action: { kind: "establishTrustline" } });
  });
  it("fails closed on identity mismatch or RPC errors", async () => {
    expect(await observe({ ...entry, poolId: "wrong" })).toMatchObject({ status: "unknown" });
    expect(await observe(null, true)).toMatchObject({ status: "unknown" });
  });
});
