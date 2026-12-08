import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import {
  RpcRequestError,
  deriveAccountPublicKey,
  deriveSacId,
  getExpectedPassphrase,
  type DecodedAccountEntry,
  type FriendbotFundingResult,
} from "@reseed/stellar";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLI_EXIT_CODES,
  createFilesystemExecutorEvidenceStore,
  ExecutorEvidenceStoreError,
  runCli,
  writeCheckpointJsonFile,
  type CliExitCode,
  type CliRpcClient,
  type ExecutorEvidenceStore,
} from "../src/index.js";

const execFileAsync = promisify(execFile);

// Test-only root seed and fake secret string for CLI tests (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";
const TEST_ONLY_FAKE_SECRET = `S${"D".repeat(55)}`;
const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-cli-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

function captureIo() {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    stdoutLines,
    stderrLines,
    io: {
      stdout: (line: string) => stdoutLines.push(line),
      stderr: (line: string) => stderrLines.push(line),
    },
  };
}

function getTestnetPk(alias: string): string {
  return deriveAccountPublicKey({
    rootSeed: TEST_ONLY_ROOT_SEED,
    network: "testnet",
    alias,
  }).publicKey;
}

function createFakeRpc(overrides: Partial<CliRpcClient> = {}): CliRpcClient {
  return {
    config: {
      name: "testnet",
      rpcUrl: "https://user:pass@soroban-testnet.stellar.org/rpc?token=secret",
    },
    getNetwork: () =>
      Promise.resolve({
        network: "testnet",
        passphrase: TESTNET_PASSPHRASE,
        protocolVersion: "23",
      }),
    getHealth: () =>
      Promise.resolve({
        status: "healthy",
        latestLedger: 1200,
        oldestLedger: 100,
        ledgerRetentionWindow: 120960,
      }),
    getLatestLedger: () =>
      Promise.resolve({
        id: "ledger-1200",
        sequence: 1200,
        protocolVersion: "23",
        closeTime: "1700001000",
      }),
    getAccountEntry: () => Promise.resolve(null),
    getTrustlineEntry: () => Promise.resolve(null),
    getContractDataEntry: () => Promise.resolve(null),
    getAccountSummary: (accountId) =>
      Promise.resolve({
        accountId,
        sequence: "100",
        balanceStroops: "500000000",
        numSubEntries: 0,
      }),
    sendSignedTransaction: () => Promise.reject(new Error("send mock not configured")),
    getTransactionStatus: (txHash) =>
      Promise.resolve({
        outcome: "success" as const,
        ambiguous: false,
        network: "testnet" as const,
        txHash,
        getStatus: "SUCCESS" as const,
        resultCode: "txSuccess",
        ledger: 1200,
        diagnostic: "",
      }),
    ...overrides,
  };
}

function accountEntry(accountId: string): DecodedAccountEntry {
  return {
    type: "account",
    accountId,
    balanceStroops: "500000000",
    sequence: "100",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
    signers: [],
  };
}

