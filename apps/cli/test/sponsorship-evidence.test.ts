import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { mapExecutionStepToRequests } from "../src/execution-requests.js";
import { deriveNonPaymentAttemptIdentity } from "../src/executor-transaction-adapter.js";
import { loadSponsorshipEvidence } from "../src/sponsorship-evidence.js";

vi.mock("@reseed-labs/stellar", async (original) => ({
  ...await original<typeof import("@reseed-labs/stellar")>(),
  verifySponsorshipEvidence: vi.fn(),
}));

// Test-only derived keys.
const rootSeed = "reseed-test-only-sponsorship-cli";
const addresses = new Map(["sponsor", "holder", "issuer"].map((alias) => [alias,
  deriveAccountPublicKey({ rootSeed, network: "testnet", alias }).publicKey]));
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "sponsor", source: "derived" }, { alias: "holder", source: "derived" }, { alias: "issuer", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }], trustlines: [{ account: "holder", asset: "credit" }],
  sponsorships: [{ alias: "line", sponsor: "sponsor", targetStep: "trustline:0" }],
});
const step = plan.stepById["trustline:0"];
const sponsor = addresses.get("sponsor");
if (step === undefined || sponsor === undefined) throw new Error("Missing fixture.");
const synthetic = { step, status: "missing" as const, reasons: [], action: {
  kind: "sponsor" as const, stepId: step.id, stepKind: step.kind, path: step.path, description: "",
} };
const context = { network: plan.network, plan, addresses, allowPayments: true,
  authorizedSponsorshipSteps: new Set([step.id]), sourceAccountSequences: new Map([[sponsor, "1"]]) };
const mapped = mapExecutionStepToRequests(synthetic, context);
if (!mapped.ok || mapped.requests[0]?.kind !== "sponsored") throw new Error("Missing sponsorship request.");
const identity = deriveNonPaymentAttemptIdentity({ network: plan.network, step, request: mapped.requests[0], built: { sourceAccount: sponsor } });
const attempt: TransactionAttemptEvidence = { version: 1, ...identity,
  attemptId: deriveAttemptId(identity.logicalIntentId, identity.occurrenceId, 1), stepId: step.id, stepKind: step.kind,
  actionKind: "sponsor", attemptNumber: 1, stage: "success", txHash: "a".repeat(64), sourceAccount: sponsor,
  transactionSequence: "2", operationTypes: ["beginSponsoringFutureReserves", "changeTrust", "endSponsoringFutureReserves"],
  outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess", pollAttempts: 1, resubmissionProhibited: true,
  recordedAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:01.000Z" };
const history = { version: 1 as const, network: plan.network, networkPassphrase: getExpectedPassphrase(plan.network), attempts: [attempt] };
const rpc = { getTransactionStatus: vi.fn((txHash: string) => Promise.resolve({ network: plan.network, txHash,
  outcome: "success" as const, ambiguous: false, diagnostic: "Success", getStatus: "SUCCESS" as const,
  resultCode: "txSuccess", envelopeXdr: "AQID", resultXdr: "AQID" })) };

describe("sponsorship execution", () => {
  it("requires authorization and payment opt-in to map an atomic window", () => {
    expect(mapExecutionStepToRequests(synthetic, { ...context, allowPayments: false }).ok).toBe(false);
    expect(mapExecutionStepToRequests(synthetic, { ...context, authorizedSponsorshipSteps: new Set() }).ok).toBe(false);
    expect(mapped.requests[0]).toMatchObject({ kind: "sponsored", request: {
      sponsoredAccount: addresses.get("holder"), operation: { kind: "changeTrust", asset: { code: "TEST", issuer: addresses.get("issuer") } },
    } });
  });

  it("recognizes only an exact successful window and blocks altered or renamed attempts", async () => {
    const fresh = await loadSponsorshipEvidence(plan, addresses, { ...history, attempts: [] }, rpc);
    expect(fresh.authorizedSponsorshipSteps.has(step.id)).toBe(true);
    const done = await loadSponsorshipEvidence(plan, addresses, history, rpc);
    expect(done.completedSponsorshipSteps.has(step.id)).toBe(true);
    expect(done.authorizedSponsorshipSteps.size).toBe(0);
    for (const changed of [{ ...attempt, payloadFingerprint: "b".repeat(64) }, { ...attempt, stepId: "trustline:9" }]) {
      const blocked = await loadSponsorshipEvidence(plan, addresses, { ...history, attempts: [changed] }, rpc);
      expect(blocked.authorizedSponsorshipSteps.size + blocked.completedSponsorshipSteps.size).toBe(0);
    }
  });
});
