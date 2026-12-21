import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { deriveAccountPublicKey, deriveLiquidityPoolIdentity, FriendbotClient, StellarRpcClient } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const exec = promisify(execFile);
// Test-only seed for the disposable network.
const seed = "reseed-quickstart-pool-operation-test-only";

it("executes and verifies pool deposits and withdrawals without repeating them", async () => {
  const instance = await startDisposableQuickstart("reseed-pool-operation-cli");
  const dir = await mkdtemp(join(tmpdir(), "reseed-pool-operation-cli-"));
  try {
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const address = (alias: string) => deriveAccountPublicKey({ rootSeed: seed, network: "quickstart", alias }).publicKey;
    for (const alias of ["issuer", "holder"]) {
      await new FriendbotClient("quickstart", { friendbotUrl: instance.friendbotUrl }).fundAccount(address(alias));
    }
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    const manifestPath = join(dir, "manifest.json");
    const evidencePath = join(dir, "evidence.json");
    const manifest = {
      version: 2, network: "quickstart", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "issuer", source: "derived" }, { alias: "holder", source: "derived" }],
      assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
      trustlines: [{ account: "holder", asset: "credit" }],
      payments: [{ alias: "fund", from: "issuer", to: "holder", asset: "credit", amount: "10" }],
      liquidityPools: [{ alias: "pool", first: "native", second: "credit" }],
      poolShareTrustlines: [{ account: "holder", pool: "pool", limit: "100" }],
    };
    const operations = { ...manifest, poolOperations: [
      { alias: "deposit", type: "deposit", account: "holder", pool: "pool", maxAmountA: "5", maxAmountB: "5",
        minPrice: { numerator: "1", denominator: "2" }, maxPrice: { numerator: "2", denominator: "1" } },
      { alias: "withdraw", type: "withdraw", account: "holder", pool: "pool", amount: "1", minAmountA: "0", minAmountB: "0" },
    ] };
    await writeFile(manifestPath, JSON.stringify(operations));
    const apply = async () => {
      for (let attempt = 0; attempt < 30; attempt++) {
        try {
          const output = await exec(process.execPath, [resolve("apps/cli/dist/bin.js"), "apply", manifestPath,
            "--json", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath, "--allow-payments"], {
            env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
          });
          expect(output.stdout + output.stderr).not.toContain(seed);
          return;
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string };
          expect((failure.stdout ?? "") + (failure.stderr ?? "")).not.toContain(seed);
          const parsed = JSON.parse(failure.stdout ?? "{}") as { halt?: { code?: string } };
          if (parsed.halt?.code === "OBSERVATION_NOT_TERMINAL_SUCCESS") {
            await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
            continue;
          }
          throw new Error(`Pool share apply failed: ${failure.stdout ?? ""}`, { cause: error });
        }
      }
      throw new Error("Pool share observation did not settle.");
    };
    const withoutOptIn = await exec(process.execPath, [resolve("apps/cli/dist/bin.js"), "apply", manifestPath,
      "--json", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath], {
      env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
    }).then(() => false, (error: unknown) => {
      const failure = error as { stdout?: string };
      expect(failure.stdout ?? "").not.toContain(seed);
      return (JSON.parse(failure.stdout ?? "{}") as { ok?: boolean }).ok === false;
    });
    expect(withoutOptIn).toBe(true);
    await apply();
    const { poolId } = deriveLiquidityPoolIdentity({ type: "native" }, { type: "issued", code: "TEST", issuer: address("issuer") });
    expect(await rpc.getPoolShareTrustlineEntry(address("holder"), poolId)).toMatchObject({ limitStroops: "1000000000", balanceStroops: "40000000" });
    const history = async () => {
      type History = { attempts: { stage: string; stepKind: string }[] };
      const document = JSON.parse(await readFile(evidencePath, "utf8")) as History & { history?: History };
      return document.history ?? document;
    };
    const first = await history();
    expect(first.attempts.filter((attempt) => attempt.stepKind === "poolOperation")).toHaveLength(2);
    expect(first.attempts.every((attempt) => attempt.stage === "success")).toBe(true);
    await apply();
    expect((await history()).attempts).toHaveLength(first.attempts.length);
    await writeFile(manifestPath, JSON.stringify({ ...operations, poolOperations: [
      { ...operations.poolOperations[0], maxAmountA: "4" }, operations.poolOperations[1],
    ] }));
    await expect(apply()).rejects.toThrow();
    expect((await history()).attempts).toHaveLength(first.attempts.length);
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);
