import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { validateAttemptHistory } from "@reseed-labs/core";
import { StellarRpcClient, deriveAccountPublicKey } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const execute = promisify(execFile);
// TEST-ONLY entropy for a disposable Quickstart network.
const seed = "reseed-tutorial-quickstart-test-only";

it("applies the tutorial, corrects trustline drift and repeats without submitting", async () => {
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
    const fixtureFlags = ["--rpc-url", instance.rpcUrl, "--evidence-store", evidence];
    const common = [fixture, ...fixtureFlags];
    const apply = (path: string): string[] =>
      ["apply", path, ...fixtureFlags, "--friendbot-url", instance.friendbotUrl];
    const applyAndRecover = async (path: string) => {
      let result = await run(apply(path), true);
      for (let attempt = 0; result["exitCode"] !== 0 && attempt < 5; attempt++) {
        await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
        await run(["recover", "--resolve", "--network", "quickstart", ...fixtureFlags]);
        result = await run(apply(path), true);
      }
      expect(result["exitCode"], JSON.stringify(result)).toBe(0);
    };
    const readAttempts = async () => {
      const validated = validateAttemptHistory(JSON.parse(await readFile(evidence, "utf8")), "quickstart");
      if (!validated.ok) throw new Error("Expected a valid fixture journal.");
      return validated.history.attempts;
    };

    await run(["apply", ...common, "--dry-run"]);
    await applyAndRecover(fixture);
    const expected = (alias: string) =>
      deriveAccountPublicKey({ rootSeed: seed, network: "quickstart", alias }).publicKey;
    const holder = expected("holder");
    const asset = { type: "issued", code: "USD", issuer: expected("issuer") } as const;
    expect(await rpc.getTrustlineEntry(holder, asset)).toMatchObject({
      accountId: holder, asset, limitStroops: "10000000000",
    });
    const reportPath = join(dir, "report.json");
    const before = await readFile(evidence, "utf8");
    const repeat = await run([...apply(fixture), "--report", reportPath]);
    const report = JSON.parse(await readFile(reportPath, "utf8")) as Record<string, unknown>;
    expect(report).toMatchObject({ version: 1, exitCode: 0, network: "quickstart" });
    expect(repeat).toMatchObject({ exitCode: 0, signed: false, submitted: false });
    expect(await readFile(evidence, "utf8")).toBe(before);
    const status = await run(["status", ...common]);
    expect(status).toMatchObject({ command: "status", signed: false, submitted: false });

    const originalAttempts = await readAttempts();
    const original = JSON.parse(await readFile(fixture, "utf8")) as Record<string, unknown>;
    const changedPath = join(dir, "fixture-with-new-limit.json");
    await writeFile(changedPath, JSON.stringify({
      ...original,
      trustlines: [{ account: "holder", asset: "usd", limit: "2000" }],
    }));
    await applyAndRecover(changedPath);
    const attempts = await readAttempts();
    expect(attempts).toHaveLength(originalAttempts.length + 1);
    const originalHashes = new Set(originalAttempts.map((attempt) => attempt.txHash));
    const changed = attempts.find((attempt) => !originalHashes.has(attempt.txHash));
    if (changed === undefined) throw new Error("Expected a recorded trustline correction.");
    expect(changed).toMatchObject({ sourceAccount: holder, operationTypes: ["changeTrust"], stage: "success" });
    expect(await rpc.getTransactionStatus(changed.txHash)).toMatchObject({ getStatus: "SUCCESS" });
    expect(await rpc.getTrustlineEntry(holder, asset)).toMatchObject({
      accountId: holder, asset, limitStroops: "20000000000",
    });
    const settled = await readFile(evidence, "utf8");
    expect(await run(apply(changedPath))).toMatchObject({ exitCode: 0, signed: false, submitted: false });
    expect(await readFile(evidence, "utf8")).toBe(settled);
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 600_000);
