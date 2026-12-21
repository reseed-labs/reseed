import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { loadPoolEvidence, poolFingerprint, resolvePoolIntent } from "../src/pool-evidence.js";

vi.mock("@reseed-labs/stellar", async (original) => ({
  ...await original<typeof import("@reseed-labs/stellar")>(), verifyPoolOperationEvidence: vi.fn(),
}));
// Test-only derived keys.
const address = (alias: string) => deriveAccountPublicKey({ rootSeed: "pool-evidence-test-only", network: "testnet", alias }).publicKey;
const addresses = new Map([["issuer", address("issuer")], ["holder", address("holder")]]);
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "issuer", source: "derived" }, { alias: "holder", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
  trustlines: [{ account: "holder", asset: "credit" }],
  liquidityPools: [{ alias: "pool", first: "native", second: "credit" }],
  poolShareTrustlines: [{ account: "holder", pool: "pool" }],
  poolOperations: [{ alias: "withdraw", type: "withdraw", account: "holder", pool: "pool", amount: "1", minAmountA: "0", minAmountB: "0" }],
});
const step = plan.steps.find((entry) => entry.kind === "poolOperation");
if (step?.kind !== "poolOperation") throw new Error("Missing pool operation.");
const intent = resolvePoolIntent(step, addresses);
if (intent === undefined) throw new Error("Missing pool intent.");
const attempt: TransactionAttemptEvidence = {
  version: 1, attemptId: deriveAttemptId("a".repeat(64), "b".repeat(64), 1),
  logicalIntentId: "a".repeat(64), occurrenceId: "b".repeat(64),
  payloadFingerprint: poolFingerprint("testnet", "withdraw", intent.account, intent.operation),
  stepId: step.id, stepKind: "poolOperation", actionKind: "poolOperation", attemptNumber: 1,
  stage: "success", txHash: "c".repeat(64), sourceAccount: intent.account, transactionSequence: "2",
  operationTypes: ["liquidityPoolWithdraw"], outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess",
  pollAttempts: 1, resubmissionProhibited: true,
  recordedAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:01.000Z",
};
const history = { version: 1 as const, network: "testnet" as const,
  networkPassphrase: getExpectedPassphrase("testnet"), attempts: [attempt] };
const rpc = () => ({ getTransactionStatus: vi.fn((txHash: string) => Promise.resolve({
  network: "testnet" as const, txHash, outcome: "success" as const, ambiguous: false, diagnostic: "Success",
  getStatus: "SUCCESS" as const, resultCode: "txSuccess", envelopeXdr: "AQID", resultXdr: "AQID",
})) });

describe("pool operation evidence", () => {
  it("authorizes fresh operations and recognizes verified success", async () => {
    expect((await loadPoolEvidence(plan, addresses, { ...history, attempts: [] }, rpc())).authorizedPoolSteps.has(step.id)).toBe(true);
    const completed = await loadPoolEvidence(plan, addresses, history, rpc());
    expect(completed.completedPoolSteps.has(step.id)).toBe(true);
    expect(completed.authorizedPoolSteps.size).toBe(0);
  });
  it("blocks changed, unresolved, and renamed attempts", async () => {
    for (const changed of [{ ...attempt, payloadFingerprint: "d".repeat(64) },
      { ...attempt, stepId: "pool-operation:old" }]) {
      const result = await loadPoolEvidence(plan, addresses, { ...history, attempts: [changed] }, rpc());
      expect(result.authorizedPoolSteps.size + result.completedPoolSteps.size).toBe(0);
    }
    await expect(loadPoolEvidence(plan, addresses, { ...history, attempts: [{ ...attempt, stage: "pending", outcome: "success" }] }, rpc())).rejects.toThrow();
  });
});
