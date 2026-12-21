import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { loadSponsorshipRevocationEvidence } from "../src/sponsorship-revocation-evidence.js";

// Test-only derived keys.
const rootSeed = "reseed-test-only-sponsorship-revocation";
const addresses = new Map(["sponsor", "holder", "issuer"].map((alias) => [alias,
  deriveAccountPublicKey({ rootSeed, network: "testnet", alias }).publicKey]));
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "sponsor", source: "derived" }, { alias: "holder", source: "derived" }, { alias: "issuer", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }], trustlines: [{ account: "holder", asset: "credit" }],
  sponsorships: [{ alias: "line", sponsor: "sponsor", targetStep: "trustline:0" }],
  sponsorshipRevocations: [{ alias: "remove", sponsorship: "line" }],
});
const history = { version: 1 as const, network: plan.network, networkPassphrase: getExpectedPassphrase(plan.network), attempts: [] };
const rpc = { getTransactionStatus: vi.fn(() => Promise.reject(new Error("Unexpected RPC call."))) };

describe("sponsorship revocation evidence", () => {
  it("requires verified creation and resolves the exact trustline", async () => {
    const empty = { authorizedSponsorshipSteps: new Set<string>(), completedSponsorshipSteps: new Set<string>() };
    expect((await loadSponsorshipRevocationEvidence(plan, addresses, history, empty, rpc)).authorizedSponsorshipRevocations.size).toBe(0);
    const result = await loadSponsorshipRevocationEvidence(plan, addresses, history,
      { ...empty, completedSponsorshipSteps: new Set(["trustline:0"]) }, rpc);
    expect(result.authorizedSponsorshipRevocations.get("sponsorship-revocation:remove")).toEqual({
      type: "trustline", account: addresses.get("holder"), asset: { type: "issued", code: "TEST", issuer: addresses.get("issuer") },
    });
  });

  it("blocks a prior unresolved revocation", async () => {
    const sponsor = addresses.get("sponsor");
    if (sponsor === undefined) throw new Error("Missing sponsor.");
    const attempt: TransactionAttemptEvidence = { version: 1, attemptId: deriveAttemptId("a".repeat(64), "b".repeat(64), 1),
      logicalIntentId: "a".repeat(64), occurrenceId: "b".repeat(64), payloadFingerprint: "c".repeat(64),
      stepId: "sponsorship-revocation:remove", stepKind: "sponsorshipRevocation", actionKind: "revokeSponsorship",
      attemptNumber: 1, stage: "intent_recorded", txHash: "d".repeat(64), sourceAccount: sponsor, transactionSequence: "2",
      operationTypes: ["revokeTrustlineSponsorship"], pollAttempts: 0, resubmissionProhibited: true,
      recordedAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:00.000Z" };
    const result = await loadSponsorshipRevocationEvidence(plan, addresses, { ...history, attempts: [attempt] },
      { authorizedSponsorshipSteps: new Set(), completedSponsorshipSteps: new Set(["trustline:0"]) }, rpc);
    expect(result.authorizedSponsorshipRevocations.size).toBe(0);
  });
});
