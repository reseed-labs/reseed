import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveAttemptId, type TransactionAttemptEvidence } from "@reseed-labs/core";
import { deriveAccountPublicKey, getExpectedPassphrase } from "@reseed-labs/stellar";
import { runCli, type CliRpcClient } from "../src/cli.js";
import { createFilesystemExecutorEvidenceStore } from "../src/executor-evidence-store.js";

// TEST-ONLY seed for public fixture addresses.
const TEST_ONLY_SEED = "reseed-recovery-test-only";
const publicKey = deriveAccountPublicKey({ rootSeed: TEST_ONLY_SEED, network: "testnet", alias: "alice" }).publicKey;
const logicalIntentId = "a".repeat(64);
const occurrenceId = "b".repeat(64);
const attempt: TransactionAttemptEvidence = {
  version: 1, attemptId: deriveAttemptId(logicalIntentId, occurrenceId, 1), logicalIntentId, occurrenceId,
  payloadFingerprint: "c".repeat(64), stepId: "account:alice", stepKind: "account", actionKind: "create",
  attemptNumber: 1, stage: "intent_recorded", txHash: "d".repeat(64), sourceAccount: publicKey,
  transactionSequence: "12", operationTypes: ["createAccount"], pollAttempts: 0,
  recordedAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", resubmissionProhibited: true,
};
const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "reseed-recovery-"));
  dirs.push(dir);
  const path = join(dir, "evidence.json");
  const store = createFilesystemExecutorEvidenceStore({ path, network: "testnet" });
  await store.persist(attempt);
  return { path, store };
}

async function invoke(args: string[], rpc?: CliRpcClient) {
  const lines: string[] = [];
  const exit = await runCli(args, { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) }, {
    createRpcClient: () => {
      if (rpc === undefined) throw new Error("Unexpected RPC");
      return rpc;
    },
  });
  return { exit, payload: JSON.parse(lines.join("\n")) as Record<string, unknown> };
}

describe("evidence recovery commands", () => {
  it("inspects and exports without modifying evidence, and migrates only explicitly", async () => {
    const { path } = await fixture();
    const original = await readFile(path, "utf8");
    const flags = ["--network", "testnet", "--evidence-store", path, "--json"];
    const inspected = await invoke(["inspect", ...flags, "--export"]);
    expect(inspected.exit).toBe(0);
    expect(inspected.payload["exportedEvidence"]).toMatchObject({ history: { attempts: [attempt] } });
    expect(await readFile(path, "utf8")).toBe(original);
    expect((await invoke(["recover", ...flags, "--dry-run"])).exit).toBe(0);
    expect(await readFile(path, "utf8")).toBe(original);
    expect((await invoke(["recover", ...flags, "--migrate"])).exit).toBe(0);
    expect(JSON.parse(await readFile(path, "utf8"))).toMatchObject({ format: "reseed-evidence", version: 2 });
    expect((await invoke(["recover", ...flags])).exit).toBe(2);
    expect((await invoke(["inspect", "--network", "mainnet", "--evidence-store", path, "--json"])).exit).toBe(2);
  });

  it("records only matching terminal RPC evidence and never submits", async () => {
    const { path, store } = await fixture();
    const send = vi.fn();
    const getTransactionStatus = vi.fn().mockResolvedValue({
      network: "testnet", txHash: attempt.txHash, outcome: "pending", ambiguous: true, getStatus: "NOT_FOUND",
    });
    const rpc = {
      getNetwork: () => Promise.resolve({ passphrase: getExpectedPassphrase("testnet") }),
      getTransactionStatus, sendSignedTransaction: send,
    } as unknown as CliRpcClient;
    const args = ["recover", "--resolve", "--network", "testnet", "--evidence-store", path, "--rpc-url", "http://localhost:8000/rpc", "--json"];
    expect((await invoke(args, rpc)).exit).toBe(0);
    expect((await store.load()).attempts[0]?.stage).toBe("intent_recorded");
    getTransactionStatus.mockResolvedValue({
      network: "testnet", txHash: attempt.txHash, outcome: "success", ambiguous: false,
      getStatus: "SUCCESS", resultCode: "txSuccess", ledger: 123,
    });
    const resolved = await invoke(args, rpc);
    expect(resolved.payload["resolvedCount"]).toBe(1);
    expect((await store.load()).attempts[0]?.stage).toBe("success");
    expect(send).not.toHaveBeenCalled();
  });
});
