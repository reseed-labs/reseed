import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CLI_EXIT_CODES } from "@reseed/cli";
import { StellarRpcClient, deriveAccountPublicKey } from "@reseed/stellar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startDisposableQuickstart,
  type DisposableQuickstartInstance,
} from "./quickstart-harness.js";

const execFileAsync = promisify(execFile);

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI_BIN_PATH = resolve(ROOT, "apps", "cli", "dist", "bin.js");

// Test-only root seed strictly for disposable Quickstart E2E tests.
const TEST_ONLY_E2E_ROOT_SEED = "reseed-test-only-e2e-path-seed-do-not-use-in-prod";

const activeInstances = new Set<DisposableQuickstartInstance>();
const tempDirs: string[] = [];

interface CliExecResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCliSubprocess(
  args: readonly string[],
  envOverrides: Readonly<Record<string, string | undefined>> = {},
  timeoutMs = 120_000,
): Promise<CliExecResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_BIN_PATH, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...envOverrides },
      timeout: timeoutMs,
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const execErr = err as { code?: unknown; stdout?: unknown; stderr?: unknown; killed?: unknown };
    if (typeof execErr.code === "number") {
      return {
        exitCode: execErr.code,
        stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
        stderr: typeof execErr.stderr === "string" ? execErr.stderr : "",
      };
    }
    const failure = err instanceof Error ? err : new Error(String(err));
    Object.assign(failure, {
      stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
      killed: execErr.killed === true,
    });
    throw failure;
  }
}

describe("Phase 9 T2 — Disposable Quickstart path payment E2E", () => {
  let instance: DisposableQuickstartInstance;
  let workDir = "";
  let rpc: StellarRpcClient;
  let receiverPk = "";

  beforeAll(async () => {
    instance = await startDisposableQuickstart("reseed-path-payments");
    activeInstances.add(instance);
    await instance.waitForReady();
    rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    receiverPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED,
      network: "quickstart",
      alias: "receiver",
    }).publicKey;
    workDir = await mkdtemp(join(tmpdir(), "reseed-path-e2e-"));
    tempDirs.push(workDir);
  });

  afterAll(async () => {
    for (const inst of activeInstances) {
      await inst.stop();
    }
    activeInstances.clear();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("executes strict-send and strict-receive transfers, then blocks duplicates", async () => {
    const manifestPath = join(workDir, "path-manifest.json");
    await writeFile(
      manifestPath,
      JSON.stringify(
        {
          version: 1,
          network: "quickstart",
          seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
          accounts: [
            { alias: "sender", source: "derived", funding: { method: "friendbot" } },
            { alias: "receiver", source: "derived", funding: { method: "friendbot" } },
          ],
          pathPayments: [
            {
              type: "strictSend",
              from: "sender",
              to: "receiver",
              sendAsset: "native",
              sendAmount: "5",
              destAsset: "native",
              destMin: "5",
            },
            {
              type: "strictReceive",
              from: "sender",
              to: "receiver",
              sendAsset: "native",
              sendMax: "6",
              destAsset: "native",
              destAmount: "4",
            },
          ],
        },
        null,
        2,
      ),
      "utf8",
    );
    const evidenceStorePath = join(workDir, "evidence.json");
    const args = [
      "apply",
      "--evidence-store",
      evidenceStorePath,
      manifestPath,
      "--rpc-url",
      instance.rpcUrl,
      "--friendbot-url",
      instance.friendbotUrl,
      "--allow-payments",
      "--json",
    ];

    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };
    // Stage 0: fund both accounts first so pre-payment balances are known.
    const fundManifestPath = join(workDir, "fund-manifest.json");
    await writeFile(
      fundManifestPath,
      JSON.stringify({
        version: 1,
        network: "quickstart",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "sender", source: "derived", funding: { method: "friendbot" } },
          { alias: "receiver", source: "derived", funding: { method: "friendbot" } },
        ],
      }),
      "utf8",
    );
    const funded = await runCliSubprocess(
      [
        "apply",
        "--evidence-store",
        join(workDir, "fund-evidence.json"),
        fundManifestPath,
        "--rpc-url",
        instance.rpcUrl,
        "--friendbot-url",
        instance.friendbotUrl,
        "--json",
      ],
      env,
    );
    expect(funded.exitCode, funded.stdout + funded.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const receiverBefore = await rpc.getAccountEntry(receiverPk);
    expect(receiverBefore).not.toBeNull();

    // Each live invocation may halt right after submitting while ledger
    // inclusion is still pending (single observation); re-invoking with the
    // same evidence store recovers read-only. Loop until terminal.
    let first = await runCliSubprocess(args, env);
    for (let attempt = 0; attempt < 12; attempt++) {
      if (
        first.exitCode !== CLI_EXIT_CODES.RPC_OR_IO_ERROR &&
        first.exitCode !== CLI_EXIT_CODES.SUCCESS
      ) {
        break;
      }
      const latestPending = await rpc.getLatestLedger();
      await instance.waitForNextLedgers(latestPending.sequence + 2, 60_000);
      first = await runCliSubprocess(args, env);
    }
    // Executed, but path payments remain unknown by design (no evidence
    // discharge yet): the CLI must report a reconciliation mismatch, never
    // silent success.
    expect(first.exitCode, first.stdout + first.stderr).toBe(
      CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
    );
    const firstJson = JSON.parse(first.stdout) as {
      submitted?: boolean;
      summary?: { unknown?: number };
    };
    expect(firstJson.summary?.unknown ?? 0).toBeGreaterThan(0);

    const latest = await rpc.getLatestLedger();
    await instance.waitForNextLedgers(latest.sequence + 2, 60_000);

    const receiverAfter = await rpc.getAccountEntry(receiverPk);
    expect(receiverAfter).not.toBeNull();
    const delta =
      BigInt(receiverAfter?.balanceStroops ?? "0") -
      BigInt(receiverBefore?.balanceStroops ?? "0");
    // Exactly 5 + 4 XLM: the receiver pays no fees and identity conversion
    // needs no offers.
    expect(delta).toBe(90_000_000n);

    // Re-invocation must not execute the same path payments again: the
    // recorded attempt identity is blocked by attempt history.
    const second = await runCliSubprocess(args, env);
    expect(second.exitCode).not.toBe(CLI_EXIT_CODES.SUCCESS);
    const latest2 = await rpc.getLatestLedger();
    await instance.waitForNextLedgers(latest2.sequence + 2, 60_000);
    const receiverFinal = await rpc.getAccountEntry(receiverPk);
    expect(BigInt(receiverFinal?.balanceStroops ?? "0")).toBe(
      BigInt(receiverAfter?.balanceStroops ?? "0"),
    );
  });
});
