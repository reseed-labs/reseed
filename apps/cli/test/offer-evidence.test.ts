import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { loadOfferExecutionEvidence, loadVerifiedOfferResults, offerPayloadFingerprint } from "../src/offer-evidence.js";

vi.mock("@reseed-labs/stellar", async (original) => ({
  ...await original<typeof import("@reseed-labs/stellar")>(),
  bindHistoricalOfferIdentity: vi.fn(({ expectedSeller }: { expectedSeller: string }) => ({
    operationType: "manageSellOffer", effect: "created",
    offer: { sellerId: expectedSeller, offerId: "42" },
  })),
}));

// Test-only derived accounts.
const rootSeed = "reseed-test-only-cli-offer-evidence";
const seller = deriveAccountPublicKey({ rootSeed, network: "testnet", alias: "seller" }).publicKey;
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "seller", source: "derived" }, { alias: "issuer", source: "derived" }],
  assets: [{ alias: "usd", code: "USD", issuer: "issuer" }],
  trustlines: [{ account: "seller", asset: "usd" }],
  offers: [{
    alias: "sale", type: "manageSellOffer", seller: "seller", selling: "native", buying: "usd",
    amount: "1", price: { numerator: "2", denominator: "1" }, offerId: "0",
  }],
});
const addresses = new Map([
  ["seller", seller],
  ["issuer", deriveAccountPublicKey({ rootSeed, network: "testnet", alias: "issuer" }).publicKey],
]);
const step = plan.stepById["offer:sale"];
if (step?.kind !== "offer") throw new Error("Expected offer step.");
const fingerprint = offerPayloadFingerprint(plan, step, addresses);
if (fingerprint === undefined) throw new Error("Expected fingerprint.");
const attempt: TransactionAttemptEvidence = {
  version: 1, attemptId: deriveAttemptId("a".repeat(64), "b".repeat(64), 1),
  logicalIntentId: "a".repeat(64), occurrenceId: "b".repeat(64), payloadFingerprint: fingerprint,
  stepId: "offer:sale", stepKind: "offer", actionKind: "offer", attemptNumber: 1,
  stage: "success", txHash: "c".repeat(64), sourceAccount: seller, transactionSequence: "2",
  operationTypes: ["manageSellOffer"], outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess",
  pollAttempts: 1, resubmissionProhibited: true,
  recordedAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:01.000Z",
};
const history = {
  version: 1 as const, network: "testnet" as const,
  networkPassphrase: getExpectedPassphrase("testnet"), attempts: [attempt],
};
const rpc = () => ({
  getTransactionStatus: vi.fn((txHash: string) => Promise.resolve({
    network: "testnet" as const, txHash, outcome: "unknown" as const, ambiguous: true, diagnostic: "Unavailable",
  })),
});

describe("CLI offer evidence loading", () => {
  it("authorizes a fresh create only with validated empty history", async () => {
    const client = rpc();
    const evidence = await loadOfferExecutionEvidence(plan, addresses, { ...history, attempts: [] }, client);
    expect([...evidence.authorizedOfferSteps]).toEqual(["offer:sale"]);
    expect([...evidence.authorizedOfferCreates]).toEqual(["offer:sale"]);
    expect(client.getTransactionStatus).not.toHaveBeenCalled();
  });

  it("blocks replay and changed payloads even when RPC evidence is unavailable", async () => {
    for (const prior of [attempt, { ...attempt, payloadFingerprint: "d".repeat(64) }]) {
      const evidence = await loadOfferExecutionEvidence(plan, addresses, { ...history, attempts: [prior] }, rpc());
      expect(evidence.authorizedOfferSteps.size).toBe(0);
    }
  });

  it("requires a historical seller-bound result for a targeted operation", async () => {
    const targetPlan = validateAndBuildExecutionPlan({
      ...plan.manifest, offers: [{
        alias: "cancel", type: "manageSellOffer", seller: "seller", selling: "native", buying: "usd",
        amount: "0", price: { numerator: "2", denominator: "1" }, offerId: "42",
      }],
    });
    const client = {
      getTransactionStatus: vi.fn((txHash: string) => Promise.resolve({
        network: "testnet" as const, txHash, outcome: "success" as const, ambiguous: false,
        getStatus: "SUCCESS" as const, resultCode: "txSuccess", envelopeXdr: "fixture", resultXdr: "fixture",
        diagnostic: "Verified",
      })),
    };
    const evidence = await loadOfferExecutionEvidence(targetPlan, addresses, history, client);
    expect([...evidence.authorizedOfferSteps]).toEqual(["offer:cancel"]);
    expect(evidence.verifiedOfferTargets.get("offer:cancel")).toMatchObject({ effect: "created", offer: { offerId: "42" } });
    expect(evidence.authorizedOfferCreates.size).toBe(0);
    const blocked = await loadOfferExecutionEvidence(targetPlan, addresses, { ...history, attempts: [] }, client);
    expect(blocked.authorizedOfferSteps.size).toBe(0);
  });

  it("fetches only a matching successful attempt and ignores incomplete RPC evidence", async () => {
    const client = rpc();
    expect((await loadVerifiedOfferResults(plan, addresses, history, client)).size).toBe(0);
    expect(client.getTransactionStatus).toHaveBeenCalledExactlyOnceWith(attempt.txHash);
  });

  it("does not query for changed payloads or missing addresses", async () => {
    const client = rpc();
    await loadVerifiedOfferResults(plan, addresses, {
      ...history, attempts: [{ ...attempt, payloadFingerprint: "d".repeat(64) }],
    }, client);
    await loadVerifiedOfferResults(plan, new Map(), history, client);
    expect(client.getTransactionStatus).not.toHaveBeenCalled();
  });

  it("rejects history for another network", async () => {
    await expect(loadVerifiedOfferResults(plan, addresses, {
      ...history, network: "futurenet", networkPassphrase: getExpectedPassphrase("futurenet"),
    }, rpc())).rejects.toThrow("history is invalid");
  });
});
