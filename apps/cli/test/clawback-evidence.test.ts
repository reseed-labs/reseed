import { deriveAttemptId, validateAndBuildExecutionPlan, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { describe, expect, it, vi } from "vitest";
import { clawbackFingerprint, loadClawbackEvidence, resolveClawbackIntent } from "../src/clawback-evidence.js";

vi.mock("@reseed-labs/stellar", async (original) => ({
  ...await original<typeof import("@reseed-labs/stellar")>(),
  verifyClawbackEvidence: vi.fn(),
}));

// Test-only derived keys.
const rootSeed = "reseed-test-only-clawback-evidence";
const address = (alias: string) => deriveAccountPublicKey({ rootSeed, network: "testnet", alias }).publicKey;
const addresses = new Map([["issuer", address("issuer")], ["holder", address("holder")]]);
const plan = validateAndBuildExecutionPlan({
  version: 2, network: "testnet", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
  accounts: [{ alias: "issuer", source: "derived" }, { alias: "holder", source: "derived" }],
  assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
  clawbacks: [{ alias: "burn", type: "asset", issuer: "issuer", from: "holder", asset: "credit", amount: "2.5" }],
});
const step = plan.steps.find((item) => item.kind === "clawback");
if (step?.kind !== "clawback") throw new Error("Missing clawback step.");
const intent = resolveClawbackIntent(step, addresses, new Map());
const issuer = addresses.get("issuer");
if (intent === undefined || issuer === undefined) throw new Error("Missing test intent.");
const fingerprint = clawbackFingerprint("testnet", "burn", issuer, intent);
const attempt: TransactionAttemptEvidence = {
  version: 1, attemptId: deriveAttemptId("a".repeat(64), "b".repeat(64), 1),
  logicalIntentId: "a".repeat(64), occurrenceId: "b".repeat(64), payloadFingerprint: fingerprint,
  stepId: "clawback:burn", stepKind: "clawback", actionKind: "clawback", attemptNumber: 1,
  stage: "success", txHash: "c".repeat(64), sourceAccount: issuer, transactionSequence: "2",
  operationTypes: ["clawback"], outcome: "success", getStatus: "SUCCESS" as const, resultCode: "txSuccess",
  pollAttempts: 1, resubmissionProhibited: true,
  recordedAt: "2026-12-18T00:00:00.000Z", updatedAt: "2026-12-18T00:00:01.000Z",
};
const history = { version: 1 as const, network: "testnet" as const,
  networkPassphrase: getExpectedPassphrase("testnet"), attempts: [attempt] };
const rpc = () => ({ getTransactionStatus: vi.fn((txHash: string) => Promise.resolve({
  network: "testnet" as const, txHash, outcome: "success" as const, ambiguous: false, diagnostic: "Success",
  getStatus: "SUCCESS" as const, resultCode: "txSuccess", envelopeXdr: "AQID", resultXdr: "AQID",
})) });

describe("clawback execution evidence", () => {
  it("authorizes only a fresh intent and recognizes a verified success", async () => {
    const client = rpc();
    const fresh = await loadClawbackEvidence(plan, addresses, new Map(), { ...history, attempts: [] }, client);
    expect([...fresh.authorizedClawbackSteps]).toEqual(["clawback:burn"]);
    const done = await loadClawbackEvidence(plan, addresses, new Map(), history, client);
    expect([...done.completedClawbackSteps]).toEqual(["clawback:burn"]);
    expect(done.authorizedClawbackSteps.size).toBe(0);
  });

  it("blocks changed payloads, missing RPC evidence and removed aliases", async () => {
    const changed = { ...attempt, payloadFingerprint: "d".repeat(64) };
    const client = rpc();
    const result = await loadClawbackEvidence(plan, addresses, new Map(), { ...history, attempts: [changed] }, client);
    expect(result.authorizedClawbackSteps.size + result.completedClawbackSteps.size).toBe(0);
    expect(client.getTransactionStatus).not.toHaveBeenCalled();
    const renamed = { ...attempt, stepId: "clawback:old" };
    const blocked = await loadClawbackEvidence(plan, addresses, new Map(), { ...history, attempts: [renamed] }, client);
    expect(blocked.authorizedClawbackSteps.size).toBe(0);
  });
});
