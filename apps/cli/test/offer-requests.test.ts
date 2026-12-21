import { validateAndBuildExecutionPlan, type ReconciledPlanStep } from "@reseed-labs/core";
import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import { mapExecutionStepToRequests } from "../src/execution-requests.js";
import { deriveNonPaymentAttemptIdentity } from "../src/executor-transaction-adapter.js";
import { offerPayloadFingerprint } from "../src/offer-evidence.js";

// Test-only derived accounts. No transactions are submitted.
const rootSeed = "reseed-test-only-offer-mapping";
const addresses = new Map(["seller", "issuer"].map((alias) => [
  alias, deriveAccountPublicKey({ rootSeed, network: "testnet", alias }).publicKey,
]));
const seller = addresses.get("seller");
if (seller === undefined) throw new Error("Missing test seller.");
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet",
  seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "seller", source: "derived" }, { alias: "issuer", source: "derived" }],
  assets: [{ alias: "usd", code: "USD", issuer: "issuer" }],
  trustlines: [{ account: "seller", asset: "usd" }],
  offers: [{ alias: "sale", type: "manageSellOffer", seller: "seller", selling: "native",
    buying: "usd", amount: "1", price: { numerator: "2", denominator: "1" }, offerId: "0" }],
});
const step = plan.stepById["offer:sale"];
if (step?.kind !== "offer") throw new Error("Missing offer step.");
const reconciled: ReconciledPlanStep = {
  step, status: "missing", reasons: [],
  action: { kind: "offer", stepId: step.id, stepKind: "offer", path: step.path, description: "Create offer." },
};
const context = {
  network: "testnet" as const, plan, addresses, sourceAccountSequences: new Map([[seller, "1"]]),
};

describe("offer request mapping", () => {
  it("requires payment opt-in and explicit create authorization", () => {
    expect(mapExecutionStepToRequests(reconciled, context)).toMatchObject({
      ok: false, error: { code: "PAYMENT_OPT_IN_REQUIRED" },
    });
    expect(mapExecutionStepToRequests(reconciled, { ...context, allowPayments: true })).toMatchObject({
      ok: false, error: { code: "NOT_EXECUTABLE" },
    });
  });

  it("maps approved creates with the same fingerprint used by the evidence loader", () => {
    const result = mapExecutionStepToRequests(reconciled, {
      ...context, allowPayments: true, authorizedOfferCreates: new Set([step.id]),
    });
    if (!result.ok) throw result.error;
    const request = result.requests[0];
    if (request?.kind !== "offer") throw new Error("Expected offer request.");
    expect(request.request).toMatchObject({
      kind: "manageSellOffer", offerId: "0", amount: "1", price: { n: 2, d: 1 },
    });
    const identity = deriveNonPaymentAttemptIdentity({
      network: "testnet", step, request, built: { sourceAccount: seller },
    });
    expect(identity.payloadFingerprint).toBe(offerPayloadFingerprint(plan, step, addresses));
  });
});
