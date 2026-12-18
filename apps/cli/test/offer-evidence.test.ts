import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed/stellar";
import { describe, expect, it, vi } from "vitest";
import { loadVerifiedOfferResults, offerPayloadFingerprint } from "../src/offer-evidence.js";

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
const step = plan.stepById["offer:0"];
if (step?.kind !== "offer") throw new Error("Expected offer step.");
const fingerprint = offerPayloadFingerprint(plan, step, addresses);
if (fingerprint === undefined) throw new Error("Expected fingerprint.");
const attempt: TransactionAttemptEvidence = {
  version: 1, attemptId: deriveAttemptId("a".repeat(64), "b".repeat(64), 1),
  logicalIntentId: "a".repeat(64), occurrenceId: "b".repeat(64), payloadFingerprint: fingerprint,
  stepId: "offer:0", stepKind: "offer", actionKind: "offer", attemptNumber: 1,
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
