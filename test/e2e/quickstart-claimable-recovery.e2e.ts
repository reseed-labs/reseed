import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deriveAccountPublicKey, FriendbotClient, StellarRpcClient } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const execFileAsync = promisify(execFile);
// TEST-ONLY seed on disposable Quickstart.
const seed = "reseed-quickstart-claimable-recovery-test-only";

it("recovers a created balance by durable identity and does not recreate it after claiming", async () => {
  const instance = await startDisposableQuickstart("reseed-claimable-recovery");
  const dir = await mkdtemp(join(tmpdir(), "reseed-claimable-recovery-"));
  try {
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const accountId = deriveAccountPublicKey({ rootSeed: seed, network: "quickstart", alias: "alice" }).publicKey;
    await new FriendbotClient("quickstart", { friendbotUrl: instance.friendbotUrl }).fundAccount(accountId);
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    const manifestPath = join(dir, "manifest.json");
    const evidencePath = join(dir, "evidence.json");
    const manifest = {
      version: 1, network: "quickstart", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "alice", source: "derived" }],
      claimableBalances: [{ alias: "escrow", asset: "native", amount: "5",
        claimants: [{ destination: "alice", predicate: { type: "beforeRelativeTime", seconds: "3600" } }] }],
    };
    const run = async (args: string[], mayFail = false) => {
      try {
        const result = await execFileAsync(process.execPath, [resolve("apps/cli/dist/bin.js"), ...args, "--json"], {
          env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
        });
        expect(result.stdout + result.stderr).not.toContain(seed);
        return JSON.parse(result.stdout) as Record<string, unknown>;
      } catch (error) {
        const failure = error as { stdout?: string; stderr?: string };
        expect((failure.stdout ?? "") + (failure.stderr ?? "")).not.toContain(seed);
        if (!mayFail) throw new Error(`CLI failed: ${failure.stdout ?? ""} ${failure.stderr ?? ""}`, { cause: error });
        return JSON.parse(failure.stdout ?? "{}") as Record<string, unknown>;
      }
    };
    const apply = ["apply", manifestPath, "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath, "--allow-payments"];
    const recover = ["recover", "--resolve", "--network", "quickstart", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath];
    await writeFile(manifestPath, JSON.stringify(manifest));
    await run(apply, true);
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    await run(recover);
    const doctor = await run(["doctor", "--network", "quickstart", "--rpc-url", instance.rpcUrl]);
    expect(doctor["ok"]).toBe(true);
    const status = await run(["status", manifestPath, "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath]);
    expect(status).toMatchObject({ command: "status", signed: false, submitted: false });
    const exported = async () => run(["inspect", "--export", "--network", "quickstart", "--evidence-store", evidencePath]);
    const first = await exported();
    const evidence = first["exportedEvidence"] as { history: { attempts: { stage: string; claimableBalanceIdHex?: string }[] } };
    expect(evidence.history.attempts).toHaveLength(1);
    expect(evidence.history.attempts[0]?.stage).toBe("success");
    expect(evidence.history.attempts[0]?.claimableBalanceIdHex).toMatch(/^00000000[0-9a-f]{64}$/);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, claimableClaims: [{ claimant: "alice", balance: "escrow" }] }));
    await run(apply, true);
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    await run(recover);
    const reportPath = join(dir, "execution-report.json");
    const reported = await run([...apply, "--report", reportPath]);
    const report = JSON.parse(await readFile(reportPath, "utf8")) as Record<string, unknown>;
    expect(reported["executionReport"]).toEqual(report);
    expect(report).toMatchObject({ version: 1, command: "apply", network: "quickstart", exitCode: 0 });
    expect(JSON.stringify(report)).not.toContain(seed);
    const final = await exported();
    const finalEvidence = final["exportedEvidence"] as { history: { attempts: { stage: string }[] } };
    expect(finalEvidence.history.attempts).toHaveLength(2);
    expect(finalEvidence.history.attempts.every((attempt) => attempt.stage === "success")).toBe(true);
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);
