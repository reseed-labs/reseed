import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { CLI_EXIT_CODES } from "@reseed-labs/cli";
import { detectNetworkReset, validateAttemptHistory, type LedgerCheckpoint } from "@reseed-labs/core";
import {
  StellarRpcClient,
  deriveAccountPublicKey,
  getExpectedPassphrase,
} from "@reseed-labs/stellar";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  startDisposableQuickstart,
  type DisposableQuickstartInstance,
} from "./quickstart-harness.js";

const execFileAsync = promisify(execFile);

const ROOT = resolve(import.meta.dirname, "..", "..");
const CLI_BIN_PATH = resolve(ROOT, "apps", "cli", "dist", "bin.js");
const QUICKSTART_PASSPHRASE = getExpectedPassphrase("quickstart");

// Test-only root seed and fake secret string strictly for disposable Quickstart E2E tests.
const TEST_ONLY_E2E_ROOT_SEED = "reseed-test-only-e2e-quickstart-seed-do-not-use-in-prod";
const TEST_ONLY_E2E_FAKE_SECRET = `S${"E".repeat(55)}`;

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
  timeoutMs = 60_000,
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
    // Non-exit-code failures (e.g. subprocess timeout kill): preserve any
    // captured stdout on the thrown error so callers can diagnose them.
    const failure = err instanceof Error ? err : new Error(String(err));
    Object.assign(failure, {
      stdout: typeof execErr.stdout === "string" ? execErr.stdout : "",
      killed: execErr.killed === true,
    });
    throw failure;
  }
}

async function createTempWorkspace(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-e2e-"));
  tempDirs.push(dir);
  return dir;
}

async function launchTrackedQuickstart(label: string): Promise<DisposableQuickstartInstance> {
  const instance = await startDisposableQuickstart(label);
  activeInstances.add(instance);
  return instance;
}

async function destroyTrackedQuickstart(instance: DisposableQuickstartInstance): Promise<void> {
  await instance.stop();
  activeInstances.delete(instance);
}

