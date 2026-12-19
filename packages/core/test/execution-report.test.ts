import { describe, expect, it } from "vitest";
import { buildExecutionReport } from "../src/execution-report.js";

describe("public execution reports", () => {
  it("includes factual status and timing while omitting unlisted sensitive fields", () => {
    const secret = "private value";
    const hash = "a".repeat(64);
    const report = buildExecutionReport({ command: "apply", startedAt: "start", completedAt: "end",
      durationMs: 12.7, exitCode: 5, payload: {
        network: "testnet", mode: "live", signed: true, submitted: true, rootSeed: secret, rpcUrl: secret,
        currentCheckpoint: { ledgerSequence: 42, protocolVersion: "23", closeTime: "123" },
        steps: [{ id: "payment:0", kind: "payment", status: "unknown", reasons: [secret] }],
        execution: { stepResults: [{ stepId: "payment:0", execution: "failed", txHash: hash, errorMessage: secret }],
          recoveryObservations: [{ txHash: hash, outcome: "success", envelopeXdr: secret }] },
        friendbotExecutions: [{ stepId: "account:alice", status: "funded_and_verified", endpointUrl: secret }],
        diagnostics: [{ code: "REVIEW_REQUIRED", message: secret }], halt: { phase: "observe", message: secret },
      } });
    expect(report).toMatchObject({ durationMs: 13, exitCode: 5, ledger: { sequence: 42 },
      steps: [{ id: "payment:0", transactionHash: hash, execution: "failed" }],
      recovery: [{ transactionHash: hash, outcome: "success" }], diagnosticCodes: ["REVIEW_REQUIRED"] });
    expect(JSON.stringify(report)).not.toContain(secret);
  });

  it("omits malformed hashes and unsafe identifiers", () => {
    const report = buildExecutionReport({ command: "seed", startedAt: "start", completedAt: "end", durationMs: -1,
      exitCode: 4, payload: { steps: [{ id: "../bad" }], execution: { stepResults: [{ stepId: "ok", txHash: "bad" }] },
        diagnostics: [{ code: "bad code" }] } });
    expect(report.durationMs).toBe(0);
    expect(report.steps).toEqual([{ id: "ok" }]);
    expect(report.diagnosticCodes).toEqual([]);
  });
});
