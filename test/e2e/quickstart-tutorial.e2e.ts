import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { StellarRpcClient } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const execute = promisify(execFile);
// TEST-ONLY entropy for a disposable Quickstart network.
const seed = "reseed-tutorial-quickstart-test-only";

it("applies the documented tutorial fixture and verifies repeat execution", async () => {
  const instance = await startDisposableQuickstart("tutorial");
  const dir = await mkdtemp(join(tmpdir(), "reseed-tutorial-"));
  try {
    const readiness = await execute(process.execPath,
      [resolve("scripts/wait-quickstart.mjs"), String(instance.port)], { timeout: 150_000 });
    expect(readiness.stdout).toContain("Quickstart RPC and Friendbot are ready.");
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const fixture = resolve("examples/tutorials/local-fixture.json");
    const evidence = join(dir, "evidence.json");
    const run = async (args: string[], mayFail = false): Promise<Record<string, unknown>> => {
      try {
        const result = await execute(process.execPath, [resolve("apps/cli/dist/bin.js"), ...args, "--json"], {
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
    const common = [fixture, "--rpc-url", instance.rpcUrl, "--evidence-store", evidence];
    const apply = ["apply", ...common, "--friendbot-url", instance.friendbotUrl];
    await run(["apply", ...common, "--dry-run"]);
    let result = await run(apply, true);
    for (let attempt = 0; result["exitCode"] !== 0 && attempt < 5; attempt++) {
      await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
      await run(["recover", "--resolve", "--network", "quickstart", "--rpc-url", instance.rpcUrl, "--evidence-store", evidence]);
      result = await run(apply, true);
    }
    expect(result["exitCode"]).toBe(0);
    const reportPath = join(dir, "report.json");
    const repeat = await run([...apply, "--report", reportPath]);
    const report = JSON.parse(await readFile(reportPath, "utf8")) as Record<string, unknown>;
    expect(report).toMatchObject({ version: 1, exitCode: 0, network: "quickstart" });
    expect(repeat).toMatchObject({
      command: "apply",
      network: "quickstart",
      exitCode: 0,
      signed: false,
      submitted: false,
      friendbotExecutions: [],
    });
    const status = await run(["status", ...common]);
    expect(status).toMatchObject({ command: "status", signed: false, submitted: false });
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 600_000);
