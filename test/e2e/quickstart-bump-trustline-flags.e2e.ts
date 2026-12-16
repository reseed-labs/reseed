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
const TEST_ONLY_E2E_ROOT_SEED = "reseed-test-only-e2e-bump-seed-do-not-use-in-prod";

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

describe("Phase 9 T1 — Disposable Quickstart bump/trustline-flags E2E", () => {
  let instance: DisposableQuickstartInstance;
  let workDir = "";
  let rpc: StellarRpcClient;
  let adminPk = "";
  let holderPk = "";

  beforeAll(async () => {
    instance = await startDisposableQuickstart("reseed-bump-trustline");
    activeInstances.add(instance);
    await instance.waitForReady();
    rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    adminPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED,
      network: "quickstart",
      alias: "admin",
    }).publicKey;
    holderPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED,
      network: "quickstart",
      alias: "holder",
    }).publicKey;
    workDir = await mkdtemp(join(tmpdir(), "reseed-bump-e2e-"));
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

  async function applyManifest(
    name: string,
    manifest: Record<string, unknown>,
  ): Promise<CliExecResult> {
    const manifestPath = join(workDir, `${name}.json`);
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    // Fresh evidence store per stage; re-invocation recovers pending
    // observations with the same store (mirrors the signer E2E suite).
    const evidenceStorePath = join(workDir, `evidence-${name}.json`);
    let result: CliExecResult | undefined;
    for (let attempt = 0; attempt < 8; attempt++) {
      result = await runCliSubprocess(
        [
          "apply",
          "--evidence-store",
          evidenceStorePath,
          manifestPath,
          "--rpc-url",
          instance.rpcUrl,
          "--friendbot-url",
          instance.friendbotUrl,
          "--json",
        ],
        { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED },
      );
      if (result.exitCode === CLI_EXIT_CODES.SUCCESS) {
        break;
      }
      // TEMP DEBUG: surface the failed transaction's op-level result XDR.
      try {
        const parsed = JSON.parse(result.stdout) as { halt?: { txHash?: string } };
        const txHash = parsed.halt?.txHash;
        if (txHash !== undefined) {
          const observation = await rpc.getTransactionStatus(txHash);
          console.log(`DEBUG_FAILED_TX ${txHash} resultXdr=${observation.resultXdr ?? "none"}`);
        }
      } catch {
        // best-effort debug only
      }
      const latest = await rpc.getLatestLedger();
      await instance.waitForNextLedgers(latest.sequence + 2, 60_000);
    }
    const latest = await rpc.getLatestLedger();
    await instance.waitForNextLedgers(latest.sequence + 2, 60_000);
    return result as CliExecResult;
  }

  function baseManifest(extra: Record<string, unknown>): Record<string, unknown> {
    return {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "admin", source: "derived", funding: { method: "friendbot" } },
        { alias: "holder", source: "derived", funding: { method: "friendbot" } },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      ...extra,
    };
  }

  it("bumps the account sequence to the absolute target in one apply", async () => {
    // Quickstart friendbot accounts start at sequence 2^36, so the target
    // must exceed it for the bump to be a real (submitted) bump.
    const result = await applyManifest(
      "bump",
      baseManifest({
        bumpSequences: [{ account: "admin", bumpTo: "100000000000" }],
      }),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.sequence).toBe("100000000000");
  });

  it("creates the trustline then sets its flags in dependency order", async () => {
    // Per-trustline clawbackEnabled is set automatically when the issuer has
    // the account-level clawback flag; SetTrustlineFlags can only CLEAR it
    // (pinned @stellar/stellar-sdk docs), so this stage sets the account flag,
    // creates the trustline, and authorizes it via setTrustlineFlags.
    const result = await applyManifest("trustline-flags", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          funding: { method: "friendbot" },
          options: { setFlags: ["clawbackEnabled"] },
        },
        { alias: "holder", source: "derived", funding: { method: "friendbot" } },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
      trustlineFlags: [
        { issuer: "admin", trustor: "holder", asset: "usdc", flags: { authorized: true } },
      ],
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const trustline = await rpc.getTrustlineEntry(holderPk, {
      type: "issued",
      code: "USDC",
      issuer: adminPk,
    });
    expect(trustline).not.toBeNull();
    if (trustline !== null) {
      // authorized bit set by the flags step, which the planner DAG ordered
      // strictly after trustline creation.
      expect(trustline.flags & 0b0001).toBe(0b0001);
    }
  });

  it("clears the trustline clawback flag via setTrustlineFlags", async () => {
    const result = await applyManifest("trustline-clawback-clear", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          funding: { method: "friendbot" },
          options: { setFlags: ["clawbackEnabled"] },
        },
        { alias: "holder", source: "derived", funding: { method: "friendbot" } },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
      trustlineFlags: [
        { issuer: "admin", trustor: "holder", asset: "usdc", flags: { clawbackEnabled: false } },
      ],
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const trustline = await rpc.getTrustlineEntry(holderPk, {
      type: "issued",
      code: "USDC",
      issuer: adminPk,
    });
    expect(trustline).not.toBeNull();
    if (trustline !== null) {
      expect(trustline.flags & 0b0100).toBe(0);
    }
  });

  it("re-applying the final manifest is idempotent", async () => {
    const result = await applyManifest("trustline-flags-again", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          funding: { method: "friendbot" },
          options: { setFlags: ["clawbackEnabled"] },
        },
        { alias: "holder", source: "derived", funding: { method: "friendbot" } },
      ],
      assets: [{ alias: "usdc", code: "USDC", issuer: "admin" }],
      trustlines: [{ account: "holder", asset: "usdc", limit: "100" }],
      trustlineFlags: [
        {
          issuer: "admin",
          trustor: "holder",
          asset: "usdc",
          flags: { authorized: true, clawbackEnabled: false },
        },
      ],
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const payload = JSON.parse(result.stdout) as {
      summary?: { present?: number; missing?: number; drifted?: number; unknown?: number };
    };
    expect(payload.summary?.missing ?? 0).toBe(0);
    expect(payload.summary?.drifted ?? 0).toBe(0);
  });
});
