import { deriveAccountPublicKey, getExpectedPassphrase, type DecodedOfferEntry, type DecodedOfferResult } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { reconcileExecutionPlan, validateAndBuildExecutionPlan, type LedgerStateReader } from "../src/index.js";

// Test-only derived public keys.
const rootSeed = "reseed-test-only-offer-reconciliation";
const seller = deriveAccountPublicKey({ rootSeed, network: "testnet", alias: "seller" }).publicKey;
const issuer = deriveAccountPublicKey({ rootSeed, network: "testnet", alias: "issuer" }).publicKey;
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "seller", source: "derived" }, { alias: "issuer", source: "derived" }],
  assets: [{ alias: "usd", code: "USD", issuer: "issuer" }],
  trustlines: [{ account: "seller", asset: "usd" }],
  offers: [{
    alias: "sale", type: "manageSellOffer", seller: "seller", selling: "native", buying: "usd",
    amount: "2", price: { numerator: "3", denominator: "2" }, offerId: "0",
  }],
});
const entry: DecodedOfferEntry = {
  type: "offer", sellerId: seller, offerId: "9007199254740993",
  selling: { type: "native" }, buying: { type: "issued", code: "USD", issuer },
  amountStroops: "20000000", price: { n: 3, d: 2 }, flags: 0,
};
const evidence: DecodedOfferResult = { operationType: "manageSellOffer", effect: "created", offer: entry };

function reader(getOffer: NonNullable<LedgerStateReader["getOffer"]>): LedgerStateReader {
  return {
    getNetwork: () => Promise.resolve({ network: "testnet", passphrase: getExpectedPassphrase("testnet"), protocolVersion: "23" }),
    getAccountEntry: () => Promise.resolve(null),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
    getOffer,
  };
}

describe("offer reconciliation", () => {
  it("plans a create only with explicit history authorization", async () => {
    const report = await reconcileExecutionPlan(plan, reader(() => Promise.resolve(null)), {
      rootSeed, authorizedOfferSteps: new Set(["offer:sale"]),
    });
    expect(report.steps.find((s) => s.step.id === "offer:sale")).toMatchObject({
      status: "missing", action: { kind: "offer" },
    });
  });

  it("requires a matching live target for an authorized update", async () => {
    const targetPlan = validateAndBuildExecutionPlan({
      ...plan.manifest, offers: [{
        alias: "cancel", type: "manageSellOffer", seller: "seller", selling: "native", buying: "usd",
        amount: "0", price: { numerator: "3", denominator: "2" }, offerId: entry.offerId,
      }],
    });
    const options = {
      rootSeed, authorizedOfferSteps: new Set(["offer:cancel"]),
      verifiedOfferTargets: new Map([["offer:cancel", evidence]]),
    };
    const present = await reconcileExecutionPlan(targetPlan, reader(() => Promise.resolve(entry)), options);
    expect(present.steps.find((s) => s.step.id === "offer:cancel")).toMatchObject({
      status: "drifted", action: { kind: "offer" }, resolvedTargetAddress: entry.offerId,
    });
    const absent = await reconcileExecutionPlan(targetPlan, reader(() => Promise.resolve(null)), options);
    expect(absent.steps.find((s) => s.step.id === "offer:cancel")?.status).toBe("unknown");
  });

  it("reads the exact evidence-derived ID and recognizes matching terms", async () => {
    const lookup = vi.fn(() => Promise.resolve(entry));
    const report = await reconcileExecutionPlan(plan, reader(lookup), {
      rootSeed, verifiedOfferResults: new Map([["offer:sale", evidence]]),
    });
    expect(lookup).toHaveBeenCalledExactlyOnceWith(seller, entry.offerId);
    expect(report.steps.find((s) => s.step.id === "offer:sale")).toMatchObject({
      status: "present", action: { kind: "none" }, resolvedTargetAddress: entry.offerId,
    });
  });

  it("never creates or replays when evidence or the standing entry is absent or changed", async () => {
    for (const [result, observed] of [
      [undefined, entry], [{ operationType: "manageSellOffer", effect: "deleted" }, entry],
      [evidence, null], [evidence, { ...entry, sellerId: issuer }],
      [evidence, { ...entry, amountStroops: "10000000" }],
      [evidence, { ...entry, price: { n: 2, d: 3 } }],
    ] as const) {
      const lookup = vi.fn(() => Promise.resolve(observed));
      const report = await reconcileExecutionPlan(plan, reader(lookup), {
        rootSeed, verifiedOfferResults: new Map(result === undefined ? [] : [["offer:sale", result]]),
      });
      expect(report.steps.find((s) => s.step.id === "offer:sale")).toMatchObject({
        status: "unknown", action: { kind: "none" },
      });
      if (result === undefined || result.effect === "deleted") expect(lookup).not.toHaveBeenCalled();
    }
  });

  it("treats RPC failure as unknown", async () => {
    const report = await reconcileExecutionPlan(plan, reader(() => Promise.reject(new Error("unavailable"))), {
      rootSeed, verifiedOfferResults: new Map([["offer:sale", evidence]]),
    });
    expect(report.steps.find((s) => s.step.id === "offer:sale")?.status).toBe("unknown");
    expect(report.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED")).toBe(true);
  });
});
