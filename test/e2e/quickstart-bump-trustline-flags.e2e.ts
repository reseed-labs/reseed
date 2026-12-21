import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CLI_EXIT_CODES } from "@reseed-labs/cli";
import { validateAttemptHistory, type ManifestAccountFlagName } from "@reseed-labs/core";
import { STELLAR_ACCOUNT_FLAGS, StellarRpcClient, deriveAccountPublicKey } from "@reseed-labs/stellar";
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
    maxAttempts = 8,
  ): Promise<CliExecResult> {
    const manifestPath = join(workDir, `${name}.json`);
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
    // Fresh evidence store per stage; re-invocation recovers pending
    // observations with the same store (mirrors the signer E2E suite).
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
      if (maxAttempts === 1) return result;
      const latest = await rpc.getLatestLedger();
      await instance.waitForNextLedgers(latest.sequence + 2, 60_000);
      if (result.exitCode === CLI_EXIT_CODES.SUCCESS || attempt >= maxAttempts) return result;
    }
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
    // Account creation uses the ledger sequence, which advances while
    // Quickstart runs. Keep the target above plausible fixture sequences.
    const result = await applyManifest(
      "bump",
      baseManifest({
        bumpSequences: [{ account: "admin", bumpTo: "9000000000000000000" }],
      }),
    );
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry?.sequence).toBe("9000000000000000000");
  });

  function issuerManifest(alias: string, setFlags: readonly ManifestAccountFlagName[]) {
    return baseManifest({
      assets: [],
      accounts: [{
        alias,
        source: "derived",
        funding: { method: "friendbot" },
        ...(setFlags.length > 0 ? { options: { setFlags } } : {}),
      }],
    });
  }

  // #179: clawback requires revocability in the resulting state. Each row
  // starts with a separate issuer so a prior case cannot supply that flag.
  // https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
  const { required, revocable, clawbackEnabled } = STELLAR_ACCOUNT_FLAGS;
  it.each([
    { alias: "required-first", initial: 0, setFlags: ["required", "revocable"], expected: required | revocable },
    { alias: "required-last", initial: 0, setFlags: ["revocable", "required"], expected: required | revocable },
    { alias: "clawback-first", initial: 0, setFlags: ["clawbackEnabled", "revocable"], expected: clawbackEnabled | revocable },
    { alias: "clawback-last", initial: 0, setFlags: ["revocable", "clawbackEnabled"], expected: clawbackEnabled | revocable },
    { alias: "required-only", initial: 0, setFlags: ["required"], expected: required },
    { alias: "had-revocable-required", initial: revocable, setFlags: ["required", "revocable"], expected: required | revocable },
    { alias: "had-revocable-clawback", initial: revocable, setFlags: ["revocable", "clawbackEnabled"], expected: clawbackEnabled | revocable },
  ] as const)("converges $alias in one SetOptions operation and re-applies without sending", async ({
    alias, initial, setFlags, expected,
  }) => {
    const key = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED, network: "quickstart", alias,
    }).publicKey;
    const setup = await applyManifest(
      `setup-${alias}`,
      issuerManifest(alias, initial === 0 ? [] : ["revocable"]),
    );
    expect(setup.exitCode, setup.stdout + setup.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const before = await rpc.getAccountEntry(key);
    if (before === null) throw new Error("Expected a funded test issuer.");
    expect(before.flags).toBe(initial);

    const manifest = issuerManifest(alias, setFlags);
    const result = await applyManifest(alias, manifest);
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const after = await rpc.getAccountEntry(key);
    expect(after?.flags).toBe(expected);
    expect(after?.sequence).toBe((BigInt(before.sequence) + 1n).toString());

    // A CLI invocation can return pending before the ledger closes. Confirm
    // the single recorded hash through RPC after recovery with the same store.
    const evidencePath = join(workDir, `evidence-${alias}.json`);
    const evidence = await readFile(evidencePath, "utf8");
    const checked = validateAttemptHistory(JSON.parse(evidence), "quickstart");
    if (!checked.ok) throw new Error("Invalid issuer flag evidence.");
    expect(checked.history.attempts).toHaveLength(1);
    const [attempt] = checked.history.attempts;
    if (attempt === undefined) throw new Error("Missing issuer flag attempt.");
    expect(attempt).toMatchObject({
      sourceAccount: key, transactionSequence: after?.sequence, operationTypes: ["setOptions"],
    });
    expect(await rpc.getTransactionStatus(attempt.txHash)).toMatchObject({
      outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess",
    });

    const repeat = await applyManifest(alias, manifest, 1);
    expect(repeat.exitCode, repeat.stdout + repeat.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(JSON.parse(repeat.stdout)).toMatchObject({
      signed: false, submitted: false, summary: { missing: 0, drifted: 0, unknown: 0 },
    });
    expect(await rpc.getAccountEntry(key)).toEqual(after);
    expect(await readFile(evidencePath, "utf8")).toBe(evidence);
  });

  it("refuses invalid issuer flags before signing and permits clearing both together", async () => {
    const alias = "guarded-issuer";
    const key = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED, network: "quickstart", alias,
    }).publicKey;
    const setup = await applyManifest("guard-fund", issuerManifest(alias, []));
    expect(setup.exitCode, setup.stdout + setup.stderr).toBe(CLI_EXIT_CODES.SUCCESS);

    async function assertRefusal(name: string, options: Record<string, unknown>, flags: number) {
      const before = await rpc.getAccountEntry(key);
      expect(before?.flags).toBe(flags);
      const result = await applyManifest(name, baseManifest({
        assets: [],
        accounts: [{ alias, source: "derived", options }],
      }), 1);
      expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
      const payload = JSON.parse(result.stdout) as { diagnostics: { code: string }[] };
      expect(payload).toMatchObject({ signed: false, submitted: false });
      expect(payload.diagnostics.map((d) => d.code)).toContain("INVALID_RESULTING_ACCOUNT_FLAGS");
      expect(await rpc.getAccountEntry(key)).toEqual(before);
    }

    await assertRefusal("guard-enable", { setFlags: ["clawbackEnabled"] }, 0);
    const enable = await applyManifest("guard-both", issuerManifest(alias, ["clawbackEnabled", "revocable"]));
    expect(enable.exitCode, enable.stdout + enable.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    await assertRefusal("guard-clear", { clearFlags: ["revocable"] }, revocable | clawbackEnabled);
    const clear = await applyManifest("guard-clear-both", baseManifest({
      assets: [],
      accounts: [{ alias, source: "derived", options: { clearFlags: ["revocable", "clawbackEnabled"] } }],
    }));
    expect(clear.exitCode, clear.stdout + clear.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    expect((await rpc.getAccountEntry(key))?.flags).toBe(0);
  });

  it("prepares an already-revocable issuer for the trustline scenario", async () => {
    const result = await applyManifest("revocable", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          funding: { method: "friendbot" },
          options: { setFlags: ["revocable"] },
        },
      ],
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(CLI_EXIT_CODES.SUCCESS);
    const entry = await rpc.getAccountEntry(adminPk);
    expect(entry).not.toBeNull();
    // The specific AUTH_REVOCABLE bit must be enabled (the op would have
    // failed otherwise, but this proves the on-ledger state).
    expect((entry?.flags ?? 0) & STELLAR_ACCOUNT_FLAGS.revocable).toBe(
      STELLAR_ACCOUNT_FLAGS.revocable,
    );
  });

  it("creates the trustline then authorizes it in dependency order", async () => {
    // The setup intentionally exercises an issuer with an existing flag.
    const adminBefore = await rpc.getAccountEntry(adminPk);
    expect((adminBefore?.flags ?? 0) & STELLAR_ACCOUNT_FLAGS.revocable).toBe(
      STELLAR_ACCOUNT_FLAGS.revocable,
    );
    const result = await applyManifest("trustline-flags", {
      version: 1,
      network: "quickstart",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        {
          alias: "admin",
          source: "derived",
          funding: { method: "friendbot" },
          // AUTH_REQUIRED makes new trustlines unauthorized, so the
          // setTrustlineFlags authorized op below is a real change.
          options: { setFlags: ["required"] },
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
          options: { setFlags: ["revocable", "required"] },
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
    const payload = JSON.parse(result.stdout) as {
      summary?: { present?: number; missing?: number; drifted?: number; unknown?: number };
    };
    expect(payload.summary?.missing ?? 0).toBe(0);
    expect(payload.summary?.drifted ?? 0).toBe(0);
  });
});
