import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CLI_EXIT_CODES } from "@reseed-labs/cli";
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
const TEST_ONLY_E2E_ROOT_SEED = "reseed-test-only-e2e-signer-seed-do-not-use-in-prod";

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

describe("Phase 8 — Disposable Quickstart signer convergence E2E", () => {
  let instance: DisposableQuickstartInstance;
  let workDir = "";
  let rpc: StellarRpcClient;
  let adminPk = "";
  let holderPk = "";

  beforeAll(async () => {
    instance = await startDisposableQuickstart("reseed-signer-convergence");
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
    workDir = await mkdtemp(join(tmpdir(), "reseed-signer-e2e-"));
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
    maxAttempts = 8,
  ): Promise<CliExecResult> {
    const manifestPath = join(workDir, `${name}.json`);
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    // Fresh evidence store per stage: each stage is a distinct operator
    // intent with a changed payload, which the ADR-0007 identity model
    // blocks under a prior stage's store by design. Within a stage,
    // re-invocation recovers pending observations with the same store
    // (mirrors quickstart-reset-recovery.e2e.ts), so loop until success.
    const evidenceStorePath = join(workDir, `evidence-${name}.json`);
    for (let attempt = 1; ; attempt++) {
      const result = await runCliSubprocess(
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
      const latest = await rpc.getLatestLedger();
      await instance.waitForNextLedgers(latest.sequence + 2, 60_000);
      if (result.exitCode === CLI_EXIT_CODES.SUCCESS || attempt >= maxAttempts) {
        return result;
      }
    }
  }

  function baseAccounts(options: Record<string, unknown>): Record<string, unknown>[] {
    return [
      {
        alias: "admin",
        source: "derived",
        funding: { method: "friendbot" },
        options,
      },
      { alias: "holder", source: "derived", funding: { method: "friendbot" } },
    ];
  }

  it("fills 20 signer slots and refuses a temporary 21st signer before submission", async () => {
    const key = (alias: string) => deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED, network: "quickstart", alias,
    }).publicKey;
    const signer = (index: number, weight: number) => ({
      type: "ed25519PublicKey", publicKey: key(`slot-${String(index)}`), weight,
    });
    const manifest = (signers: ReturnType<typeof signer>[]) => ({
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "capacity", source: "derived", funding: { method: "friendbot" }, options: { signers } }],
    });
    const setup = await applyManifest("fill-slots", manifest(Array.from({ length: 20 }, (_, i) => signer(i, 1))));
    expect(setup.exitCode, setup.stdout + setup.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const before = await rpc.getAccountEntry(key("capacity"));
    expect(before?.signers).toHaveLength(20);
    const result = await applyManifest("replace-at-capacity", manifest([signer(0, 0), signer(20, 1)]), 1);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    const payload = JSON.parse(result.stdout) as { diagnostics: { code: string }[] };
    expect(payload).toMatchObject({ signed: false, submitted: false });
    expect(payload.diagnostics.map((d) => d.code)).toContain("SIGNER_LOCKOUT_RISK");
    expect(await rpc.getAccountEntry(key("capacity"))).toEqual(before);
  });

  it("converges signer, thresholds, homeDomain, and inflationDest in one apply", async () => {
    const result = await applyManifest("converge", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: baseAccounts({
        signers: [{ type: "account", alias: "holder", weight: 5 }],
        thresholds: { high: 5 },
        homeDomain: "converged.example",
        inflationDest: "holder",
      }),
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry).not.toBeNull();
    if (entry !== null) {
      // Master removal is a separate apply below: including the holder
      // signature in this envelope for the final stage would surplus at
      // earlier threshold-0 stages (txBadAuthExtra).
      expect(entry.thresholds.masterWeight).toBe(1);
      expect(entry.thresholds.high).toBe(5);
      expect(entry.homeDomain).toBe("converged.example");
      expect(entry.inflationDest).toBe(holderPk);
      expect(
        entry.signers.some((signer) => signer.type === "ed25519" && signer.key === holderPk && signer.weight === 5),
      ).toBe(true);
    }
  });

  it("preserves master weight when a later sequence bump would lose its signer", async () => {
    const before = await rpc.getAccountEntry(adminPk);
    if (before === null) throw new Error("Expected the converged test-only source.");
    const result = await applyManifest("protect-bump", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: baseAccounts({ thresholds: { masterWeight: 0 } }),
      bumpSequences: [{ account: "admin", bumpTo: String(BigInt(before.sequence) + 100n) }],
    }, 1);
    expect(result.exitCode).not.toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(result.stdout)).toMatchObject({ signed: false, submitted: false });
    expect(await rpc.getAccountEntry(adminPk)).toEqual(before);
  });

  it("removes master weight authorized by the co-signer alone", async () => {
    const result = await applyManifest("remove-master", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: baseAccounts({ thresholds: { masterWeight: 0 } }),
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.thresholds.masterWeight).toBe(0);
    expect(entry?.thresholds.high).toBe(5);
  });

  it("executes the next change with the co-signer alone (master weight 0)", async () => {
    const result = await applyManifest("rotate-home-domain", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: baseAccounts({ homeDomain: "rotated.example" }),
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.homeDomain).toBe("rotated.example");
    expect(entry?.thresholds.masterWeight).toBe(0);
  });

  const removeSigner = {
    version: 1,
    network: "quickstart",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: baseAccounts({
      thresholds: { high: 0 },
      signers: [{ type: "account", alias: "holder", weight: 0 }],
    }),
  };

  it("refuses to remove the last signer even when high drops to zero", async () => {
    const before = await rpc.getAccountEntry(adminPk);
    expect(before?.thresholds.masterWeight).toBe(0);
    expect(before?.signers).toEqual([{ type: "ed25519", key: holderPk, weight: 5 }]);
    const result = await applyManifest("remove-signer", removeSigner, 1);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    const payload = JSON.parse(result.stdout) as { diagnostics: { code: string }[] };
    expect(payload).toMatchObject({ signed: false, submitted: false });
    expect(payload.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SIGNER_LOCKOUT_RISK", severity: "error" }),
    );
    // Compare the entire decoded account, including sequence, thresholds and signers.
    expect(await rpc.getAccountEntry(adminPk)).toEqual(before);
  });

  it("restores master weight using the co-signer before retiring it", async () => {
    const result = await applyManifest("restore-master", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: baseAccounts({ thresholds: { masterWeight: 1 } }),
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.thresholds.masterWeight).toBe(1);
    expect(entry?.thresholds.high).toBe(5);
  });

  it("removes the co-signer (weight 0) authorized by its pre-removal weight", async () => {
    const result = await applyManifest("remove-signer", removeSigner);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.thresholds.masterWeight).toBe(1);
    expect(entry?.thresholds.high).toBe(0);
    expect(entry?.signers).toEqual([]);
  });

  const finalManifest = {
    ...removeSigner,
    accounts: baseAccounts({
      thresholds: { high: 0, masterWeight: 1 },
      signers: [{ type: "account", alias: "holder", weight: 0 }],
      homeDomain: "restored.example",
    }),
  };

  it("authorizes a fresh domain change with the restored master alone", async () => {
    const before = await rpc.getAccountEntry(adminPk);
    expect(before?.homeDomain).toBe("rotated.example");
    const result = await applyManifest("restored-domain", finalManifest);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const after = await rpc.getAccountEntry(adminPk);
    expect(after?.homeDomain).toBe("restored.example");
    expect(after?.sequence).not.toBe(before?.sequence);
    expect(after?.signers).toEqual([]);
  });

  it("re-applies the final manifest without changing sequence", async () => {
    const before = await rpc.getAccountEntry(adminPk);
    expect(before?.homeDomain).toBe("restored.example");
    const result = await applyManifest("restored-domain", finalManifest, 1);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(result.stdout)).toMatchObject({
      signed: false,
      submitted: false,
      summary: { missing: 0, drifted: 0, unknown: 0 },
    });
    expect(await rpc.getAccountEntry(adminPk)).toEqual(before);
  });
});