describe("@reseed/cli commands, exit codes, and security", () => {
  it("handles help, version, and rejects invalid CLI arguments cleanly with exit code 2", async () => {
    const helpCap = captureIo();
    expect(await runCli(["--help"], helpCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(helpCap.stdoutLines[0]).toContain("Usage:");

    const verCap = captureIo();
    expect(await runCli(["--version"], verCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(verCap.stdoutLines[0]).toBe("0.1.0");

    for (const badArgs of [
      [],
      ["unknown-cmd", "m.json"],
      ["validate"],
      ["validate", "m.json", "--dry-run"],
      ["verify", "m.json", "--dry-run"],
      ["plan", "m.json", "--rpc-url", "http://localhost:8000/rpc"],
      ["validate", "a.json", "--manifest", "b.json", "--json"],
    ]) {
      const cap = captureIo();
      const code = await runCli(badArgs, cap.io);
      expect(code).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      if (badArgs.includes("--json")) {
        const parsed = JSON.parse(cap.stdoutLines.join("\n")) as { exitCode: number; ok: boolean };
        expect(parsed.ok).toBe(false);
        expect(parsed.exitCode).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      } else {
        expect(cap.stderrLines.length).toBeGreaterThan(0);
      }
    }
  });

  it("reseed validate handles valid manifests, malformed JSON, invalid references, mainnet refusal, missing files, and redacts seeds", async () => {
    const dir = await makeTempDir();
    const validPath = join(dir, "valid.json");
    const malformedJsonPath = join(dir, "bad.json");
    const invalidManifestPath = join(dir, "invalid.json");

    await writeFile(
      validPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    await writeFile(malformedJsonPath, "{ bad json");
    await writeFile(
      invalidManifestPath,
      JSON.stringify({
        version: 1,
        network: "mainnet",
        seed: { mode: "inlineTestSeed", value: TEST_ONLY_FAKE_SECRET, testOnly: true },
        accounts: [{ alias: "holder", source: "derived" }],
        trustlines: [{ account: "missing-acct", asset: "missing-asset" }],
      }),
    );

    // Valid (JSON)
    const okJson = captureIo();
    expect(await runCli(["validate", validPath, "--json"], okJson.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    const okParsed = JSON.parse(okJson.stdoutLines.join("\n")) as Record<string, unknown>;
    expect(okParsed["ok"]).toBe(true);
    expect(okParsed["network"]).toBe("testnet");
    expect(JSON.stringify(okParsed)).not.toContain(TEST_ONLY_ROOT_SEED);

    // Valid (human)
    const okHuman = captureIo();
    expect(await runCli(["validate", "--manifest", validPath], okHuman.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    expect(okHuman.stdoutLines[0]).toContain("Manifest valid");

    // Malformed JSON -> VALIDATION_ERROR (3)
    const badJsonCap = captureIo();
    expect(await runCli(["validate", malformedJsonPath, "--json"], badJsonCap.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );

    // Missing file -> RPC_OR_IO_ERROR (4)
    const missingCap = captureIo();
    expect(await runCli(["validate", join(dir, "nope.json")], missingCap.io)).toBe(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
    );

    // Mainnet + secret-shaped seed -> VALIDATION_ERROR (3), zero secret echo
    const invalidCap = captureIo();
    expect(await runCli(["validate", invalidManifestPath, "--json"], invalidCap.io)).toBe(
      CLI_EXIT_CODES.VALIDATION_ERROR,
    );
    expect(invalidCap.stdoutLines.join("\n")).not.toContain(TEST_ONLY_FAKE_SECRET);
  });

  it("reseed plan produces deterministic DAG output offline and detects reset when --checkpoint is supplied", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "plan.json");
    const cyclePath = join(dir, "cycle.json");
    const cpPath = join(dir, "checkpoint.json");

    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "deployer", source: "external", publicKey: getTestnetPk("deployer") },
          {
            alias: "issuer",
            source: "external",
            publicKey: getTestnetPk("issuer"),
            funding: { method: "createAccount", from: "deployer", startingBalance: "10" },
          },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        trustlines: [{ account: "deployer", asset: "usdc" }],
      }),
    );
    await writeFile(
      cyclePath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          {
            alias: "a",
            source: "external",
            publicKey: getTestnetPk("a"),
            funding: { method: "createAccount", from: "b", startingBalance: "5" },
          },
          {
            alias: "b",
            source: "external",
            publicKey: getTestnetPk("b"),
            funding: { method: "createAccount", from: "a", startingBalance: "5" },
          },
        ],
      }),
    );
    await writeFile(
      cpPath,
      JSON.stringify({
        network: "testnet",
        networkPassphrase: TESTNET_PASSPHRASE,
        ledgerSequence: 1200,
        ledgerId: "old-hash-1200",
        closeTime: "1700000000",
      }),
    );

    const planCap = captureIo();
    expect(await runCli(["plan", manifestPath, "--json"], planCap.io)).toBe(
      CLI_EXIT_CODES.SUCCESS,
    );
    const parsedPlan = JSON.parse(planCap.stdoutLines.join("\n")) as {
      ok: boolean;
      waveCount: number;
      steps: { id: string }[];
    };
    expect(parsedPlan.ok).toBe(true);
    expect(parsedPlan.steps.map((s) => s.id)).toEqual([
      "account:deployer",
      "account:issuer",
      "asset:usdc",
      "trustline:0",
    ]);

    const cycleCap = captureIo();
    expect(await runCli(["plan", cyclePath], cycleCap.io)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(cycleCap.stderrLines.join("\n")).toContain("PLAN_DEPENDENCY_CYCLE");

    const resetPlanCap = captureIo();
    expect(
      await runCli(["plan", manifestPath, "--checkpoint", cpPath, "--json"], resetPlanCap.io, {
        createRpcClient: () => createFakeRpc(),
      }),
    ).toBe(CLI_EXIT_CODES.RESET_DETECTED);
  });

  it("reseed verify handles converged ledgers, checkpoint writing, drift, unknown payments, RPC failures, and reset baselines conservatively", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "verify.json");
    const paymentManifestPath = join(dir, "payment-verify.json");
    const outCpPath = join(dir, "out-checkpoint.json");
    const resetCpPath = join(dir, "reset-checkpoint.json");

    const deployerPk = getTestnetPk("deployer");
    const nativeSacId = deriveSacId({
      network: "testnet",
      asset: { type: "native" },
    }).contractId;

    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
        sacs: [{ asset: "native", source: "deployer" }],
      }),
    );
    await writeFile(
      paymentManifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "a", source: "external", publicKey: getTestnetPk("a") },
          { alias: "b", source: "external", publicKey: getTestnetPk("b") },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "10" }],
      }),
    );
    await writeFile(
      resetCpPath,
      JSON.stringify({
        network: "testnet",
        networkPassphrase: TESTNET_PASSPHRASE,
        ledgerSequence: 9000,
        ledgerId: "pre-reset-9000",
        closeTime: "1699000000",
      }),
    );

    const convergedRpc = createFakeRpc({
      getAccountEntry: (id) => Promise.resolve(id === deployerPk ? accountEntry(deployerPk) : null),
      getContractDataEntry: (id) =>
        Promise.resolve(
          id === nativeSacId
            ? {
                type: "contractData",
                contractId: nativeSacId,
                durability: "persistent",
                keyType: "scvLedgerKeyContractInstance",
                keyXdr: "AAA=",
                valType: "scvContractInstance",
                valXdr: "AAA=",
                instance: { executable: { type: "stellarAsset" } },
              }
            : null,
        ),
    });

    // 1. Converged -> SUCCESS (0), writes checkpoint cleanly & redacts RPC URL creds
    const okCap = captureIo();
    expect(
      await runCli(
        ["verify", manifestPath, "--write-checkpoint", outCpPath, "--json"],
        okCap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => convergedRpc,
        },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    const okOut = JSON.parse(okCap.stdoutLines.join("\n")) as {
      ok: boolean;
      rpcUrl: string;
      checkpointWrittenTo: string;
    };
    expect(okOut.ok).toBe(true);
    expect(okOut.rpcUrl).toBe("https://soroban-testnet.stellar.org/rpc");
    expect(JSON.stringify(okOut)).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(JSON.stringify(okOut)).not.toContain("token=secret");
    const writtenCp = JSON.parse(await readFile(outCpPath, "utf8")) as { ledgerSequence: number };
    expect(writtenCp.ledgerSequence).toBe(1200);
    const writtenCpText = await readFile(outCpPath, "utf8");
    expect(writtenCpText).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(writtenCpText).not.toContain(TEST_ONLY_FAKE_SECRET);

    // 2. Missing ledger resources -> RECONCILIATION_MISMATCH (5)
    const missingCap = captureIo();
    expect(
      await runCli(["verify", manifestPath, "--json"], missingCap.io, {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => createFakeRpc(),
      }),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);

    // 3. Manifest with unverifiable payments -> conservative exit RECONCILIATION_MISMATCH (5)
    const payCap = captureIo();
    expect(
      await runCli(["verify", paymentManifestPath, "--json"], payCap.io, {
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
          }),
      }),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(payCap.stdoutLines.join("\n")).toContain("PAYMENT_UNVERIFIABLE");

    // 4. Missing env seed -> RPC_OR_IO_ERROR (4)
    const noSeedCap = captureIo();
    expect(
      await runCli(["verify", manifestPath], noSeedCap.io, {
        env: {},
        createRpcClient: () => createFakeRpc(),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    // 5. RPC failure redacts secrets/tokens/URL userinfo and exits RPC_OR_IO_ERROR (4)
    const rpcErrCap = captureIo();
    expect(
      await runCli(["verify", manifestPath, "--json"], rpcErrCap.io, {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getNetwork: () =>
              Promise.reject(
                new Error(
                  `RPC down Bearer secret-jwt https://u:p@node.example/rpc?k=v ${TEST_ONLY_FAKE_SECRET} ${TEST_ONLY_ROOT_SEED}`,
                ),
              ),
          }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    const rpcErrOut = rpcErrCap.stdoutLines.join("\n");
    expect(rpcErrOut).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(rpcErrOut).not.toContain("secret-jwt");
    expect(rpcErrOut).not.toContain("u:p");
    expect(rpcErrOut).not.toContain(TEST_ONLY_ROOT_SEED);

    // 6. Reset detected -> RESET_DETECTED (6) and does NOT overwrite outCpPath
    const blockedCpPath = join(dir, "should-not-exist.json");
    const resetCap = captureIo();
    expect(
      await runCli(
        ["verify", manifestPath, "--checkpoint", resetCpPath, "--write-checkpoint", blockedCpPath],
        resetCap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => convergedRpc,
        },
      ),
    ).toBe(CLI_EXIT_CODES.RESET_DETECTED);
    await expect(readFile(blockedCpPath, "utf8")).rejects.toThrow();
  });

  it("reseed seed supports dry-run unsigned txs, live Friendbot verification, and explicit unsupported execution exit 7", async () => {
    const dir = await makeTempDir();
    const fbOnlyPath = join(dir, "friendbot-only.json");
    const multiStepPath = join(dir, "multi-step.json");
    const resetCpPath = join(dir, "reset-cp.json");

    const deployerPk = getTestnetPk("deployer");
    const issuerPk = getTestnetPk("issuer");

    await writeFile(
      fbOnlyPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    await writeFile(
      multiStepPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "deployer", source: "derived", funding: { method: "friendbot" } },
          {
            alias: "issuer",
            source: "derived",
            funding: { method: "createAccount", from: "deployer", startingBalance: "20" },
          },
        ],
        assets: [{ alias: "usdc", code: "USDC", issuer: "issuer" }],
        trustlines: [{ account: "deployer", asset: "usdc" }],
        sacs: [{ asset: "native", source: "deployer" }],
      }),
    );
    await writeFile(
      resetCpPath,
      JSON.stringify({
        network: "testnet",
        networkPassphrase: TESTNET_PASSPHRASE,
        ledgerSequence: 999999,
        ledgerId: "old-hash",
        closeTime: "1699000000",
      }),
    );

    // 1. Dry-run never invokes Friendbot and outputs unsigned XDR envelopes cleanly.
    const fbSpy = vi.fn();
    const dryCap = captureIo();
    expect(
      await runCli(["seed", multiStepPath, "--dry-run", "--json"], dryCap.io, {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) =>
              Promise.resolve(id === deployerPk ? accountEntry(deployerPk) : null),
          }),
        createFriendbotClient: () => ({
          fundAccount: fbSpy,
        }),
      }),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(fbSpy).not.toHaveBeenCalled();
    const dryOut = JSON.parse(dryCap.stdoutLines.join("\n")) as {
      signed: boolean;
      submitted: boolean;
      unsignedTransactions: { stepId: string; status: string }[];
    };
    expect(dryOut.signed).toBe(false);
    expect(dryOut.submitted).toBe(false);
    expect(dryOut.unsignedTransactions.some((u) => u.stepId === "account:issuer")).toBe(true);
    expect(dryOut.unsignedTransactions.some((u) => u.stepId === "sac:0")).toBe(true);
    expect(issuerPk).not.toBe(deployerPk);

    // 2. Live Friendbot-only manifest funds and verifies on ledger -> SUCCESS (0).
    let fundedOnLedger = false;
    const fbResult: FriendbotFundingResult = {
      status: "funded",
      network: "testnet",
      accountId: deployerPk,
      endpointUrl: "https://friendbot.stellar.org/",
      attempts: 1,
      transactionHash: "a".repeat(64),
      accountVerifiedOnLedger: false,
    };
    const liveFbCap = captureIo();
    expect(
      await runCli(
        ["seed", fbOnlyPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        liveFbCap.io,
        {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) =>
              Promise.resolve(fundedOnLedger && id === deployerPk ? accountEntry(deployerPk) : null),
          }),
        createFriendbotClient: () => ({
          fundAccount: () => {
            fundedOnLedger = true;
            return Promise.resolve(fbResult);
          },
        }),
      }),
    ).toBe(CLI_EXIT_CODES.SUCCESS);

    // 3. Live multi-step manifest executes through the composition and halts
    // at the unsupported SAC step -> UNSUPPORTED_EXECUTION (7).
    const liveUnsupportedCap = captureIo();
    expect(
      await runCli(
        ["seed", multiStepPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        liveUnsupportedCap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) =>
                Promise.resolve(id === deployerPk ? accountEntry(deployerPk) : null),
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.UNSUPPORTED_EXECUTION);
    expect(liveUnsupportedCap.stdoutLines.join("\n")).toContain("UNSUPPORTED_OPERATION");

    // 4. Blocking reset aborts before calling Friendbot -> RESET_DETECTED (6)
    const fbNeverCalled = vi.fn();
    const resetAbortCap = captureIo();
    expect(
      await runCli(["seed", fbOnlyPath, "--checkpoint", resetCpPath], resetAbortCap.io, {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => createFakeRpc(),
        createFriendbotClient: () => ({ fundAccount: fbNeverCalled }),
      }),
    ).toBe(CLI_EXIT_CODES.RESET_DETECTED);
    expect(fbNeverCalled).not.toHaveBeenCalled();
  });

  it("executes compiled bin entrypoint end-to-end for --version and validate", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "smoke.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "quickstart",
        accounts: [{ alias: "ext", source: "external", publicKey: getTestnetPk("ext") }],
      }),
    );

    const binPath = resolve(import.meta.dirname, "..", "dist", "bin.js");
    const { stdout } = await execFileAsync(process.execPath, [binPath, "validate", manifestPath, "--json"]);
    const parsed = JSON.parse(stdout) as { ok: boolean; command: string; network: string };
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("validate");
    expect(parsed.network).toBe("quickstart");
  });

  it("seed --dry-run rejects blocking unresolved/unknown states instead of returning success", async () => {
    const dir = await makeTempDir();
    const unseededExternalPath = join(dir, "unfunded-ext.json");
    const paymentManifestPath = join(dir, "payment-dry.json");
    const pkA = getTestnetPk("ext-a");
    const pkB = getTestnetPk("ext-b");

    await writeFile(
      unseededExternalPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    await writeFile(
      paymentManifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "ext-a", source: "external", publicKey: pkA },
          { alias: "ext-b", source: "external", publicKey: pkB },
        ],
        payments: [{ from: "ext-a", to: "ext-b", asset: "native", amount: "10" }],
      }),
    );

    // 1. Missing external account with no funding -> RECONCILIATION_MISMATCH (5) even in --dry-run
    const extCap = captureIo();
    expect(
      await runCli(["seed", unseededExternalPath, "--dry-run", "--json"], extCap.io, {
        createRpcClient: () => createFakeRpc({ getAccountEntry: () => Promise.resolve(null) }),
      }),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    const extParsed = JSON.parse(extCap.stdoutLines.join("\n")) as {
      ok: boolean;
      summary: { missing: number };
      diagnostics: { code: string }[];
    };
    expect(extParsed.ok).toBe(false);
    expect(extParsed.summary.missing).toBe(1);
    expect(
      extParsed.diagnostics.some((d) => d.code === "BLOCKING_UNRESOLVED_RESOURCES"),
    ).toBe(true);

    // 2. Unverifiable payments (unknown) -> RECONCILIATION_MISMATCH (5) even in --dry-run
    const payCap = captureIo();
    expect(
      await runCli(["seed", paymentManifestPath, "--dry-run", "--json"], payCap.io, {
        createRpcClient: () =>
          createFakeRpc({ getAccountEntry: (id) => Promise.resolve(accountEntry(id)) }),
      }),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    const payParsed = JSON.parse(payCap.stdoutLines.join("\n")) as {
      ok: boolean;
      summary: { unknown: number };
    };
    expect(payParsed.ok).toBe(false);
    expect(payParsed.summary.unknown).toBe(1);
  });

  it("writes checkpoints atomically without leftover temp files and refuses directory destinations", async () => {
    const dir = await makeTempDir();
    const cpPath = join(dir, "checkpoint.json");
    const subDirPath = join(dir, "dir-dest");
    await mkdir(subDirPath);

    await writeCheckpointJsonFile(cpPath, {
      network: "testnet",
      networkPassphrase: TESTNET_PASSPHRASE,
      ledgerSequence: 100,
      ledgerId: "hash-100",
    });
    await writeCheckpointJsonFile(cpPath, {
      network: "testnet",
      networkPassphrase: TESTNET_PASSPHRASE,
      ledgerSequence: 200,
      ledgerId: "hash-200",
    });

    const entries = await readdir(dir);
    expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
    const finalCp = JSON.parse(await readFile(cpPath, "utf8")) as { ledgerSequence: number };
    expect(finalCp.ledgerSequence).toBe(200);

    await expect(
      writeCheckpointJsonFile(subDirPath, {
        network: "testnet",
        networkPassphrase: TESTNET_PASSPHRASE,
        ledgerSequence: 300,
        ledgerId: "hash-300",
      }),
    ).rejects.toThrow();
  });

  it("drops secret-shaped extras from checkpoint output instead of persisting canaries", async () => {
    const dir = await makeTempDir();
    const cpPath = join(dir, "checkpoint-canary.json");
    const checkpointWithExtras = {
      network: "testnet",
      networkPassphrase: TESTNET_PASSPHRASE,
      ledgerSequence: 321,
      ledgerId: "hash-321",
      rootSeed: TEST_ONLY_ROOT_SEED,
      secret: TEST_ONLY_FAKE_SECRET,
      rpcUrl: "https://user:password@rpc.example.org/v1?apiKey=checkpoint-canary#fragment-canary",
    } as Parameters<typeof writeCheckpointJsonFile>[1];

    await writeCheckpointJsonFile(cpPath, checkpointWithExtras);

    const persistedText = await readFile(cpPath, "utf8");
    expect(persistedText).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(persistedText).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(persistedText).not.toContain("checkpoint-canary");
    expect(persistedText).not.toContain("fragment-canary");
    expect(persistedText).not.toContain("password");

    const persisted = JSON.parse(persistedText) as Record<string, unknown>;
    expect(Object.keys(persisted)).toEqual([
      "network",
      "networkPassphrase",
      "ledgerSequence",
      "ledgerId",
    ]);
    expect(persisted["ledgerSequence"]).toBe(321);
  });

  it("redacts canary secrets from human stderr on RPC failures", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "stderr-canary.json");
    const queryCanary = "stderr-query-canary";
    const fragmentCanary = "stderr-fragment-canary";
    const bearerCanary = "stderr-bearer-canary";

    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );

    const cap = captureIo();
    expect(
      await runCli(["verify", manifestPath], cap.io, {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getNetwork: () =>
              Promise.reject(
                new Error(
                  `RPC failure Bearer ${bearerCanary} at https://user:password@node.example/rpc?api_key=${queryCanary}#${fragmentCanary} ${TEST_ONLY_FAKE_SECRET} ${TEST_ONLY_ROOT_SEED}`,
                ),
              ),
          }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    const stderr = cap.stderrLines.join("\n");
    const stdout = cap.stdoutLines.join("\n");
    expect(stderr.length).toBeGreaterThan(0);
    for (const surface of [stderr, stdout]) {
      expect(surface).not.toContain(TEST_ONLY_ROOT_SEED);
      expect(surface).not.toContain(TEST_ONLY_FAKE_SECRET);
      expect(surface).not.toContain(bearerCanary);
      expect(surface).not.toContain(queryCanary);
      expect(surface).not.toContain(fragmentCanary);
      expect(surface).not.toContain("password");
    }
  });

  it("verifies Friendbot response accountId and post-funding RPC accountId strictly", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "fb-verify.json");
    const deployerPk = getTestnetPk("deployer");
    const wrongPk = getTestnetPk("wrong-account");

    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );

    // 1. Mismatched Friendbot response accountId -> RPC_OR_IO_ERROR (4)
    const fbMismatchCap = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        fbMismatchCap.io,
        {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => createFakeRpc(),
        createFriendbotClient: () => ({
          fundAccount: () =>
            Promise.resolve({
              status: "funded",
              network: "testnet",
              accountId: wrongPk,
              endpointUrl: "https://friendbot.stellar.org/",
              attempts: 1,
              accountVerifiedOnLedger: false,
            }),
        }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    // 2. RPC getAccountEntry returns mismatched accountId after Friendbot -> funded_unverified + exit 4
    const rpcMismatchCap = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        rpcMismatchCap.io,
        {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => {
          let calls = 0;
          return createFakeRpc({
            getAccountEntry: () => {
              calls++;
              return Promise.resolve(calls === 1 ? null : accountEntry(wrongPk));
            },
          });
        },
        createFriendbotClient: () => ({
          fundAccount: () =>
            Promise.resolve({
              status: "funded",
              network: "testnet",
              accountId: deployerPk,
              endpointUrl: "https://friendbot.stellar.org/",
              attempts: 1,
              accountVerifiedOnLedger: false,
            }),
        }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(rpcMismatchCap.stdoutLines.join("\n")).toContain("funded_unverified");

    // 3. RPC getAccountEntry throws during post-Friendbot check -> funded_unverified + exit 4
    const rpcVerifyErrCap = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        rpcVerifyErrCap.io,
        {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => {
          let calls = 0;
          return createFakeRpc({
            getAccountEntry: () => {
              calls++;
              if (calls === 1) return Promise.resolve(null);
              return Promise.reject(new Error(`RPC error ${TEST_ONLY_FAKE_SECRET}`));
            },
          });
        },
        createFriendbotClient: () => ({
          fundAccount: () =>
            Promise.resolve({
              status: "funded",
              network: "testnet",
              accountId: deployerPk,
              endpointUrl: "https://friendbot.stellar.org/",
              attempts: 1,
              accountVerifiedOnLedger: false,
            }),
        }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    const verifyErrOut = rpcVerifyErrCap.stdoutLines.join("\n");
    expect(verifyErrOut).toContain("funded_unverified");
    expect(verifyErrOut).not.toContain(TEST_ONLY_FAKE_SECRET);
  });

  it("distinguishes precursor deferrals from unsigned builder failures and exits non-zero on failures", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "builder-fail.json");
    const pkA = getTestnetPk("deployer");

    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "deployer", source: "external", publicKey: pkA }],
        sacs: [{ asset: "native", source: "deployer" }],
      }),
    );

    const failCap = captureIo();
    expect(
      await runCli(["seed", manifestPath, "--dry-run", "--json"], failCap.io, {
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(id === pkA ? accountEntry(pkA) : null),
            getAccountSummary: () =>
              Promise.reject(new RpcRequestError("getAccountSummary", "timeout reading sequence")),
          }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);

    const failOut = JSON.parse(failCap.stdoutLines.join("\n")) as {
      ok: boolean;
      unsignedTransactions: { status: string; errorCode?: string }[];
      diagnostics: { code: string }[];
    };
    expect(failOut.ok).toBe(false);
    expect(failOut.unsignedTransactions[0]?.status).toBe("failed");
    expect(failOut.unsignedTransactions[0]?.errorCode).toBe("RPC_ERROR");
    expect(failOut.diagnostics.some((d) => d.code === "UNSIGNED_TX_BUILD_FAILED")).toBe(true);
  });

  it("skips --write-checkpoint in verify when RPC observations fail or any reconciliation step is unknown", async () => {
    const dir = await makeTempDir();
    const healthFailManifest = join(dir, "ok-verify.json");
    const unknownVerifyManifest = join(dir, "unknown-verify.json");
    const skipCpA = join(dir, "skip-health.json");
    const skipCpB = join(dir, "skip-unknown.json");
    const pkA = getTestnetPk("a");
    const pkB = getTestnetPk("b");

    await writeFile(
      healthFailManifest,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "a", source: "external", publicKey: pkA }],
      }),
    );
    await writeFile(
      unknownVerifyManifest,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "a", source: "external", publicKey: pkA },
          { alias: "b", source: "external", publicKey: pkB },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
      }),
    );

    // 1. Optional getHealth failure during verify -> RPC_OBSERVATION_FAILED -> skips checkpoint write
    const capA = captureIo();
    expect(
      await runCli(["verify", healthFailManifest, "--write-checkpoint", skipCpA, "--json"], capA.io, {
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            getHealth: () => Promise.reject(new Error("health unavailable")),
          }),
      }),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(capA.stdoutLines.join("\n")).toContain("CHECKPOINT_WRITE_SKIPPED");
    await expect(readFile(skipCpA, "utf8")).rejects.toThrow();

    // 2. Unverifiable payment (unknown > 0) during verify -> skips checkpoint write
    const capB = captureIo();
    expect(
      await runCli(
        ["verify", unknownVerifyManifest, "--write-checkpoint", skipCpB, "--json"],
        capB.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(capB.stdoutLines.join("\n")).toContain("CHECKPOINT_WRITE_SKIPPED");
    await expect(readFile(skipCpB, "utf8")).rejects.toThrow();
  });

  it("live seed passes payment unknown through Gate F but blocks it without opt-in (exit 5, no submit)", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "pay-no-optin.json");
    const pkA = getTestnetPk("ext-a");
    const pkB = getTestnetPk("ext-b");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [
          { alias: "ext-a", source: "external", publicKey: pkA },
          { alias: "ext-b", source: "external", publicKey: pkB },
        ],
        payments: [{ from: "ext-a", to: "ext-b", asset: "native", amount: "5" }],
      }),
    );
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const cap = captureIo();
    const exit = await runCli(
      ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
      cap.io,
      {
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            sendSignedTransaction: sendSpy,
          }),
      },
    );
    expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(sendSpy).not.toHaveBeenCalled();
    const out = JSON.parse(cap.stdoutLines.join("\n")) as {
      verification: { paymentEvidenceDischarge: { applicable: boolean; discharged: boolean } };
      steps: { id: string; status: string }[];
      diagnostics: { code: string }[];
    };
    expect(out.verification.paymentEvidenceDischarge.applicable).toBe(true);
    expect(out.verification.paymentEvidenceDischarge.discharged).toBe(false);
    expect(out.steps.find((s) => s.id === "payment:0")?.status).toBe("unknown");
    expect(out.diagnostics.some((d) => d.code === "EXECUTOR_PAYMENT_OPT_IN_REQUIRED")).toBe(true);
  });

  it("live seed with opt-in executes the payment, exits 0 without convergence claim, and leaves checkpoint bytes unchanged", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "pay-optin.json");
    const cpPath = join(dir, "checkpoint.json");
    const sentinel = '{"sentinel":"pre-existing-checkpoint-bytes"}\n';
    await writeFile(cpPath, sentinel, "utf8");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "a", source: "derived" },
          { alias: "b", source: "derived" },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
      }),
    );
    const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
    const cap = captureIo();
    const exit = await runCli(
      [
        "seed",
        manifestPath,
        "--evidence-store",
        join(dir, "evidence.json"),
        "--allow-payments",
        "--write-checkpoint",
        cpPath,
        "--json",
      ],
      cap.io,
      {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            sendSignedTransaction: sendSpy,
          }),
      },
    );
    expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const out = JSON.parse(cap.stdoutLines.join("\n")) as {
      signed: boolean;
      submitted: boolean;
      checkpointWrittenTo?: string;
      verification: {
        ledgerConverged: boolean;
        paymentEvidenceDischarge: { discharged: boolean };
      };
      steps: { id: string; status: string }[];
      diagnostics: { code: string }[];
    };
    expect(out.signed).toBe(true);
    expect(out.submitted).toBe(true);
    expect(out.verification.ledgerConverged).toBe(false);
    expect(out.verification.paymentEvidenceDischarge.discharged).toBe(true);
    expect(out.steps.find((s) => s.id === "payment:0")?.status).toBe("unknown");
    expect(out.checkpointWrittenTo).toBeUndefined();
    expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
    expect(await readFile(cpPath, "utf8")).toBe(sentinel);
  });

  it("live seed halts before composition when Friendbot funding is unverified", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "fb-unverified.json");
    const evidencePath = join(dir, "evidence.json");
    const deployerPk = getTestnetPk("deployer");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const cap = captureIo();
    const exit = await runCli(
      ["seed", manifestPath, "--evidence-store", evidencePath, "--json"],
      cap.io,
      {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: () => Promise.resolve(null),
            sendSignedTransaction: sendSpy,
          }),
        createFriendbotClient: () => ({
          fundAccount: () =>
            Promise.resolve({
              status: "funded",
              network: "testnet",
              accountId: deployerPk,
              endpointUrl: "https://friendbot.stellar.org/",
              attempts: 1,
              accountVerifiedOnLedger: false,
            } as FriendbotFundingResult),
        }),
      },
    );
    expect(exit).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(cap.stdoutLines.join("\n")).toContain("FRIENDBOT_NOT_VERIFIED");
    expect(sendSpy).not.toHaveBeenCalled();
    await expect(readFile(evidencePath, "utf8")).rejects.toThrow();
  });

  it("live seed blocks non-payment unknown at Gate F and fails closed on corrupt evidence or missing RPC capability", async () => {
    const dir = await makeTempDir();
    const pkA = getTestnetPk("ext-a");
    const manifestPath = join(dir, "unknown-live.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );

    // Non-payment unknown (unfunded external account) -> Gate F blocks (5).
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const capUnknown = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        capUnknown.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: () => Promise.resolve(null),
              sendSignedTransaction: sendSpy,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(capUnknown.stdoutLines.join("\n")).toContain("BLOCKING_UNRESOLVED_RESOURCES");
    expect(sendSpy).not.toHaveBeenCalled();

    // Corrupt evidence store -> fail closed (4), never an empty-history reset.
    const corruptPath = join(dir, "corrupt.json");
    const presentPath = join(dir, "present.json");
    await writeFile(
      presentPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    await writeFile(corruptPath, "{not json", "utf8");
    const capCorrupt = captureIo();
    expect(
      await runCli(
        ["seed", presentPath, "--evidence-store", corruptPath, "--json"],
        capCorrupt.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(capCorrupt.stdoutLines.join("\n")).toContain("Evidence store is corrupt or mismatched.");
    expect(sendSpy).not.toHaveBeenCalled();

    // Missing executor RPC capability -> fail closed (4) before composition.
    const capGuard = captureIo();
    expect(
      await runCli(
        ["seed", presentPath, "--evidence-store", join(dir, "evidence2.json"), "--json"],
        capGuard.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: undefined as unknown as CliRpcClient["sendSignedTransaction"],
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(capGuard.stdoutLines.join("\n")).toContain("EXECUTOR_RPC_CAPABILITY_MISSING");
  });

  it("live seed writes checkpoints only for eligible non-payment manifests and dry-run never opens the evidence store", async () => {
    const dir = await makeTempDir();
    const pkA = getTestnetPk("ext-a");
    const manifestPath = join(dir, "present-live.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    const fakeRpc = () =>
      createFakeRpc({ getAccountEntry: (id) => Promise.resolve(accountEntry(id)) });

    // Eligible non-payment manifest -> checkpoint written, no skip diagnostic.
    const cpPath = join(dir, "checkpoint.json");
    const capWrite = captureIo();
    expect(
      await runCli(
        [
          "seed",
          manifestPath,
          "--evidence-store",
          join(dir, "evidence.json"),
          "--write-checkpoint",
          cpPath,
          "--json",
        ],
        capWrite.io,
        { createRpcClient: fakeRpc },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    const writeOut = JSON.parse(capWrite.stdoutLines.join("\n")) as {
      checkpointWrittenTo?: string;
      diagnostics: { code: string }[];
    };
    expect(writeOut.checkpointWrittenTo).toBe(cpPath);
    expect(writeOut.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(false);
    const written = JSON.parse(await readFile(cpPath, "utf8")) as { network: string };
    expect(written.network).toBe("testnet");

    // No checkpoint requested -> no skip diagnostic either.
    const capNoRequest = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        capNoRequest.io,
        { createRpcClient: fakeRpc },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(capNoRequest.stdoutLines.join("\n")).not.toContain("CHECKPOINT_WRITE_SKIPPED");

    // Dry-run never opens the evidence store and never submits.
    const dryEvidencePath = join(dir, "dry-evidence.json");
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const capDry = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--dry-run", "--evidence-store", dryEvidencePath, "--json"],
        capDry.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy).not.toHaveBeenCalled();
    await expect(readFile(dryEvidencePath, "utf8")).rejects.toThrow();

    // Live execution without --evidence-store fails before Friendbot/mutation.
    const capMissing = captureIo();
    expect(
      await runCli(["seed", manifestPath, "--json"], capMissing.io, { createRpcClient: fakeRpc }),
    ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    expect(capMissing.stdoutLines.join("\n")).toContain("EVIDENCE_STORE_PATH_REQUIRED");
  });

  it("live seed preflights the evidence store before Friendbot funding (corrupt and locked stores fail closed)", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "fb-preflight.json");
    const deployerPk = getTestnetPk("deployer");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    const fundedResult: FriendbotFundingResult = {
      status: "funded",
      network: "testnet",
      accountId: deployerPk,
      endpointUrl: "https://friendbot.stellar.org/",
      attempts: 1,
      accountVerifiedOnLedger: false,
    };

    // Corrupt store: preflight load fails before any Friendbot request.
    const corruptPath = join(dir, "corrupt-evidence.json");
    await writeFile(corruptPath, "{corrupt", "utf8");
    const fundSpyCorrupt = vi.fn(() => Promise.resolve(fundedResult));
    const sendSpyCorrupt = vi.fn(() => Promise.reject(new Error("must not submit")));
    const capCorrupt = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", corruptPath, "--json"],
        capCorrupt.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: () => Promise.resolve(null),
              sendSignedTransaction: sendSpyCorrupt,
            }),
          createFriendbotClient: () => ({ fundAccount: fundSpyCorrupt }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(capCorrupt.stdoutLines.join("\n")).toContain("STORE_CORRUPT");
    expect(fundSpyCorrupt).not.toHaveBeenCalled();
    expect(sendSpyCorrupt).not.toHaveBeenCalled();

    // Locked store (pre-existing lock file): also fails before funding.
    const lockedPath = join(dir, "locked-evidence.json");
    await writeFile(`${lockedPath}.lock`, "", "utf8");
    const fundSpyLocked = vi.fn(() => Promise.resolve(fundedResult));
    const capLocked = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", lockedPath, "--json"],
        capLocked.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: () => Promise.resolve(null),
              sendSignedTransaction: sendSpyCorrupt,
            }),
          createFriendbotClient: () => ({ fundAccount: fundSpyLocked }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(capLocked.stdoutLines.join("\n")).toContain("LOCK_CONTENDED");
    expect(fundSpyLocked).not.toHaveBeenCalled();
    expect(sendSpyCorrupt).not.toHaveBeenCalled();
  });

  it("live seed exits 4 when post-run reconciliation fails RPC observation despite discharged payment evidence", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "pay-postrun.json");
    const evidencePath = join(dir, "evidence.json");
    const cpPath = join(dir, "checkpoint.json");
    const sentinel = '{"sentinel":"keep-me"}\n';
    await writeFile(cpPath, sentinel, "utf8");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "a", source: "derived" },
          { alias: "b", source: "derived" },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
      }),
    );
    const healthy = {
      status: "healthy" as const,
      latestLedger: 1200,
      oldestLedger: 100,
      ledgerRetentionWindow: 1000,
    };
    let healthCalls = 0;
    let failPostRunHealth = false;
    const makeRpc = () =>
      createFakeRpc({
        getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
        getHealth: () => {
          healthCalls += 1;
          return !failPostRunHealth || healthCalls === 1
            ? Promise.resolve(healthy)
            : Promise.reject(new Error("health unavailable"));
        },
        sendSignedTransaction: () => Promise.reject(new Error("transport after send")),
      });
    const deps = {
      env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
      createRpcClient: makeRpc,
    };

    // Run 1 establishes discharged payment evidence.
    healthCalls = 0;
    failPostRunHealth = false;
    const capFirst = captureIo();
    expect(
      await runCli(
        ["seed", manifestPath, "--evidence-store", evidencePath, "--allow-payments", "--json"],
        capFirst.io,
        deps,
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);

    // Run 2: evidence already discharged; the fresh post-run reconciliation
    // fails RPC observation (second getHealth call) -> exit 4, no success.
    healthCalls = 0;
    failPostRunHealth = true;
    const capSecond = captureIo();
    expect(
      await runCli(
        [
          "seed",
          manifestPath,
          "--evidence-store",
          evidencePath,
          "--allow-payments",
          "--write-checkpoint",
          cpPath,
          "--json",
        ],
        capSecond.io,
        deps,
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    const out = JSON.parse(capSecond.stdoutLines.join("\n")) as {
      checkpointWrittenTo?: string;
      diagnostics: { code: string }[];
    };
    expect(out.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED")).toBe(true);
    expect(out.checkpointWrittenTo).toBeUndefined();
    expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
    expect(await readFile(cpPath, "utf8")).toBe(sentinel);
  });

  it("reports signed without submitted when persistence fails before send, and neither when prepare fails", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "pay-presend.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "a", source: "derived" },
          { alias: "b", source: "derived" },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
      }),
    );
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not be called")));
    const capPreSend = captureIo();
    expect(
      await runCli(
        [
          "seed",
          manifestPath,
          "--evidence-store",
          join(dir, "evidence.json"),
          "--allow-payments",
          "--json",
        ],
        capPreSend.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
          createEvidenceStore: (path, network) => {
            const real = createFilesystemExecutorEvidenceStore({ path, network });
            const failing: ExecutorEvidenceStore = {
              load: () => real.load(),
              persist: (attempt) => real.persist(attempt),
              withHistory: () =>
                Promise.reject(
                  new ExecutorEvidenceStoreError("STORE_WRITE_FAILED", "write failed"),
                ),
            };
            return failing;
          },
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(sendSpy).not.toHaveBeenCalled();
    const preSendOut = JSON.parse(capPreSend.stdoutLines.join("\n")) as {
      signed: boolean;
      submitted: boolean;
    };
    expect(preSendOut.signed).toBe(true);
    expect(preSendOut.submitted).toBe(false);

    // Prepare failure (unsupported SAC) -> neither signed nor submitted.
    const sacManifestPath = join(dir, "sac-only.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      sacManifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
        sacs: [{ asset: "native", source: "ext-a" }],
      }),
    );
    const capSac = captureIo();
    expect(
      await runCli(
        ["seed", sacManifestPath, "--evidence-store", join(dir, "evidence2.json"), "--json"],
        capSac.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.UNSUPPORTED_EXECUTION);
    const sacOut = JSON.parse(capSac.stdoutLines.join("\n")) as {
      signed: boolean;
      submitted: boolean;
    };
    expect(sacOut.signed).toBe(false);
    expect(sacOut.submitted).toBe(false);
    expect(sendSpy).not.toHaveBeenCalled();
  });

  it("apply and seed share the live pipeline; only seed emits SEED_DEPRECATED (JSON and human)", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "present-apply-seed.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    const fakeRpc = () =>
      createFakeRpc({ getAccountEntry: (id) => Promise.resolve(accountEntry(id)) });

    for (const command of ["apply", "seed"] as const) {
      const cap = captureIo();
      const exit = await runCli(
        [command, manifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        cap.io,
        { createRpcClient: fakeRpc },
      );
      expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        command: string;
        diagnostics: { code: string }[];
      };
      expect(out.command).toBe(command);
      const hasWarning = out.diagnostics.some((d) => d.code === "SEED_DEPRECATED");
      if (command === "seed") {
        expect(hasWarning).toBe(true);
        expect(cap.stdoutLines.join("\n")).toContain("'reseed seed' is deprecated");
      } else {
        expect(hasWarning).toBe(false);
        expect(cap.stdoutLines.join("\n")).not.toContain("SEED_DEPRECATED");
      }
    }
  });

  it("apply and seed dry-run behave identically except the deprecation warning, without opening the evidence store", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "dry-apply-seed.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    for (const command of ["apply", "seed"] as const) {
      const evidencePath = join(dir, `dry-evidence-${command}.json`);
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      const exit = await runCli(
        [command, manifestPath, "--dry-run", "--evidence-store", evidencePath, "--json"],
        cap.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        },
      );
      expect(exit).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(sendSpy).not.toHaveBeenCalled();
      await expect(readFile(evidencePath, "utf8")).rejects.toThrow();
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        command: string;
        mode: string;
        diagnostics: { code: string }[];
      };
      expect(out.command).toBe(command);
      expect(out.mode).toBe("dry-run");
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(command === "seed");
    }
  });

  it("live apply/seed without --evidence-store exit 2 before any submission", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "present-no-evidence.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    for (const command of ["apply", "seed"] as const) {
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      const exit = await runCli([command, manifestPath, "--json"], cap.io, {
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            sendSignedTransaction: sendSpy,
          }),
      });
      expect(exit).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      expect(sendSpy).not.toHaveBeenCalled();
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(out.diagnostics.some((d) => d.code === "EVIDENCE_STORE_PATH_REQUIRED")).toBe(true);
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(command === "seed");
    }
  });

  it("seed deprecation warning appears on early manifest, schema, and reference errors (absent for apply)", async () => {
    const dir = await makeTempDir();
    const pkA = getTestnetPk("ext-a");
    const schemaBadPath = join(dir, "schema-bad.json");
    await writeFile(schemaBadPath, "{}", "utf8");
    const refBadPath = join(dir, "ref-bad.json");
    await writeFile(
      refBadPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
        trustlines: [{ account: "ext-a", asset: "nope" }],
      }),
    );
    const cases: ReadonlyArray<{ readonly path: string; readonly expected: CliExitCode }> = [
      { path: join(dir, "does-not-exist.json"), expected: CLI_EXIT_CODES.RPC_OR_IO_ERROR },
      { path: schemaBadPath, expected: CLI_EXIT_CODES.VALIDATION_ERROR },
      { path: refBadPath, expected: CLI_EXIT_CODES.VALIDATION_ERROR },
    ];
    for (const command of ["seed", "apply"] as const) {
      for (const { path, expected } of cases) {
        const cap = captureIo();
        const exit = await runCli([command, path, "--json"], cap.io, {});
        expect(exit).toBe(expected);
        const out = JSON.parse(cap.stdoutLines.join("\n")) as {
          diagnostics: { code: string }[];
        };
        expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(command === "seed");
        if (command === "seed") {
          expect(cap.stdoutLines.join("\n")).toContain("SEED_DEPRECATED");
        } else {
          expect(cap.stdoutLines.join("\n")).not.toContain("SEED_DEPRECATED");
        }
      }
    }
  });

  it("apply and seed paired safety: reset abort and payment without opt-in behave identically except the warning", async () => {
    const dir = await makeTempDir();
    const fbManifestPath = join(dir, "fb-paired.json");
    const resetCpPath = join(dir, "reset-cp.json");
    await writeFile(
      fbManifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
      }),
    );
    await writeFile(
      resetCpPath,
      JSON.stringify({
        network: "testnet",
        networkPassphrase: TESTNET_PASSPHRASE,
        ledgerSequence: 999999,
        ledgerId: "old-hash",
        closeTime: "1699000000",
      }),
    );
    for (const command of ["apply", "seed"] as const) {
      const fundSpy = vi.fn();
      const cap = captureIo();
      const exit = await runCli(
        [command, fbManifestPath, "--checkpoint", resetCpPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        cap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => createFakeRpc(),
          createFriendbotClient: () => ({ fundAccount: fundSpy }),
        },
      );
      expect(exit).toBe(CLI_EXIT_CODES.RESET_DETECTED);
      expect(fundSpy).not.toHaveBeenCalled();
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        command: string;
        diagnostics: { code: string }[];
      };
      expect(out.command).toBe(command);
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(command === "seed");
      if (command === "apply") {
        expect(cap.stdoutLines.join("\n")).not.toContain("SEED_DEPRECATED");
      }
    }

    const payManifestPath = join(dir, "pay-paired.json");
    await writeFile(
      payManifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "a", source: "derived" },
          { alias: "b", source: "derived" },
        ],
        payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
      }),
    );
    for (const command of ["apply", "seed"] as const) {
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      const exit = await runCli(
        [command, payManifestPath, "--evidence-store", join(dir, "evidence.json"), "--json"],
        cap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        },
      );
      expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
      expect(sendSpy).not.toHaveBeenCalled();
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        command: string;
        diagnostics: { code: string }[];
      };
      expect(out.command).toBe(command);
      expect(out.diagnostics.some((d) => d.code === "EXECUTOR_PAYMENT_OPT_IN_REQUIRED")).toBe(true);
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(command === "seed");
    }
  });

  it("help lists apply as canonical and seed as deprecated; --accept-reset remains rejected for both", async () => {
    const helpCap = captureIo();
    expect(await runCli(["--help"], helpCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const help = helpCap.stdoutLines.join("\n");
    expect(help).toContain("apply");
    expect(help).toContain("seed");
    expect(help).toContain("Deprecated alias");
    expect(help).not.toContain("--accept-reset");

    const dir = await makeTempDir();
    const manifestPath = join(dir, "accept-reset.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    for (const command of ["apply", "seed"] as const) {
      const cap = captureIo();
      expect(
        await runCli([command, manifestPath, "--accept-reset", "--json"], cap.io, {}),
      ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    }
  });

  it("seed parser-level failures carry SEED_DEPRECATED (JSON and human); apply and unrelated commands do not", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "parser-fail.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );

    const seedCases: ReadonlyArray<readonly string[]> = [
      ["seed", manifestPath, "--accept-reset", "--json"],
      ["seed", manifestPath, "--unknown-flag", "--json"],
      ["seed", "--json"],
    ];
    for (const args of seedCases) {
      const cap = captureIo();
      expect(await runCli(args, cap.io, {})).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(true);
    }
    // Human output (non-JSON) also carries the warning.
    const humanCap = captureIo();
    expect(
      await runCli(["seed", manifestPath, "--accept-reset"], humanCap.io, {}),
    ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    expect(humanCap.stderrLines.join("\n")).toContain("SEED_DEPRECATED");
    expect(humanCap.stderrLines.join("\n")).toContain("'reseed seed' is deprecated");

    // apply parser failures and unrelated invalid commands: no warning.
    const absentCases: ReadonlyArray<readonly string[]> = [
      ["apply", manifestPath, "--accept-reset", "--json"],
      ["apply", manifestPath, "--unknown-flag", "--json"],
      ["apply", "--json"],
      ["bogus", manifestPath, "--json"],
      ["--unknown-flag", manifestPath, "--json"],
    ];
    for (const args of absentCases) {
      const cap = captureIo();
      expect(await runCli(args, cap.io, {})).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(false);
      expect(cap.stdoutLines.join("\n")).not.toContain("SEED_DEPRECATED");
    }

    // A flag value that looks like a command name is not mistaken for it.
    const valueCap = captureIo();
    expect(
      await runCli(
        ["--manifest", "seed", "--unknown-flag", "--json"],
        valueCap.io,
        {},
      ),
    ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    expect(valueCap.stdoutLines.join("\n")).not.toContain("SEED_DEPRECATED");
  });
});