describe("Task 11 — Disposable Stellar Quickstart E2E Suite", () => {
  let workDir = "";
  let friendbotManifestPath = "";
  let multiLayerManifestPath = "";
  let paymentManifestPath = "";
  let baselineCheckpointPath = "";
  let recoveredCheckpointPath = "";
  let evidenceStorePath = "";

  let qsOne: DisposableQuickstartInstance;
  let preResetDeployerPk = "";
  let preResetUserPk = "";
  let baselineCheckpointRaw = "";
  let preResetCheckpoint: LedgerCheckpoint;

  beforeAll(async () => {
    workDir = await createTempWorkspace();
    friendbotManifestPath = join(workDir, "friendbot-manifest.json");
    multiLayerManifestPath = join(workDir, "multi-layer-manifest.json");
    paymentManifestPath = join(workDir, "payment-manifest.json");
    baselineCheckpointPath = join(workDir, "baseline-checkpoint.json");
    recoveredCheckpointPath = join(workDir, "recovered-checkpoint.json");
    evidenceStorePath = join(workDir, "evidence.json");

    preResetDeployerPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED,
      network: "quickstart",
      alias: "deployer",
    }).publicKey;
    preResetUserPk = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_E2E_ROOT_SEED,
      network: "quickstart",
      alias: "faucet-user",
    }).publicKey;

    await writeFile(
      friendbotManifestPath,
      JSON.stringify(
        {
          version: 1,
          network: "quickstart",
          seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
          accounts: [
            { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
            { alias: "faucet-user", source: "derived", funding: { method: "friendbot" } },
          ],
        },
        null,
        2,
      ),
    );

    await writeFile(
      multiLayerManifestPath,
      JSON.stringify(
        {
          version: 1,
          network: "quickstart",
          seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
          accounts: [
            { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
            {
              alias: "issuer",
              source: "derived",
              funding: { method: "createAccount", from: "deployer", startingBalance: "25" },
              options: { homeDomain: "reseed.local" },
            },
          ],
          assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
          trustlines: [{ account: "deployer", asset: "usdc", limit: "1000" }],
          sacs: [{ asset: "usdc", source: "deployer" }],
        },
        null,
        2,
      ),
    );

    await writeFile(
      paymentManifestPath,
      JSON.stringify(
        {
          version: 1,
          network: "quickstart",
          seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
          accounts: [
            { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
            { alias: "faucet-user", source: "derived", funding: { method: "friendbot" } },
          ],
          payments: [
            { from: "deployer", to: "faucet-user", asset: "native", amount: "5" },
          ],
        },
        null,
        2,
      ),
    );

    qsOne = await launchTrackedQuickstart("primary");
    await qsOne.waitForReady({ minLedgerSequence: 1 });
  });

  afterAll(async () => {
    await Promise.all([...activeInstances].map((inst) => inst.stop()));
    activeInstances.clear();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        await rm(dir, { recursive: true, force: true });
      }
    }
  });

  it("Scenario 1: validates, plans, reconciles, funds via Friendbot, verifies via RPC, and enforces unsigned limits", async () => {
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };

    // 1. Validate offline
    const validateRes = await runCliSubprocess(["validate", friendbotManifestPath, "--json"], env);
    expect(validateRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const validateJson = JSON.parse(validateRes.stdout) as { ok: boolean; network: string };
    expect(validateJson.ok).toBe(true);
    expect(validateJson.network).toBe("quickstart");

    // 2. Plan offline
    const planRes = await runCliSubprocess(["plan", friendbotManifestPath, "--json"], env);
    expect(planRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const planJson = JSON.parse(planRes.stdout) as { steps: { id: string }[] };
    expect(planJson.steps.map((s) => s.id)).toEqual(["account:deployer", "account:faucet-user"]);

    // 3. Initial verify detects missing accounts before seeding
    const initialVerify = await runCliSubprocess(
      ["verify", friendbotManifestPath, "--rpc-url", qsOne.rpcUrl, "--json"],
      env,
    );
    expect(initialVerify.exitCode).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    const initialVerifyJson = JSON.parse(initialVerify.stdout) as {
      summary: { present: number; missing: number };
    };
    expect(initialVerifyJson.summary.present).toBe(0);
    expect(initialVerifyJson.summary.missing).toBe(2);

    // 4. Dry-run seed produces plan without funding on ledger
    const dryRunSeed = await runCliSubprocess(
      [
        "seed",
        friendbotManifestPath,
        "--dry-run",
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        qsOne.friendbotUrl,
        "--json",
      ],
      env,
    );
    expect(dryRunSeed.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const dryJson = JSON.parse(dryRunSeed.stdout) as {
      mode: string;
      signed: boolean;
      submitted: boolean;
      friendbotExecutions: unknown[];
    };
    expect(dryJson.mode).toBe("dry-run");
    expect(dryJson.signed).toBe(false);
    expect(dryJson.submitted).toBe(false);
    expect(dryJson.friendbotExecutions).toEqual([]);

    // 5. Live Friendbot seed funds both derived accounts (handling Quickstart 502/503 warmup automatically)
    const liveSeed = await runCliSubprocess(
      [
        "seed",
        "--evidence-store",
        evidenceStorePath,
        friendbotManifestPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        qsOne.friendbotUrl,
        "--json",
      ],
      env,
    );
    expect(liveSeed.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const liveSeedJson = JSON.parse(liveSeed.stdout) as {
      ok: boolean;
      summary: { present: number; missing: number };
      friendbotExecutions: { alias: string; status: string }[];
    };
    expect(liveSeedJson.ok).toBe(true);
    expect(liveSeedJson.summary.present).toBe(2);
    expect(liveSeedJson.summary.missing).toBe(0);
    expect(liveSeedJson.friendbotExecutions).toHaveLength(2);
    expect(liveSeedJson.friendbotExecutions.every((f) => f.status === "funded_and_verified")).toBe(
      true,
    );

    // 6. Confirm both accounts exist on ledger directly through StellarRpcClient
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: qsOne.rpcUrl });
    const [deployerEntry, userEntry] = await Promise.all([
      rpc.getAccountEntry(preResetDeployerPk),
      rpc.getAccountEntry(preResetUserPk),
    ]);
    expect(deployerEntry?.accountId).toBe(preResetDeployerPk);
    expect(userEntry?.accountId).toBe(preResetUserPk);

    // 7. Extended multi-layer manifest generates unsigned XDR envelopes under --dry-run.
    // Live mode executes supported steps through the composition and halts at
    // the unsupported SAC step with UNSUPPORTED_EXECUTION (7). Each live
    // invocation may halt after submitting a step whose ledger inclusion is
    // still pending (single observation); re-invoking the CLI recovers via
    // read-only observation, so loop until the SAC halt surfaces.
    const dryMulti = await runCliSubprocess(
      [
        "seed",
        multiLayerManifestPath,
        "--dry-run",
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        qsOne.friendbotUrl,
        "--json",
      ],
      env,
    );
    expect(dryMulti.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const dryMultiJson = JSON.parse(dryMulti.stdout) as {
      signed: boolean;
      submitted: boolean;
      unsignedTransactions: {
        stepId: string;
        actionKind: string;
        status: string;
        transactions: { signed: boolean; submitted: boolean; transactionXdr: string }[];
      }[];
    };
    expect(dryMultiJson.signed).toBe(false);
    expect(dryMultiJson.submitted).toBe(false);
    const createStep = dryMultiJson.unsignedTransactions.find((u) => u.stepId === "account:issuer");
    expect(createStep?.status).toBe("built");
    expect(createStep?.transactions[0]?.signed).toBe(false);
    expect(createStep?.transactions[0]?.submitted).toBe(false);

    let liveMulti: Awaited<ReturnType<typeof runCliSubprocess>> | undefined;
    for (let attempt = 0; attempt < 8; attempt++) {
      liveMulti = await runCliSubprocess(
        [
          "seed",
          "--evidence-store",
          evidenceStorePath,
          multiLayerManifestPath,
          "--rpc-url",
          qsOne.rpcUrl,
          "--friendbot-url",
          qsOne.friendbotUrl,
          "--json",
        ],
        env,
      );
      if (liveMulti.exitCode === CLI_EXIT_CODES.UNSUPPORTED_EXECUTION) break;
      // Wait for ledger inclusion so the next invocation's recovery
      // observation can prove the previously submitted transaction.
      const latest = await rpc.getLatestLedger();
      await qsOne.waitForNextLedgers(latest.sequence + 2, 60_000);
    }
    expect(liveMulti?.exitCode).toBe(CLI_EXIT_CODES.UNSUPPORTED_EXECUTION);
    const liveMultiJson = JSON.parse(liveMulti?.stdout ?? "{}") as {
      diagnostics: { code: string }[];
    };
    expect(liveMultiJson.diagnostics.some((d) => d.code === "UNSUPPORTED_OPERATION")).toBe(true);
  });

  it("Scenario 2: repeated seeding is idempotent and does not re-fund or alter ledger accounts", async () => {
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: qsOne.rpcUrl });
    const [beforeDeployer, beforeUser] = await Promise.all([
      rpc.getAccountEntry(preResetDeployerPk),
      rpc.getAccountEntry(preResetUserPk),
    ]);
    expect(beforeDeployer).not.toBeNull();
    expect(beforeUser).not.toBeNull();

    // Canonical `apply` exercises the same pipeline as the deprecated `seed` alias.
    const repeatSeed = await runCliSubprocess(
      [
        "apply",
        "--evidence-store",
        evidenceStorePath,
        friendbotManifestPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        qsOne.friendbotUrl,
        "--json",
      ],
      env,
    );
    expect(repeatSeed.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const repeatJson = JSON.parse(repeatSeed.stdout) as {
      ok: boolean;
      friendbotExecutions: unknown[];
      summary: { present: number; missing: number; drifted: number; unknown: number };
    };
    expect(repeatJson.ok).toBe(true);
    expect(repeatJson.friendbotExecutions).toEqual([]);
    expect(repeatJson.summary).toMatchObject({
      present: 2,
      missing: 0,
      drifted: 0,
      unknown: 0,
    });

    const [afterDeployer, afterUser] = await Promise.all([
      rpc.getAccountEntry(preResetDeployerPk),
      rpc.getAccountEntry(preResetUserPk),
    ]);
    expect(afterDeployer).toEqual(beforeDeployer);
    expect(afterUser).toEqual(beforeUser);
  });

  it("Scenarios 3 & 4: detects Quickstart reset without clobbering checkpoint and recovers deterministic identities", async () => {
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };

    // Ensure Container 1 advances safely past typical startup ledger (~12) so post-reset ledger
    // is strictly below or equal to baseline rather than overtaking before readiness completes.
    const rpcOne = new StellarRpcClient("quickstart", { rpcUrl: qsOne.rpcUrl });
    const latestOne = await rpcOne.getLatestLedger();
    await qsOne.waitForNextLedgers(Math.max(20, latestOne.sequence + 1), 120_000);

    // Save baseline checkpoint on Container 1
    const saveCp = await runCliSubprocess(
      [
        "verify",
        friendbotManifestPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--write-checkpoint",
        baselineCheckpointPath,
        "--json",
      ],
      env,
    );
    expect(saveCp.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    baselineCheckpointRaw = await readFile(baselineCheckpointPath, "utf8");
    preResetCheckpoint = JSON.parse(baselineCheckpointRaw) as LedgerCheckpoint;
    expect(preResetCheckpoint.ledgerSequence).toBeGreaterThanOrEqual(20);

    // Destroy Container 1 and start disposable Container 2 (full ledger wipe/reset)
    await destroyTrackedQuickstart(qsOne);
    const qsTwo = await launchTrackedQuickstart("reset");
    qsOne = qsTwo;
    await qsTwo.waitForReady({ minLedgerSequence: 1 });

    // Scenario 3: Reset detected cleanly via verify + plan + seed, and baseline file is NOT overwritten
    const resetVerify = await runCliSubprocess(
      [
        "verify",
        friendbotManifestPath,
        "--rpc-url",
        qsTwo.rpcUrl,
        "--checkpoint",
        baselineCheckpointPath,
        "--write-checkpoint",
        baselineCheckpointPath,
        "--json",
      ],
      env,
    );
    expect(resetVerify.exitCode, `resetVerify stdout: ${resetVerify.stdout}`).toBe(
      CLI_EXIT_CODES.RESET_DETECTED,
    );
    const resetVerifyJson = JSON.parse(resetVerify.stdout) as {
      ok: boolean;
      checkpointWrittenTo?: string;
      resetDetection: { status: string; reasonCode: string };
      summary: { present: number; missing: number };
      diagnostics: { code: string }[];
    };
    expect(resetVerifyJson.ok).toBe(false);
    expect(resetVerifyJson.checkpointWrittenTo).toBeUndefined();
    expect(["suspected_reset", "conflicting_history_detected"]).toContain(
      resetVerifyJson.resetDetection.status,
    );
    expect(resetVerifyJson.summary.missing).toBe(2);
    expect(
      resetVerifyJson.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED"),
    ).toBe(true);
    expect(await readFile(baselineCheckpointPath, "utf8")).toBe(baselineCheckpointRaw);

    const resetSeedAbort = await runCliSubprocess(
      [
        "seed",
        "--evidence-store",
        evidenceStorePath,
        friendbotManifestPath,
        "--rpc-url",
        qsTwo.rpcUrl,
        "--friendbot-url",
        qsTwo.friendbotUrl,
        "--checkpoint",
        baselineCheckpointPath,
        "--json",
      ],
      env,
    );
    expect(resetSeedAbort.exitCode).toBe(CLI_EXIT_CODES.RESET_DETECTED);

    // Scenario 4: Reconcile and recover against reset Container 2, confirming identical deterministic public keys
    const preRecoveryVerify = await runCliSubprocess(
      ["verify", friendbotManifestPath, "--rpc-url", qsTwo.rpcUrl, "--json"],
      env,
    );
    expect(preRecoveryVerify.exitCode).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);

    const recoverySeed = await runCliSubprocess(
      [
        "seed",
        "--evidence-store",
        evidenceStorePath,
        friendbotManifestPath,
        "--rpc-url",
        qsTwo.rpcUrl,
        "--friendbot-url",
        qsTwo.friendbotUrl,
        "--checkpoint",
        baselineCheckpointPath,
        "--accept-reset",
        "--write-checkpoint",
        recoveredCheckpointPath,
        "--json",
      ],
      env,
    );
    expect(recoverySeed.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);

    const postRecoveryVerify = await runCliSubprocess(
      [
        "verify",
        friendbotManifestPath,
        "--rpc-url",
        qsTwo.rpcUrl,
        "--checkpoint",
        recoveredCheckpointPath,
        "--json",
      ],
      env,
    );
    expect(postRecoveryVerify.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const postRecoveryJson = JSON.parse(postRecoveryVerify.stdout) as {
      ok: boolean;
      steps: { id: string; status: string; targetAddress?: string }[];
      resetDetection: { status: string };
    };
    expect(postRecoveryJson.ok).toBe(true);
    expect(postRecoveryJson.resetDetection.status).toBe("not_detected");
    expect(postRecoveryJson.steps.find((s) => s.id === "account:deployer")?.targetAddress).toBe(
      preResetDeployerPk,
    );
    expect(postRecoveryJson.steps.find((s) => s.id === "account:faucet-user")?.targetAddress).toBe(
      preResetUserPk,
    );
  });

  it("Scenario 5: handles RPC/Friendbot unavailability, invalid checkpoints, inconclusive resets, unknown payments, and redacts secrets", async () => {
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };
    const invalidCpPath = join(workDir, "invalid-checkpoint.json");
    const skipPaymentCpPath = join(workDir, "skip-payment-cp.json");
    const inlineSecretManifestPath = join(workDir, "inline-secret-manifest.json");
    await writeFile(invalidCpPath, "{ invalid json");
    await writeFile(
      inlineSecretManifestPath,
      JSON.stringify({
        version: 1,
        network: "quickstart",
        seed: { mode: "inlineTestSeed", value: TEST_ONLY_E2E_FAKE_SECRET, testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );

    // 1. Unreachable RPC endpoint -> RPC_OR_IO_ERROR (4) with sanitized output
    const deadRpcUrl = "http://127.0.0.1:1/rpc";
    const rpcDown = await runCliSubprocess(
      ["verify", friendbotManifestPath, "--rpc-url", deadRpcUrl, "--json"],
      env,
    );
    expect(rpcDown.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(rpcDown.stdout).not.toContain(TEST_ONLY_E2E_ROOT_SEED);

    // 2. Unreachable Friendbot endpoint (with fresh unfunded manifest account) -> RPC_OR_IO_ERROR (4)
    const freshAccountManifest = join(workDir, "unfunded-fresh.json");
    await writeFile(
      freshAccountManifest,
      JSON.stringify({
        version: 1,
        network: "quickstart",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "fresh-e2e-acct", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    const fbDown = await runCliSubprocess(
      [
        "seed",
        "--evidence-store",
        evidenceStorePath,
        freshAccountManifest,
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        "http://127.0.0.1:1/friendbot",
        "--json",
      ],
      env,
    );
    expect(fbDown.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    // 3. Invalid checkpoint file -> RPC_OR_IO_ERROR (4)
    const badCp = await runCliSubprocess(
      [
        "verify",
        friendbotManifestPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--checkpoint",
        invalidCpPath,
        "--json",
      ],
      env,
    );
    expect(badCp.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    // 4. Incomplete/unknown payment manifest refuses checkpoint overwrite -> RECONCILIATION_MISMATCH (5)
    const payVerify = await runCliSubprocess(
      [
        "verify",
        paymentManifestPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--write-checkpoint",
        skipPaymentCpPath,
        "--json",
      ],
      env,
    );
    expect(payVerify.exitCode).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(payVerify.stdout).toContain("CHECKPOINT_WRITE_SKIPPED");
    await expect(readFile(skipPaymentCpPath, "utf8")).rejects.toThrow();

    // 5. Reset detection returns inconclusive without baseline or on possible RPC lag
    const lagInconclusive = detectNetworkReset({
      previousCheckpoint: {
        network: "quickstart",
        networkPassphrase: QUICKSTART_PASSPHRASE,
        ledgerSequence: 500,
        ledgerId: "lag-base",
        closeTime: "1800000000",
      },
      currentNetwork: {
        network: "quickstart",
        passphrase: QUICKSTART_PASSPHRASE,
        protocolVersion: "23",
      },
      currentLatestLedger: {
        id: "lag-older",
        sequence: 495,
        protocolVersion: "23",
        closeTime: "1799999900",
      },
    });
    expect(lagInconclusive.status).toBe("inconclusive");
    expect(lagInconclusive.reasonCode).toBe("SEQUENCE_REGRESSION_POSSIBLE_LAG");

    // 6. Secret redaction in both human and JSON output
    const humanRedact = await runCliSubprocess(["validate", inlineSecretManifestPath]);
    expect(humanRedact.exitCode).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(humanRedact.stderr).not.toContain(TEST_ONLY_E2E_FAKE_SECRET);

    const jsonRedact = await runCliSubprocess(["validate", inlineSecretManifestPath, "--json"]);
    expect(jsonRedact.exitCode).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(jsonRedact.stdout).not.toContain(TEST_ONLY_E2E_FAKE_SECRET);
  });

  it("Scenario 6: payment executes on Quickstart, discharges by prior lineage across a real reset, and preserves checkpoint on unresolved evidence", async () => {
    const env = { RESEED_TEST_SEED: TEST_ONLY_E2E_ROOT_SEED };
    // Scenario-dedicated evidence store + checkpoint: isolated from the
    // store shared by Scenarios 1–5, inside the suite temp workspace.
    const paymentEvidencePath = join(workDir, "payment-evidence.json");
    const paymentCheckpointPath = join(workDir, "payment-checkpoint.json");

    interface PaymentRunOut {
      signed: boolean;
      submitted: boolean;
      resetAccepted?: boolean;
      checkpointWrittenTo?: string;
      resetDetection?: {
        status: string;
        reasonCode: string;
        evidence: {
          previousCheckpoint?: { ledgerSequence: number; ledgerId: string };
          currentCheckpoint?: { ledgerSequence: number; ledgerId: string };
        };
      };
      postExecutionResetDetection?: { status: string };
      verification?: {
        nonPaymentStepsPresent: boolean;
        ledgerConverged: boolean;
        paymentEvidenceDischarge: {
          applicable: boolean;
          discharged: boolean;
          payments: { stepId: string; discharged: boolean; attemptId?: string }[];
        };
      };
      steps?: { id: string; status: string }[];
      friendbotExecutions?: { alias: string; status: string }[];
      diagnostics: { code: string }[];
    }
    interface PaymentAttemptRecord {
      stepKind: string;
      stage: string;
      attemptId: string;
      txHash: string;
      ledger?: number;
      outcome?: string;
      getStatus?: string;
      resultCode?: string;
      [key: string]: unknown;
    }
    const parseRunOut = (stdout: string): PaymentRunOut | undefined => {
      try {
        return JSON.parse(stdout) as PaymentRunOut;
      } catch {
        return undefined;
      }
    };
    const readPaymentAttempts = async (): Promise<PaymentAttemptRecord[]> => {
      try {
        const envelope = JSON.parse(await readFile(paymentEvidencePath, "utf8")) as {
          attempts?: PaymentAttemptRecord[]; history?: { attempts: PaymentAttemptRecord[] };
        };
        return (envelope.history?.attempts ?? envelope.attempts ?? []).filter((a) => a.stepKind === "payment");
      } catch {
        return [];
      }
    };
    const sha256OfFile = async (path: string): Promise<string> =>
      createHash("sha256").update(await readFile(path)).digest("hex");
    const accountSnapshot = async (rpc: StellarRpcClient, accountId: string) => {
      const entry = await rpc.getAccountEntry(accountId);
      if (entry === null) throw new Error(`account ${accountId} missing at snapshot time`);
      return { sequence: entry.sequence, balanceStroops: entry.balanceStroops };
    };

    // Cumulative Scenario 6 deadline: comfortably inside the suite's 180s
    // Vitest test timeout, leaving headroom for assertions and afterAll
    // cleanup. Every ledger wait and recovery-loop iteration below is
    // bounded by the remaining budget, so exhaustion fails here with
    // diagnostics instead of surfacing as an opaque outer-timeout kill.
    const scenarioDeadlineMs = Date.now() + 150_000;
    let lastExit = -1;
    let lastStdout = "";
    let lastSequence = 0;
    let lastAttemptNo = 0;
    const assertWithinDeadline = (phase: string, minRemainingMs = 0): void => {
      if (scenarioDeadlineMs - Date.now() <= minRemainingMs) {
        throw new Error(
          `Scenario 6 deadline exhausted during ${phase}: attempt=${String(lastAttemptNo)} lastSeq=${String(lastSequence)} exit=${String(lastExit)} stdout=${lastStdout.slice(0, 2000)}`,
        );
      }
    };
    const boundedWaitForLedgers = async (
      instance: DisposableQuickstartInstance,
      targetSequence: number,
      capMs = 30_000,
    ) => {
      assertWithinDeadline(`waiting for ledger ${String(targetSequence)}`);
      const remainingMs = scenarioDeadlineMs - Date.now();
      try {
        const latest = await instance.waitForNextLedgers(
          targetSequence,
          Math.min(capMs, remainingMs),
        );
        lastSequence = latest.sequence;
        return latest;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Scenario 6 ledger wait failed (target=${String(targetSequence)}, attempt=${String(lastAttemptNo)}, lastSeq=${String(lastSequence)}, exit=${String(lastExit)}): ${detail.slice(0, 500)} stdout=${lastStdout.slice(0, 2000)}`,
          { cause: err },
        );
      }
    };

    // Deadline-aware CLI subprocess wrapper for every Scenario 6 invocation:
    // refuses to start when the budget is exhausted, bounds the subprocess
    // by min(60s, remaining budget), and converts a subprocess timeout kill
    // into a Scenario 6 deadline error carrying phase/attempt/sequence/exit
    // and sanitized stdout instead of an opaque outer-timeout failure.
    const runScenarioCli = async (
      phase: string,
      args: readonly string[],
    ): Promise<CliExecResult> => {
      assertWithinDeadline(phase);
      const timeoutMs = Math.min(60_000, scenarioDeadlineMs - Date.now());
      const startedAt = Date.now();
      try {
        const res = await runCliSubprocess(args, env, timeoutMs);
        lastExit = res.exitCode;
        lastStdout = res.stdout;
        return res;
      } catch (err) {
        const capturedRaw =
          err !== null && typeof err === "object" && "stdout" in err
            ? (err as { stdout?: unknown }).stdout
            : undefined;
        const captured = typeof capturedRaw === "string" ? capturedRaw : "";
        const killed =
          err !== null && typeof err === "object" && "killed" in err
            ? (err as { killed?: unknown }).killed === true
            : false;
        const elapsedMs = Date.now() - startedAt;
        if (killed || elapsedMs >= timeoutMs - 250) {
          throw new Error(
            `Scenario 6 subprocess timed out during ${phase}: attempt=${String(lastAttemptNo)} lastSeq=${String(lastSequence)} exit=${String(lastExit)} timeoutMs=${String(timeoutMs)} stdout=${captured.slice(0, 2000)}`,
            { cause: err },
          );
        }
        throw err;
      }
    };

    const rpcBefore = new StellarRpcClient("quickstart", { rpcUrl: qsOne.rpcUrl });

    // Ensure the pre-reset ledger is at least 20 so a genesis container's
    // sequence stays strictly below the promoted baseline (cf. Scenario 3).
    let latestBefore = await rpcBefore.getLatestLedger();
    lastSequence = latestBefore.sequence;
    if (latestBefore.sequence < 20) {
      latestBefore = await boundedWaitForLedgers(qsOne, 20, 60_000);
    }
    expect(latestBefore.sequence).toBeGreaterThanOrEqual(20);

    // --- First invocation(s): execute the payment and promote (D6.4). ---
    // A live send may halt on a pending single observation before ledger
    // inclusion; re-invoking recovers via read-only observation of the same
    // recorded attempt — it never permits a second payment submission.
    let run1Out: PaymentRunOut | undefined;
    for (let attemptNo = 0; attemptNo < 8 && run1Out === undefined; attemptNo += 1) {
      lastAttemptNo = attemptNo + 1;
      const res = await runScenarioCli("payment recovery loop", [
        "apply",
        paymentManifestPath,
        "--evidence-store",
        paymentEvidencePath,
        "--allow-payments",
        "--write-checkpoint",
        paymentCheckpointPath,
        "--rpc-url",
        qsOne.rpcUrl,
        "--friendbot-url",
        qsOne.friendbotUrl,
        "--json",
      ]);
      lastSequence = (await rpcBefore.getLatestLedger()).sequence;
      const paymentAttemptsSoFar = await readPaymentAttempts();
      expect(
        paymentAttemptsSoFar.length,
        `payment attempts=${String(paymentAttemptsSoFar.length)} lastSeq=${String(lastSequence)} exit=${String(lastExit)} stdout=${res.stdout}`,
      ).toBeLessThanOrEqual(1);
      if (res.exitCode === CLI_EXIT_CODES.SUCCESS) {
        run1Out = parseRunOut(res.stdout);
        break;
      }
      expect(
        res.exitCode,
        `non-pending halt: lastSeq=${String(lastSequence)} exit=${String(lastExit)} stdout=${res.stdout}`,
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      const latestNow = await rpcBefore.getLatestLedger();
      await boundedWaitForLedgers(qsOne, latestNow.sequence + 2);
    }
    if (run1Out === undefined) {
      throw new Error(
        `payment did not reach SUCCESS within bounded loop: attempt=${String(lastAttemptNo)} lastSeq=${String(lastSequence)} exit=${String(lastExit)} stdout=${lastStdout.slice(0, 2000)}`,
      );
    }
    expect(run1Out.verification?.paymentEvidenceDischarge.applicable).toBe(true);
    expect(run1Out.verification?.paymentEvidenceDischarge.discharged).toBe(true);
    expect(run1Out.steps?.find((s) => s.id === "payment:0")?.status).toBe("unknown");
    expect(run1Out.verification?.ledgerConverged).toBe(false);
    expect(run1Out.checkpointWrittenTo).toBe(paymentCheckpointPath);
    expect(run1Out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(false);

    const attemptsAfterRun1 = await readPaymentAttempts();
    expect(attemptsAfterRun1).toHaveLength(1);
    expect(attemptsAfterRun1[0]?.stage).toBe("success");
    const paymentAttemptId = attemptsAfterRun1[0]?.attemptId;
    const paymentTxHash = attemptsAfterRun1[0]?.txHash;
    expect(paymentAttemptId).toBeDefined();
    expect(paymentTxHash).toBeDefined();
    expect(run1Out.verification?.paymentEvidenceDischarge.payments).toEqual([
      { stepId: "payment:0", discharged: true, attemptId: paymentAttemptId },
    ]);

    // Wait for ledger inclusion to be visible before account snapshots.
    const settleTarget =
      attemptsAfterRun1[0]?.ledger ?? (await rpcBefore.getLatestLedger()).sequence;
    await boundedWaitForLedgers(qsOne, settleTarget + 1);
    const deployerAfterRun1 = await accountSnapshot(rpcBefore, preResetDeployerPk);
    const recipientAfterRun1 = await accountSnapshot(rpcBefore, preResetUserPk);
    expect(deployerAfterRun1.sequence).toBeDefined();

    const baselineRaw = await readFile(paymentCheckpointPath, "utf8");
    const baselineHash = await sha256OfFile(paymentCheckpointPath);
    const baselineParsed = JSON.parse(baselineRaw) as LedgerCheckpoint;
    expect(baselineParsed.ledgerSequence).toBeGreaterThanOrEqual(20);

    // --- Real reset: destroy the container, launch a fresh genesis one. ---
    // Checkpoint and evidence files are not touched during replacement.
    await destroyTrackedQuickstart(qsOne);
    const qsThree = await launchTrackedQuickstart("payment-reset");
    qsOne = qsThree;
    assertWithinDeadline("genesis container readiness");
    const ready = await qsThree.waitForReady({
      minLedgerSequence: 1,
      timeoutMs: Math.min(60_000, scenarioDeadlineMs - Date.now()),
    });
    lastSequence = ready.latestLedger.sequence;
    const rpcAfterReset = new StellarRpcClient("quickstart", { rpcUrl: qsThree.rpcUrl });
    expect(await sha256OfFile(paymentCheckpointPath)).toBe(baselineHash);
    const evidenceRawBeforeAbort = await readFile(paymentEvidencePath, "utf8");

    const paymentApplyArgs = (extra: readonly string[]) => [
      "apply",
      paymentManifestPath,
      "--evidence-store",
      paymentEvidencePath,
      "--allow-payments",
      "--checkpoint",
      paymentCheckpointPath,
      "--write-checkpoint",
      paymentCheckpointPath,
      "--rpc-url",
      qsThree.rpcUrl,
      "--friendbot-url",
      qsThree.friendbotUrl,
      ...extra,
      "--json",
    ];

    // --- Second invocation without --accept-reset: safe abort. ---
    const abortRes = await runScenarioCli("reset-abort invocation", paymentApplyArgs([]));
    expect(abortRes.exitCode).toBe(CLI_EXIT_CODES.RESET_DETECTED);
    const abortOut = parseRunOut(abortRes.stdout);
    expect(["suspected_reset", "conflicting_history_detected"]).toContain(
      abortOut?.resetDetection?.status,
    );
    expect(abortOut?.submitted).toBe(false);
    expect(abortOut?.friendbotExecutions ?? []).toEqual([]);
    expect(abortOut?.resetAccepted).toBe(false);
    expect(await readFile(paymentCheckpointPath, "utf8")).toBe(baselineRaw);
    expect(await sha256OfFile(paymentCheckpointPath)).toBe(baselineHash);
    expect(await readFile(paymentEvidencePath, "utf8")).toBe(evidenceRawBeforeAbort);

    // --- Third invocation with --accept-reset: prior-lineage recovery. ---
    const preRecoveryLatest = await rpcAfterReset.getLatestLedger();
    lastSequence = preRecoveryLatest.sequence;
    const recoveryRes = await runScenarioCli(
      "accepted-reset invocation",
      paymentApplyArgs(["--accept-reset"]),
    );
    expect(recoveryRes.exitCode, `recovery stdout: ${recoveryRes.stdout}`).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    const recoveryOut = parseRunOut(recoveryRes.stdout);
    expect(recoveryOut?.resetAccepted).toBe(true);
    expect(recoveryOut?.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(true);
    expect(["suspected_reset", "conflicting_history_detected"]).toContain(
      recoveryOut?.resetDetection?.status,
    );
    expect(recoveryOut?.resetDetection?.evidence.previousCheckpoint?.ledgerSequence).toBe(
      baselineParsed.ledgerSequence,
    );
    expect(recoveryOut?.resetDetection?.evidence.previousCheckpoint?.ledgerId).toBe(
      baselineParsed.ledgerId,
    );
    expect(recoveryOut?.postExecutionResetDetection?.status).toBe(
      recoveryOut?.resetDetection?.status,
    );
    expect(recoveryOut?.verification?.nonPaymentStepsPresent).toBe(true);
    expect(recoveryOut?.verification?.paymentEvidenceDischarge.discharged).toBe(true);
    expect(recoveryOut?.verification?.paymentEvidenceDischarge.payments).toEqual([
      { stepId: "payment:0", discharged: true, attemptId: paymentAttemptId },
    ]);
    expect(recoveryOut?.steps?.find((s) => s.id === "payment:0")?.status).toBe("unknown");
    expect(recoveryOut?.steps?.find((s) => s.id === "account:deployer")?.status).toBe("present");
    expect(recoveryOut?.steps?.find((s) => s.id === "account:faucet-user")?.status).toBe(
      "present",
    );
    expect(recoveryOut?.verification?.ledgerConverged).toBe(false);
    expect(recoveryOut?.submitted).toBe(false);
    expect(recoveryOut?.checkpointWrittenTo).toBe(paymentCheckpointPath);
    expect(recoveryOut?.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(
      false,
    );

    // No second payment submission: durable evidence is unchanged in count,
    // attempt identity, and transaction hash.
    const attemptsAfterRecovery = await readPaymentAttempts();
    expect(attemptsAfterRecovery).toHaveLength(1);
    expect(attemptsAfterRecovery[0]?.attemptId).toBe(paymentAttemptId);
    expect(attemptsAfterRecovery[0]?.txHash).toBe(paymentTxHash);
    expect(attemptsAfterRecovery[0]?.stage).toBe("success");

    // Freshness: the promoted checkpoint was produced from the post-recovery
    // observation on the new chain — its sequence is at least the latest
    // ledger sampled immediately before the recovery invocation, its ledger
    // ID differs from the pre-reset baseline, and (when the chain has not
    // advanced past it since) it equals the RPC-observed ledger ID.
    const promotedRaw = await readFile(paymentCheckpointPath, "utf8");
    expect(promotedRaw).not.toBe(baselineRaw);
    const promoted = JSON.parse(promotedRaw) as LedgerCheckpoint;
    expect(promoted.ledgerSequence).toBeGreaterThanOrEqual(preRecoveryLatest.sequence);
    expect(promoted.ledgerId).not.toBe(baselineParsed.ledgerId);
    const postRecoveryLatest = await rpcAfterReset.getLatestLedger();
    expect(postRecoveryLatest.sequence).toBeGreaterThanOrEqual(promoted.ledgerSequence);
    if (postRecoveryLatest.sequence === promoted.ledgerSequence) {
      expect(postRecoveryLatest.id).toBe(promoted.ledgerId);
    }

    // --- Post-recovery: verify (non-payment) + idempotent payment repeat. ---
    const verifyRes = await runScenarioCli("post-recovery verify invocation", [
      "verify",
      friendbotManifestPath,
      "--rpc-url",
      qsThree.rpcUrl,
      "--checkpoint",
      paymentCheckpointPath,
      "--json",
    ]);
    expect(verifyRes.exitCode).toBe(CLI_EXIT_CODES.SUCCESS);
    const verifyOut = parseRunOut(verifyRes.stdout);
    expect(verifyOut?.resetDetection?.status).toBe("not_detected");

    const settleLatest = await rpcAfterReset.getLatestLedger();
    await boundedWaitForLedgers(qsOne, settleLatest.sequence + 1);
    const deployerBeforeRepeat = await accountSnapshot(rpcAfterReset, preResetDeployerPk);
    const recipientBeforeRepeat = await accountSnapshot(rpcAfterReset, preResetUserPk);
    expect(recipientAfterRun1.balanceStroops).toBeDefined();

    const repeatRes = await runScenarioCli("idempotent repeat invocation", paymentApplyArgs([]));
    expect(repeatRes.exitCode, `repeat stdout: ${repeatRes.stdout}`).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    const repeatOut = parseRunOut(repeatRes.stdout);
    expect(repeatOut?.friendbotExecutions).toEqual([]);
    expect(repeatOut?.submitted).toBe(false);
    expect(repeatOut?.verification?.paymentEvidenceDischarge.discharged).toBe(true);
    expect(await readPaymentAttempts()).toHaveLength(1);

    const settleLatest2 = await rpcAfterReset.getLatestLedger();
    await boundedWaitForLedgers(qsOne, settleLatest2.sequence + 1);
    expect(await accountSnapshot(rpcAfterReset, preResetDeployerPk)).toEqual(
      deployerBeforeRepeat,
    );
    expect(await accountSnapshot(rpcAfterReset, preResetUserPk)).toEqual(
      recipientBeforeRepeat,
    );

    // --- Negative: unresolved (ambiguous) payment evidence preserves bytes. ---
    const checkpointHashBeforeNegative = await sha256OfFile(paymentCheckpointPath);
    const originalEvidenceRaw = await readFile(paymentEvidencePath, "utf8");
    const mutatedEnvelope = JSON.parse(originalEvidenceRaw) as {
      history: { attempts: PaymentAttemptRecord[] }; funding: unknown[]; sha256: string;
    };
    const mutatedHistory = mutatedEnvelope.history;
    const mutatedAttempt = mutatedHistory.attempts.find((a) => a.stepKind === "payment");
    if (mutatedAttempt === undefined) throw new Error("no payment attempt to mutate");
    const realTxHash = mutatedAttempt.txHash;
    const inventedTxHash = `${realTxHash.slice(0, 63)}${realTxHash.endsWith("0") ? "1" : "0"}`;
    mutatedAttempt.txHash = inventedTxHash;
    mutatedAttempt.stage = "ambiguous";
    mutatedAttempt.outcome = "unknown";
    mutatedAttempt.getStatus = "NOT_FOUND";
    delete mutatedAttempt.resultCode;
    const validated = validateAttemptHistory(mutatedHistory, "quickstart");
    if (!validated.ok) {
      throw new Error(`mutated history failed validation: ${JSON.stringify(validated.issues)}`);
    }
    const inventedObs = await rpcAfterReset.getTransactionStatus(inventedTxHash);
    expect(inventedObs.outcome).toBe("pending");
    expect(inventedObs.ambiguous).toBe(true);

    try {
      mutatedEnvelope.sha256 = createHash("sha256").update(JSON.stringify({
        history: mutatedHistory, funding: mutatedEnvelope.funding,
      })).digest("hex");
      await writeFile(paymentEvidencePath, `${JSON.stringify(mutatedEnvelope, null, 2)}\n`, "utf8");
      const negativeRes = await runScenarioCli(
        "unresolved-evidence invocation",
        paymentApplyArgs([]),
      );
      expect(negativeRes.exitCode, `negative stdout: ${negativeRes.stdout}`).toBe(
        CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      );
      const negativeOut = parseRunOut(negativeRes.stdout);
      expect(negativeOut?.submitted).toBe(false);
      expect(negativeOut?.verification?.paymentEvidenceDischarge.discharged).toBe(false);
      expect(negativeRes.stdout).toContain("RECOVERY_UNRESOLVED");
      expect(await sha256OfFile(paymentCheckpointPath)).toBe(checkpointHashBeforeNegative);
      const workDirEntries = await readdir(workDir);
      expect(workDirEntries.filter((name) => name.includes(".tmp-"))).toEqual([]);
    } finally {
      await writeFile(paymentEvidencePath, originalEvidenceRaw, "utf8");
    }
  });
});
