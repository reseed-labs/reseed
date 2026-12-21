import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";
import { deriveKnownAddressMap, derivePredictedClaimableBalanceIds } from "../../apps/cli/src/seed-helpers.js";
import { deriveAccountPublicKey, FriendbotClient, StellarRpcClient } from "@reseed-labs/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

const execFileAsync = promisify(execFile);
// Test-only seed for the disposable network.
const seed = "reseed-quickstart-clawback-test-only";

it("executes and recovers both clawback forms without repeating burns", async () => {
  const instance = await startDisposableQuickstart("reseed-clawback-cli");
  const dir = await mkdtemp(join(tmpdir(), "reseed-clawback-cli-"));
  try {
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const address = (alias: string) => deriveAccountPublicKey({ rootSeed: seed, network: "quickstart", alias }).publicKey;
    for (const alias of ["issuer", "holder"]) {
      await new FriendbotClient("quickstart", { friendbotUrl: instance.friendbotUrl }).fundAccount(address(alias));
    }
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    const manifestPath = join(dir, "manifest.json");
    let evidencePath = join(dir, "setup-evidence.json");
    const manifest = {
      version: 2, network: "quickstart", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "issuer", source: "derived", options: { setFlags: ["revocable", "clawbackEnabled"] } },
        { alias: "holder", source: "derived" }],
      assets: [{ alias: "credit", code: "TEST", issuer: "issuer" }],
      trustlines: [{ account: "holder", asset: "credit" }],
      payments: [{ alias: "fund", from: "issuer", to: "holder", asset: "credit", amount: "10" }],
    };
    const run = async (command: "apply" | "verify") => {
      for (let attempt = 0; attempt < 8; attempt++) {
        try {
          const result = await execFileAsync(process.execPath, [resolve("apps/cli/dist/bin.js"), command,
            manifestPath, "--json", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath,
            ...(command === "apply" ? ["--allow-payments"] : [])], {
            env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
          });
          expect(result.stdout + result.stderr).not.toContain(seed);
          return;
        } catch (error) {
          const failure = error as { stdout?: string; stderr?: string };
          expect((failure.stdout ?? "") + (failure.stderr ?? "")).not.toContain(seed);
          const output = JSON.parse(failure.stdout ?? "{}") as { halt?: { code?: string } };
          if (command === "apply" && output.halt?.code === "OBSERVATION_NOT_TERMINAL_SUCCESS") {
            await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
            try {
              await execFileAsync(process.execPath, [resolve("apps/cli/dist/bin.js"), "recover", "--resolve",
                "--network", "quickstart", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath, "--json"], {
                env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
              });
            } catch {
              // A later apply can observe a still-pending attempt again.
            }
            continue;
          }
          const status = await (async (): Promise<string> => {
            try {
              const result = await execFileAsync(process.execPath, [resolve("apps/cli/dist/bin.js"), "status",
                manifestPath, "--json", "--rpc-url", instance.rpcUrl, "--evidence-store", evidencePath], {
                env: { ...process.env, RESEED_TEST_SEED: seed }, timeout: 120_000,
              });
              return result.stdout;
            } catch (statusError) {
              return (statusError as { stdout?: string }).stdout ?? "";
            }
          })();
          throw new Error(`CLI failed: ${failure.stdout ?? ""} Status: ${status}`, { cause: error });
        }
      }
      throw new Error("Clawback observation did not settle.");
    };
    const write = async (value: unknown) => writeFile(manifestPath, JSON.stringify(value));
    const history = async (): Promise<{ attempts: { stepKind: string; stage: string }[] }> =>
      (JSON.parse(await readFile(evidencePath, "utf8")) as { history: { attempts: { stepKind: string; stage: string }[] } }).history;
    await write(manifest);
    await run("apply");
    evidencePath = join(dir, "operations-evidence.json");
    const withBalance = { ...manifest, payments: [], claimableBalances: [{ alias: "escrow", asset: "credit", amount: "2",
      claimants: [{ destination: "holder", predicate: { type: "unconditional" } }] }] };
    await write(withBalance);
    const balancePlan = validateAndBuildExecutionPlan(withBalance);
    const predicted = await derivePredictedClaimableBalanceIds(balancePlan, deriveKnownAddressMap(balancePlan.manifest, seed), rpc);
    expect(predicted.size).toBe(1);
    await run("apply");
    const withBurns = { ...withBalance, clawbacks: [
      { alias: "holder-burn", type: "asset", issuer: "issuer", from: "holder", asset: "credit", amount: "3" },
      { alias: "escrow-burn", type: "claimableBalance", issuer: "issuer", balance: "escrow" },
    ] };
    await write(withBurns);
    await run("apply");
    const first = await history();
    expect(first.attempts.filter((attempt) => attempt.stepKind === "clawback")).toHaveLength(2);
    expect(first.attempts.every((attempt) => attempt.stage === "success")).toBe(true);
    expect((await rpc.getTrustlineEntry(address("holder"), { type: "issued", code: "TEST", issuer: address("issuer") }))?.balanceStroops)
      .toBe("70000000");
    await write({ ...withBurns, payments: [] });
    await run("verify");
    await write(withBurns);
    await run("apply");
    expect((await history()).attempts).toHaveLength(first.attempts.length);
  } finally {
    await instance.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 300_000);
