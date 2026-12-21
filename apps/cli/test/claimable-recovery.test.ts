import { describe, expect, it } from "vitest";
import {
  deriveAttemptId, reconcileExecutionPlan, validateAndBuildExecutionPlan,
  type ExecutorAttemptHistory, type ReconciledPlanStep,
} from "@reseed-labs/core";
import { buildCreateClaimableBalanceTransaction, deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { recoverClaimableBalanceIds } from "../src/claimable-evidence.js";
import { mapExecutionStepToRequests } from "../src/execution-requests.js";
import { deriveNonPaymentAttemptIdentity } from "../src/executor-transaction-adapter.js";

// TEST-ONLY seed for deterministic fixture addresses.
const key = deriveAccountPublicKey({ rootSeed: "reseed-claimable-recovery-test-only", network: "testnet", alias: "alice" }).publicKey;
const addresses = new Map([["alice", key]]);

function planFor(amount: string) {
  return validateAndBuildExecutionPlan({
    version: 1, network: "testnet", accounts: [{ alias: "alice", source: "external", publicKey: key }],
    claimableBalances: [{ alias: "escrow", asset: "native", amount,
      claimants: [{ destination: "alice", predicate: { type: "unconditional" } }] }],
  });
}

describe("durable claimable recovery", () => {
  it("binds successful history to the current declaration and never recreates a consumed balance", async () => {
    const plan = planFor("5");
    const step = plan.steps.find((item) => item.kind === "claimableBalance");
    if (step === undefined) throw new Error("Missing create step.");
    const synthetic: ReconciledPlanStep = { step, status: "missing", reasons: [],
      action: { kind: "createClaimableBalance", stepId: step.id, stepKind: step.kind, path: step.path, description: "" } };
    const mapped = mapExecutionStepToRequests(synthetic, {
      network: "testnet", plan, addresses, allowPayments: true, fallbackSacSourceAlias: "alice",
      sourceAccountSequences: new Map([[key, "10"]]),
    });
    if (!mapped.ok || mapped.requests[0]?.kind !== "createClaimableBalance") throw new Error("Mapping failed.");
    const request = mapped.requests[0];
    const built = await buildCreateClaimableBalanceTransaction(request.request);
    const identity = deriveNonPaymentAttemptIdentity({ network: "testnet", step, request, built });
    const history: ExecutorAttemptHistory = {
      version: 1, network: "testnet", networkPassphrase: getExpectedPassphrase("testnet"),
      attempts: [{ version: 1, ...identity, attemptId: deriveAttemptId(identity.logicalIntentId, identity.occurrenceId, 1),
        stepId: step.id, stepKind: step.kind, actionKind: "createClaimableBalance", attemptNumber: 1,
        stage: "success", outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess",
        txHash: "a".repeat(64), sourceAccount: key, transactionSequence: built.transactionSequence,
        operationTypes: ["createClaimableBalance"], claimableBalanceIdHex: built.predictedBalanceIdHex,
        pollAttempts: 1, recordedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:01.000Z",
        resubmissionProhibited: true }],
    };
    const recovered = await recoverClaimableBalanceIds({ plan, addresses, history, predicted: new Map() });
    expect(recovered.ids.get(step.id)).toBe(built.predictedBalanceIdHex);
    expect(recovered.confirmed.has(step.id)).toBe(true);
    const changed = await recoverClaimableBalanceIds({ plan: planFor("6"), addresses, history,
      predicted: new Map([[step.id, "untrusted"]]) });
    expect(changed.ids.has(step.id)).toBe(false);
    expect(changed.confirmed.size).toBe(0);
    const report = await reconcileExecutionPlan(plan, {
      getNetwork: () => Promise.resolve({ network: "testnet", passphrase: getExpectedPassphrase("testnet"), protocolVersion: "23" }),
      getAccountEntry: () => Promise.resolve(null), getTrustlineEntry: () => Promise.resolve(null),
      getContractDataEntry: () => Promise.resolve(null), getClaimableBalance: () => Promise.resolve(null),
    }, { predictedClaimableBalanceIds: recovered.ids, confirmedClaimableBalanceSteps: recovered.confirmed });
    expect(report.steps.find((item) => item.step.id === step.id)).toMatchObject({ status: "present", action: { kind: "none" } });
  });
});
