import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CLI_EXIT_CODES, createFilesystemExecutorEvidenceStore, runCli } from "@reseed-labs/cli";
import { StellarRpcClient, deriveAccountPublicKey } from "@reseed-labs/stellar";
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

  async function settleLedgers(): Promise<void> {
    const latest = await rpc.getLatestLedger();
    await instance.waitForNextLedgers(latest.sequence + 2, 60_000);
  }

  async function writeManifest(name: string, manifest: Record<string, unknown>): Promise<string> {
    const path = join(workDir, `${name}.json`);
    await writeFile(path, JSON.stringify(manifest, null, 2), "utf8");
    return path;
  }

  function baseManifest(pathPayments: readonly Record<string, unknown>[]): Record<string, unknown> {
    return {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "sender", source: "derived", funding: { method: "friendbot" } },
        { alias: "receiver", source: "derived", funding: { method: "friendbot" } },
      ],
      pathPayments,
    };
  }

  // Only exact terminal evidence may discharge a path transfer.
  async function runPath(
    manifestPath: string,
    evidenceStorePath: string,
  ): Promise<CliExecResult> {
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
      "--write-checkpoint", evidenceStorePath + ".checkpoint.json",
      "--json",
    ];
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };
    return runCliSubprocess(args, env);
  }

  it("executes strict-send and strict-receive transfers exactly once each", async () => {
    // Stage 0: fund both accounts so pre-payment balances are known.
    const fundManifestPath = await writeManifest("fund", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "sender", source: "derived", funding: { method: "friendbot" } },
        { alias: "receiver", source: "derived", funding: { method: "friendbot" } },
      ],
    });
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
      { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED },
    );
    expect(funded.exitCode, funded.stdout + funded.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const receiverBefore = await rpc.getAccountEntry(receiverPk);
    expect(receiverBefore).not.toBeNull();

    // Strict send: 5 XLM, identity conversion (empty path needs no offers).
    const sendManifestPath = await writeManifest(
      "strict-send",
      baseManifest([
        {
          type: "strictSend",
          from: "sender",
          to: "receiver",
          sendAsset: "native",
          sendAmount: "5",
          destAsset: "native",
          destMin: "5",
        },
      ]),
    );
    const sendResult = await runPath(sendManifestPath, join(workDir, "send-evidence.json"));
    expect(sendResult.exitCode, sendResult.stdout + sendResult.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    await settleLedgers();
    const sendAgain = await runPath(sendManifestPath, join(workDir, "send-evidence.json"));
    expect(sendAgain.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(sendAgain.stdout)).toMatchObject({ signed: false, submitted: false,
      verification: { paymentEvidenceDischarge: { discharged: true } } });
    const afterSend = await rpc.getAccountEntry(receiverPk);
    expect(
      BigInt(afterSend?.balanceStroops ?? "0") - BigInt(receiverBefore?.balanceStroops ?? "0"),
    ).toBe(50_000_000n);

    // Strict receive: exactly 4 XLM delivered (sendMax 6 is an upper bound).
    const receiveManifestPath = await writeManifest(
      "strict-receive",
      baseManifest([
        {
          type: "strictReceive",
          from: "sender",
          to: "receiver",
          sendAsset: "native",
          sendMax: "6",
          destAsset: "native",
          destAmount: "4",
        },
      ]),
    );
    const receiveResult = await runPath(
      receiveManifestPath,
      join(workDir, "receive-evidence.json"),
    );
    expect(receiveResult.exitCode, receiveResult.stdout + receiveResult.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    await settleLedgers();
    const afterReceive = await rpc.getAccountEntry(receiverPk);
    expect(
      BigInt(afterReceive?.balanceStroops ?? "0") - BigInt(afterSend?.balanceStroops ?? "0"),
    ).toBe(40_000_000n);

    const checkpoint = join(workDir, "receive-evidence.json.checkpoint.json");
    const beforeConflict = await readFile(checkpoint, "utf8");
    expect(JSON.parse(receiveResult.stdout)).toMatchObject({ checkpointWrittenTo: checkpoint });
    // A further invocation must not transfer anything again.
    const again = await runCliSubprocess(
      [
        "apply",
        "--evidence-store",
        join(workDir, "receive-evidence.json"),
        receiveManifestPath,
        "--rpc-url",
        instance.rpcUrl,
        "--friendbot-url",
        instance.friendbotUrl,
        "--allow-payments",
        "--json",
      ],
      { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED },
    );
    expect(again.exitCode, again.stdout + again.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(again.stdout)).toMatchObject({
      signed: false, submitted: false, verification: {
        ledgerConverged: false, paymentEvidenceDischarge: { applicable: true, discharged: true },
      },
    });
    const changed = await writeManifest("changed", baseManifest([{
      type: "strictReceive", from: "sender", to: "receiver", sendAsset: "native",
      sendMax: "7", destAsset: "native", destAmount: "4",
    }]));
    const conflict = await runPath(changed, join(workDir, "receive-evidence.json"));
    expect(conflict.exitCode).not.toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(conflict.stdout)).toMatchObject({ signed: false, submitted: false });
    await settleLedgers();
    expect(await readFile(checkpoint, "utf8")).toBe(beforeConflict);
    const afterAgain = await rpc.getAccountEntry(receiverPk);
    expect(BigInt(afterAgain?.balanceStroops ?? "0")).toBe(
      BigInt(afterReceive?.balanceStroops ?? "0"),
    );
  });

  it("recovers a lost send response by the original hash without a second transfer", async () => {
    const fund = await writeManifest("recovery-fund", baseManifest([]));
    const funded = await runPath(fund, join(workDir, "recovery-fund-evidence.json"));
    expect(funded.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    await settleLedgers();
    const before = await rpc.getAccountEntry(receiverPk);
    const manifest = await writeManifest("recovery", baseManifest([{
      type: "strictSend", from: "sender", to: "receiver", sendAsset: "native",
      sendAmount: "2", destAsset: "native", destMin: "2",
    }]));
    const store = join(workDir, "recovery-evidence.json");
    const checkpoint = store + ".checkpoint.json";
    // Test-only interruption. Submit to the real disposable ledger, then
    // lose the response and block observation until the next process.
    const interrupted = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const send = interrupted.sendSignedTransaction.bind(interrupted);
    let sendCalls = 0;
    let originalHash: string | undefined;
    interrupted.sendSignedTransaction = async (input) => {
      sendCalls += 1;
      if (sendCalls > 1) throw new Error("Unexpected retry");
      const result = await send(input);
      originalHash = result.txHash;
      throw new Error("Test-only lost submission response");
    };
    interrupted.getTransactionStatus = () => Promise.reject(new Error("Test-only observation outage"));
    const exit = await runCli([
      "apply", "--evidence-store", store, manifest, "--rpc-url", instance.rpcUrl,
      "--friendbot-url", instance.friendbotUrl, "--allow-payments", "--write-checkpoint", checkpoint, "--json",
    ], { stdout: () => {}, stderr: () => {} }, {
      env: { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED }, createRpcClient: () => interrupted,
    });
    expect(exit).not.toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendCalls).toBe(1);
    expect(originalHash).toMatch(/^[a-f0-9]{64}$/);
    await expect(readFile(checkpoint)).rejects.toMatchObject({ code: "ENOENT" });
    const journal = createFilesystemExecutorEvidenceStore({ path: store, network: "quickstart" });
    expect((await journal.load()).attempts).toMatchObject([{ txHash: originalHash, stage: "ambiguous" }]);
    await settleLedgers();
    const retry = await runPath(manifest, store);
    expect(retry.exitCode, retry.stdout + retry.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(retry.stdout)).toMatchObject({
      signed: false, submitted: false, checkpointWrittenTo: checkpoint,
      verification: { paymentEvidenceDischarge: { discharged: true } },
    });
    expect((await journal.load()).attempts).toMatchObject([{ txHash: originalHash, stage: "success" }]);
    await settleLedgers();
    const after = await rpc.getAccountEntry(receiverPk);
    expect(BigInt(after?.balanceStroops ?? "0") - BigInt(before?.balanceStroops ?? "0")).toBe(20_000_000n);
  });
});
