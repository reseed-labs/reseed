import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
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
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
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

// Hashes raw checkpoint file bytes for before/after equality checks only;
// this is a file-integrity digest, never password hashing.
function sha256Hex(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

async function checkpointSha256(filePath: string): Promise<string> {
  return sha256Hex(await readFile(filePath));
}

async function expectNoCheckpointTmpFiles(dir: string): Promise<void> {
  const entries = await readdir(dir);
  expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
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

describe("@reseed-labs/cli commands, exit codes, and security", () => {
  it("documents both comparison targets and keeps help and version plain text with --json", async () => {
    const help = captureIo();
    expect(await runCli(["--help", "--json"], help.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const text = help.stdoutLines.join("\n");
    expect(text).toContain("--compare-profile <name>");
    expect(text).toMatch(/--compare <manifest>.*plan.*diff/);
    expect(text).toContain("reseed recover");
    expect(help.stderrLines).toEqual([]);
    const version = captureIo();
    expect(await runCli(["--version", "--json"], version.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const pkg = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
    expect(version.stdoutLines).toEqual([pkg.version]);
    expect(version.stderrLines).toEqual([]);
  });

  it("handles help, version, and rejects invalid CLI arguments cleanly with exit code 2", async () => {
    const helpCap = captureIo();
    expect(await runCli(["--help"], helpCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(helpCap.stdoutLines[0]).toContain("Usage:");

    const verCap = captureIo();
    expect(await runCli(["--version"], verCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const manifest = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
    expect(verCap.stdoutLines[0]).toBe(manifest.version);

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
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence-mismatch.json"), "--json"],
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
        ["seed", manifestPath, "--evidence-store", join(dir, "evidence-rpc-error.json"), "--json"],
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

  it("live seed with opt-in executes the payment, exits 0 without convergence claim, and promotes the checkpoint on D6.4 discharge", async () => {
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
    expect(out.checkpointWrittenTo).toBe(cpPath);
    expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(false);
    const promoted = JSON.parse(await readFile(cpPath, "utf8")) as {
      network: string;
      ledgerSequence: number;
      ledgerId: string;
    };
    expect(promoted.network).toBe("testnet");
    expect(promoted.ledgerSequence).toBe(1200);
    expect(promoted.ledgerId).toBe("ledger-1200");
    expect(await readFile(cpPath, "utf8")).not.toBe(sentinel);
    await expectNoCheckpointTmpFiles(dir);
  });

  it("prior payment lineage discharges across an accepted reset without resubmission and promotes", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "pay-lineage.json");
    const evidencePath = join(dir, "evidence.json");
    const run1CpPath = join(dir, "run1-checkpoint.json");
    const baselinePath = join(dir, "baseline-checkpoint.json");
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
    // Pre-reset baseline: blocking (suspected) against the fake live RPC
    // (latest ledger 1200 at closeTime 1700001000).
    await writeFile(
      baselinePath,
      `${JSON.stringify(
        {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 999999,
          ledgerId: "old-hash",
          closeTime: "1699000000",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const paymentAttempts = async () => {
      const history = JSON.parse(await readFile(evidencePath, "utf8")) as {
        attempts: { stepKind: string; stage: string; attemptId: string }[];
      };
      return history.attempts.filter((a) => a.stepKind === "payment");
    };

    // Invocation 1: payment executes and persists validated success evidence.
    const sendSpy1 = vi.fn(() => Promise.reject(new Error("transport after send")));
    const cap1 = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--evidence-store",
          evidencePath,
          "--allow-payments",
          "--write-checkpoint",
          run1CpPath,
          "--json",
        ],
        cap1.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy1,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy1).toHaveBeenCalledTimes(1);
    const out1 = JSON.parse(cap1.stdoutLines.join("\n")) as {
      checkpointWrittenTo?: string;
      verification: {
        paymentEvidenceDischarge: {
          discharged: boolean;
          payments: { attemptId?: string }[];
        };
      };
    };
    expect(out1.checkpointWrittenTo).toBe(run1CpPath);
    expect(out1.verification.paymentEvidenceDischarge.discharged).toBe(true);
    const firstAttemptId = out1.verification.paymentEvidenceDischarge.payments[0]?.attemptId;
    expect(firstAttemptId).toBeDefined();
    expect(await paymentAttempts()).toHaveLength(1);

    // Invocation 2: accepted reset, same evidence store, same payment.
    const sendSpy2 = vi.fn(() => Promise.reject(new Error("must not resubmit")));
    const cap2 = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          baselinePath,
          "--write-checkpoint",
          baselinePath,
          "--evidence-store",
          evidencePath,
          "--allow-payments",
          "--json",
        ],
        cap2.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy2,
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    expect(sendSpy2).not.toHaveBeenCalled();
    const out2 = JSON.parse(cap2.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      submitted: boolean;
      checkpointWrittenTo?: string;
      resetDetection: { status: string; evidence: { previousCheckpoint?: { ledgerSequence: number } } };
      postExecutionResetDetection?: { status: string };
      verification: {
        nonPaymentStepsPresent: boolean;
        ledgerConverged: boolean;
        paymentEvidenceDischarge: {
          discharged: boolean;
          payments: { stepId: string; discharged: boolean; attemptId?: string }[];
        };
      };
      steps: { id: string; status: string }[];
      diagnostics: { code: string }[];
    };
    expect(out2.resetAccepted).toBe(true);
    expect(out2.resetDetection.status).toBe("suspected_reset");
    expect(out2.resetDetection.evidence.previousCheckpoint?.ledgerSequence).toBe(999999);
    expect(out2.postExecutionResetDetection?.status).toBe("suspected_reset");
    expect(out2.submitted).toBe(false);
    expect(out2.verification.nonPaymentStepsPresent).toBe(true);
    expect(out2.verification.paymentEvidenceDischarge.discharged).toBe(true);
    expect(out2.verification.paymentEvidenceDischarge.payments).toEqual([
      { stepId: "payment:0", discharged: true, attemptId: firstAttemptId },
    ]);
    expect(out2.verification.ledgerConverged).toBe(false);
    expect(out2.steps.find((s) => s.id === "payment:0")?.status).toBe("unknown");
    expect(out2.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(true);
    expect(out2.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(false);
    expect(out2.checkpointWrittenTo).toBe(baselinePath);
    const promoted = JSON.parse(await readFile(baselinePath, "utf8")) as {
      ledgerSequence: number;
      ledgerId: string;
    };
    expect(promoted.ledgerSequence).toBe(1200);
    expect(promoted.ledgerId).toBe("ledger-1200");
    // Still exactly one payment attempt in durable evidence: no resubmission.
    expect(await paymentAttempts()).toHaveLength(1);
    expect((await paymentAttempts())[0]?.attemptId).toBe(firstAttemptId);
    await expectNoCheckpointTmpFiles(dir);
  });

  it("payment promotion preserves the checkpoint byte-for-byte on every ineligible outcome", async () => {
    const root = await makeTempDir();
    const bPk = getTestnetPk("b");

    const writeManifest = async (name: string, value: unknown) => {
      const path = join(root, name);
      await writeFile(path, JSON.stringify(value));
      return path;
    };
    const payManifestPath = await writeManifest("pay.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "a", source: "derived" },
        { alias: "b", source: "derived" },
      ],
      payments: [{ from: "a", to: "b", asset: "native", amount: "5" }],
    });
    const pay6ManifestPath = await writeManifest("pay6.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "a", source: "derived" },
        { alias: "b", source: "derived" },
      ],
      payments: [{ from: "a", to: "b", asset: "native", amount: "6" }],
    });
    const payCBManifestPath = await writeManifest("pay-cb.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "a", source: "derived" },
        { alias: "b", source: "derived" },
        { alias: "c", source: "derived" },
      ],
      payments: [{ from: "c", to: "b", asset: "native", amount: "5" }],
    });
    const twoPayManifestPath = await writeManifest("pay-two.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "a", source: "derived" },
        { alias: "b", source: "derived" },
        { alias: "c", source: "derived" },
      ],
      payments: [
        { from: "a", to: "b", asset: "native", amount: "5" },
        { from: "a", to: "c", asset: "native", amount: "5" },
      ],
    });

    const env = { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED };
    const pendingObs = (txHash: string): TransactionObservationResult => ({
      outcome: "unknown",
      ambiguous: true,
      network: "testnet",
      txHash,
      getStatus: "NOT_FOUND",
      diagnostic: "not found yet",
    });
    const failedObs = (txHash: string): TransactionObservationResult => ({
      outcome: "failed",
      ambiguous: false,
      network: "testnet",
      txHash,
      getStatus: "FAILED",
      resultCode: "txFailed",
      ledger: 1200,
      diagnostic: "terminal failure",
    });

    const makeCase = async (name: string) => {
      const caseDir = join(root, name);
      await mkdir(caseDir, { recursive: true });
      const cpPath = join(caseDir, "checkpoint.json");
      await writeFile(
        cpPath,
        `${JSON.stringify(
          {
            network: "testnet",
            networkPassphrase: TESTNET_PASSPHRASE,
            ledgerSequence: 1000,
            ledgerId: "hash-1000",
            closeTime: "1700000000",
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const beforeHash = await checkpointSha256(cpPath);
      const evidencePath = join(caseDir, "evidence.json");
      const expectPreserved = async () => {
        expect(await checkpointSha256(cpPath)).toBe(beforeHash);
        await expectNoCheckpointTmpFiles(caseDir);
      };
      const args = (manifest: string, extra: readonly string[] = []) => [
        "apply",
        manifest,
        "--evidence-store",
        evidencePath,
        "--allow-payments",
        "--write-checkpoint",
        cpPath,
        ...extra,
        "--json",
      ];
      return { caseDir, cpPath, evidencePath, expectPreserved, args };
    };

    const presentDeps = (sendSpy: CliRpcClient["sendSignedTransaction"]) => ({
      env,
      createRpcClient: () =>
        createFakeRpc({
          getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
          sendSignedTransaction: sendSpy,
        }),
    });

    // Establishes a successful payment in the case evidence store (run 1).
    // Deliberately no --write-checkpoint here: the case sentinel must remain
    // the byte-for-byte reference for the run-under-test that follows.
    const seedSuccess = async (
      c: Awaited<ReturnType<typeof makeCase>>,
      manifest: string = payManifestPath,
    ) => {
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(
          ["apply", manifest, "--evidence-store", c.evidencePath, "--allow-payments", "--json"],
          cap.io,
          presentDeps(sendSpy),
        ),
      ).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(sendSpy).toHaveBeenCalledTimes(1);
    };

    // 1. Ambiguous/pending payment observation.
    {
      const c = await makeCase("ambiguous");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.args(payManifestPath), cap.io, {
          env,
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
              getTransactionStatus: (txHash) => Promise.resolve(pendingObs(txHash)),
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(cap.stdoutLines.join("\n")).toContain("CHECKPOINT_WRITE_SKIPPED");
      await c.expectPreserved();
    }

    // 2. Terminal failure observation.
    {
      const c = await makeCase("terminal-failure");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.args(payManifestPath), cap.io, {
          env,
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
              getTransactionStatus: (txHash) => Promise.resolve(failedObs(txHash)),
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      await c.expectPreserved();
    }

    // 3. Incomplete success evidence (SUCCESS status but wrong result code):
    // discharge must refuse; checkpoint bytes unchanged either way.
    {
      const c = await makeCase("incomplete-success");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      const exit = await runCli(c.args(payManifestPath), cap.io, {
        env,
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            sendSignedTransaction: sendSpy,
            getTransactionStatus: (txHash) =>
              Promise.resolve({
                outcome: "success" as const,
                ambiguous: false,
                network: "testnet" as const,
                txHash,
                getStatus: "SUCCESS" as const,
                resultCode: "txFailed",
                ledger: 1200,
                diagnostic: "contradictory evidence",
              }),
          }),
      });
      expect(exit).not.toBe(CLI_EXIT_CODES.SUCCESS);
      await c.expectPreserved();
    }

    // 4. Mismatched fingerprint: same payment slot, changed amount in run 2.
    {
      const c = await makeCase("fingerprint-mismatch");
      await seedSuccess(c);
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(await runCli(c.args(pay6ManifestPath), cap.io, presentDeps(sendSpy))).toBe(
        CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
      );
      expect(sendSpy).not.toHaveBeenCalled();
      expect(cap.stdoutLines.join("\n")).toContain("CHECKPOINT_WRITE_SKIPPED");
      await c.expectPreserved();
    }

    // 5. Unmatched prior history: recorded a->b payment absent from run 2 (c->b).
    {
      const c = await makeCase("unmatched-history");
      await seedSuccess(c);
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(await runCli(c.args(payCBManifestPath), cap.io, presentDeps(sendSpy))).toBe(
        CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
      );
      expect(sendSpy).not.toHaveBeenCalled();
      await c.expectPreserved();
    }

    // 6. Multi-payment: second payment stays pending -> nothing promotes.
    {
      const c = await makeCase("multi-payment");
      let observations = 0;
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.args(twoPayManifestPath), cap.io, {
          env,
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
              getTransactionStatus: (txHash) => {
                observations += 1;
                return Promise.resolve(observations === 1 ? {
                  outcome: "success" as const,
                  ambiguous: false,
                  network: "testnet" as const,
                  txHash,
                  getStatus: "SUCCESS" as const,
                  resultCode: "txSuccess",
                  ledger: 1200,
                  diagnostic: "",
                } : pendingObs(txHash));
              },
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sendSpy).toHaveBeenCalledTimes(2);
      await c.expectPreserved();
    }

    // 7. Non-payment resource missing in the post-execution report.
    {
      const c = await makeCase("nonpayment-missing-post");
      let sent = false;
      const sendSpy = vi.fn(() => {
        sent = true;
        return Promise.reject(new Error("transport after send"));
      });
      const cap = captureIo();
      const exit = await runCli(c.args(payManifestPath), cap.io, {
        env,
        createRpcClient: () =>
          createFakeRpc({
            getAccountEntry: (id) =>
              Promise.resolve(id === bPk && sent ? null : accountEntry(id)),
            sendSignedTransaction: sendSpy,
          }),
      });
      expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        verification: { paymentEvidenceDischarge: { discharged: boolean } };
        diagnostics: { code: string; message: string }[];
      };
      expect(out.verification.paymentEvidenceDischarge.discharged).toBe(true);
      expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
      await c.expectPreserved();
    }

    // 8. Inconclusive reset verification blocks promotion even when discharged.
    {
      const c = await makeCase("inconclusive");
      const lagCpPath = join(c.caseDir, "lag-checkpoint.json");
      await writeFile(
        lagCpPath,
        `${JSON.stringify(
          {
            network: "testnet",
            networkPassphrase: TESTNET_PASSPHRASE,
            ledgerSequence: 1300,
            ledgerId: "lag-hash",
            closeTime: "1700002000",
          },
          null,
          2,
        )}\n`,
        "utf8",
      );
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(
          c.args(payManifestPath, ["--checkpoint", lagCpPath]),
          cap.io,
          presentDeps(sendSpy),
        ),
      ).toBe(CLI_EXIT_CODES.SUCCESS);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        checkpointWrittenTo?: string;
        diagnostics: { code: string }[];
      };
      expect(out.checkpointWrittenTo).toBeUndefined();
      expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
      await c.expectPreserved();
    }

    // 9. Post-run RPC failure (getHealth fails only after execution).
    {
      const c = await makeCase("post-run-rpc");
      const healthy = {
        status: "healthy" as const,
        latestLedger: 1200,
        oldestLedger: 100,
        ledgerRetentionWindow: 1000,
      };
      let healthCalls = 0;
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.args(payManifestPath), cap.io, {
          env,
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              getHealth: () => {
                healthCalls += 1;
                return healthCalls === 1
                  ? Promise.resolve(healthy)
                  : Promise.reject(new Error("health unavailable"));
              },
              sendSignedTransaction: sendSpy,
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      await c.expectPreserved();
    }

    // 10. Post-run evidence reload failure.
    {
      const c = await makeCase("evidence-reload");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.args(payManifestPath), cap.io, {
          env,
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
          createEvidenceStore: (path, network) => {
            const real = createFilesystemExecutorEvidenceStore({ path, network });
            let loads = 0;
            const failing: ExecutorEvidenceStore = {
              load: () => {
                loads += 1;
                return loads >= 3
                  ? Promise.reject(
                      new ExecutorEvidenceStoreError(
                        "STORE_CORRUPT",
                        "Evidence store is corrupt or mismatched.",
                      ),
                    )
                  : real.load();
              },
              persist: (attempt) => real.persist(attempt),
              withHistory: (fn) => real.withHistory(fn),
            };
            return failing;
          },
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      await c.expectPreserved();
    }

    // 11. Corrupt and locked evidence stores fail at preflight.
    {
      const corrupt = await makeCase("corrupt-store");
      await writeFile(corrupt.evidencePath, "{corrupt", "utf8");
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap1 = captureIo();
      expect(await runCli(corrupt.args(payManifestPath), cap1.io, presentDeps(sendSpy))).toBe(
        CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      );
      expect(sendSpy).not.toHaveBeenCalled();
      await corrupt.expectPreserved();

      const locked = await makeCase("locked-store");
      await writeFile(`${locked.evidencePath}.lock`, "", "utf8");
      const cap2 = captureIo();
      expect(await runCli(locked.args(payManifestPath), cap2.io, presentDeps(sendSpy))).toBe(
        CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      );
      expect(cap2.stdoutLines.join("\n")).toContain("LOCK_CONTENDED");
      await locked.expectPreserved();
      await rm(`${locked.evidencePath}.lock`, { force: true });
    }

    // 12. No --write-checkpoint: discharged payment still writes nothing.
    {
      const c = await makeCase("no-write-path");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(
          [
            "apply",
            payManifestPath,
            "--evidence-store",
            c.evidencePath,
            "--allow-payments",
            "--json",
          ],
          cap.io,
          presentDeps(sendSpy),
        ),
      ).toBe(CLI_EXIT_CODES.SUCCESS);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        checkpointWrittenTo?: string;
        diagnostics: { code: string }[];
      };
      expect(out.checkpointWrittenTo).toBeUndefined();
      expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(false);
      await c.expectPreserved();
    }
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
    const recorded = JSON.parse(await readFile(evidencePath, "utf8")) as { funding: { stage: string }[] };
    expect(recorded.funding[0]?.stage).toBe("intent_recorded");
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

  it("help lists apply as canonical and seed as deprecated; --accept-reset is scoped to apply/seed live recovery", async () => {
    const helpCap = captureIo();
    expect(await runCli(["--help"], helpCap.io)).toBe(CLI_EXIT_CODES.SUCCESS);
    const help = helpCap.stdoutLines.join("\n");
    expect(help).toContain("apply");
    expect(help).toContain("seed");
    expect(help).toContain("Deprecated alias");
    expect(help).toContain("--accept-reset");

    const dir = await makeTempDir();
    const manifestPath = join(dir, "accept-reset.json");
    const cpPath = join(dir, "checkpoint.json");
    const pkA = getTestnetPk("ext-a");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );

    // apply/seed accept the flag only with --checkpoint and never with --dry-run.
    for (const command of ["apply", "seed"] as const) {
      const noCheckpointCap = captureIo();
      expect(
        await runCli([command, manifestPath, "--accept-reset", "--json"], noCheckpointCap.io, {}),
      ).toBe(CLI_EXIT_CODES.USAGE_ERROR);

      const dryRunCap = captureIo();
      expect(
        await runCli(
          [command, manifestPath, "--accept-reset", "--dry-run", "--checkpoint", cpPath, "--json"],
          dryRunCap.io,
          {},
        ),
      ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      const dryRunOut = JSON.parse(dryRunCap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(dryRunOut.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(
        command === "seed",
      );
    }

    // validate / plan / verify reject the flag outright.
    for (const args of [
      ["validate", manifestPath, "--accept-reset", "--json"],
      ["plan", manifestPath, "--checkpoint", cpPath, "--accept-reset", "--json"],
      ["verify", manifestPath, "--checkpoint", cpPath, "--accept-reset", "--json"],
    ]) {
      const cap = captureIo();
      expect(await runCli(args, cap.io, {})).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    }
  });

  it("--accept-reset recovers both blocking reset shapes against live state and promotes only with --write-checkpoint", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "accept-reset-recovery.json");
    const presentPk = getTestnetPk("present-acct");
    const fbPk = getTestnetPk("fb-acct");
    const createdPk = getTestnetPk("created-acct");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
        accounts: [
          { alias: "present-acct", source: "derived", funding: { method: "friendbot" } },
          { alias: "fb-acct", source: "derived", funding: { method: "friendbot" } },
          {
            alias: "created-acct",
            source: "derived",
            funding: { method: "createAccount", from: "present-acct", startingBalance: "20" },
          },
        ],
      }),
    );

    const shapes = [
      {
        label: "suspected",
        command: "apply" as const,
        status: "suspected_reset",
        reasonCode: "SEQUENCE_REGRESSION_FORWARD_TIME",
        baseline: {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 999999,
          ledgerId: "old-hash",
          closeTime: "1699000000",
        },
      },
      {
        label: "conflicting",
        command: "seed" as const,
        status: "conflicting_history_detected",
        reasonCode: "LEDGER_HASH_DIVERGENCE",
        baseline: {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 1200,
          ledgerId: "different-hash-1200",
          closeTime: "1700001000",
        },
      },
    ];

    for (const shape of shapes) {
      const shapeDir = join(dir, shape.label);
      await mkdir(shapeDir, { recursive: true });
      const baselinePath = join(shapeDir, "checkpoint.json");
      const baselineText = `${JSON.stringify(shape.baseline, null, 2)}\n`;
      await writeFile(baselinePath, baselineText, "utf8");
      const baselineHash = await checkpointSha256(baselinePath);

      const makeHarness = () => {
        const state = { fbFunded: false, created: false };
        const fundSpy = vi.fn((accountId: string) => {
          state.fbFunded = true;
          return Promise.resolve({
            status: "funded",
            network: "testnet",
            accountId,
            endpointUrl: "https://friendbot.stellar.org/",
            attempts: 1,
            transactionHash: "a".repeat(64),
            accountVerifiedOnLedger: false,
          } as FriendbotFundingResult);
        });
        const sendSpy = vi.fn(() => {
          state.created = true;
          return Promise.reject(new Error("transport after send"));
        });
        const rpc = () =>
          createFakeRpc({
            getAccountEntry: (id) =>
              Promise.resolve(
                id === presentPk ||
                  (id === fbPk && state.fbFunded) ||
                  (id === createdPk && state.created)
                  ? accountEntry(id)
                  : null,
              ),
            sendSignedTransaction: sendSpy,
          });
        return { state, fundSpy, sendSpy, rpc };
      };

      // Without the flag: safe abort before Friendbot/submit, bytes unchanged.
      const abortHarness = makeHarness();
      const abortCap = captureIo();
      expect(
        await runCli(
          [
            "apply",
            manifestPath,
            "--checkpoint",
            baselinePath,
            "--evidence-store",
            join(shapeDir, "evidence-abort.json"),
            "--json",
          ],
          abortCap.io,
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: abortHarness.rpc,
            createFriendbotClient: () => ({ fundAccount: abortHarness.fundSpy }),
          },
        ),
      ).toBe(CLI_EXIT_CODES.RESET_DETECTED);
      expect(abortHarness.fundSpy).not.toHaveBeenCalled();
      expect(abortHarness.sendSpy).not.toHaveBeenCalled();
      const abortOut = JSON.parse(abortCap.stdoutLines.join("\n")) as {
        resetAccepted: boolean;
        resetDetection: { status: string; reasonCode: string };
        diagnostics: { code: string }[];
      };
      expect(abortOut.resetAccepted).toBe(false);
      expect(abortOut.resetDetection.status).toBe(shape.status);
      expect(abortOut.resetDetection.reasonCode).toBe(shape.reasonCode);
      expect(abortOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(false);
      expect(await checkpointSha256(baselinePath)).toBe(baselineHash);

      // With the flag: live reconciliation funds/creates only what is missing.
      const harness = makeHarness();
      const cap = captureIo();
      expect(
        await runCli(
          [
            shape.command,
            manifestPath,
            "--accept-reset",
            "--checkpoint",
            baselinePath,
            "--write-checkpoint",
            baselinePath,
            "--evidence-store",
            join(shapeDir, "evidence.json"),
            "--json",
          ],
          cap.io,
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: harness.rpc,
            createFriendbotClient: () => ({ fundAccount: harness.fundSpy }),
          },
        ),
      ).toBe(CLI_EXIT_CODES.SUCCESS);
      expect(harness.fundSpy.mock.calls).toEqual([[fbPk]]);
      expect(harness.sendSpy).toHaveBeenCalledTimes(1);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        resetAccepted: boolean;
        checkpointWrittenTo?: string;
        resetDetection: {
          status: string;
          reasonCode: string;
          evidence: { previousCheckpoint?: { ledgerSequence: number; ledgerId: string } };
        };
        friendbotExecutions: { alias: string; status: string }[];
        steps: { id: string; status: string }[];
        diagnostics: { code: string; message: string; severity: string }[];
      };
      expect(out.resetAccepted).toBe(true);
      const acceptedDiag = out.diagnostics.find((d) => d.code === "RESET_ACCEPTED");
      expect(acceptedDiag?.severity).toBe("warning");
      expect(acceptedDiag?.message).toContain(shape.status);
      expect(acceptedDiag?.message).toContain(shape.reasonCode);
      expect(cap.stdoutLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
      expect(out.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(
        shape.command === "seed",
      );
      expect(out.resetDetection.status).toBe(shape.status);
      expect(out.resetDetection.evidence.previousCheckpoint?.ledgerSequence).toBe(
        shape.baseline.ledgerSequence,
      );
      expect(out.resetDetection.evidence.previousCheckpoint?.ledgerId).toBe(
        shape.baseline.ledgerId,
      );
      expect(out.friendbotExecutions).toEqual([
        expect.objectContaining({ alias: "fb-acct", status: "funded_and_verified" }),
      ]);
      expect(out.steps.every((s) => s.status === "present")).toBe(true);
      expect(out.checkpointWrittenTo).toBe(baselinePath);
      const promoted = JSON.parse(await readFile(baselinePath, "utf8")) as {
        ledgerSequence: number;
        ledgerId: string;
      };
      expect(promoted.ledgerSequence).toBe(1200);
      expect(promoted.ledgerId).toBe("ledger-1200");
      await expectNoCheckpointTmpFiles(shapeDir);

      // Follow-up against the promoted checkpoint: no reset detected.
      const followCap = captureIo();
      expect(
        await runCli(
          ["verify", manifestPath, "--checkpoint", baselinePath, "--json"],
          followCap.io,
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: harness.rpc,
          },
        ),
      ).toBe(CLI_EXIT_CODES.SUCCESS);
      const followOut = JSON.parse(followCap.stdoutLines.join("\n")) as {
        resetDetection: { status: string };
        diagnostics: { code: string }[];
      };
      expect(followOut.resetDetection.status).toBe("not_detected");
      expect(followOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(false);
    }

    // The flag alone never writes: without --write-checkpoint the baseline stays put.
    const noWriteDir = join(dir, "no-write");
    await mkdir(noWriteDir, { recursive: true });
    const noWriteCpPath = join(noWriteDir, "checkpoint.json");
    const noWriteBaselineText = `${JSON.stringify(shapes[0]?.baseline, null, 2)}\n`;
    await writeFile(noWriteCpPath, noWriteBaselineText, "utf8");
    const noWriteHash = await checkpointSha256(noWriteCpPath);
    const noWriteState = { fbFunded: false, created: false };
    const noWriteCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          noWriteCpPath,
          "--evidence-store",
          join(noWriteDir, "evidence.json"),
          "--json",
        ],
        noWriteCap.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) =>
                Promise.resolve(
                  id === presentPk ||
                    (id === fbPk && noWriteState.fbFunded) ||
                    (id === createdPk && noWriteState.created)
                    ? accountEntry(id)
                    : null,
                ),
              sendSignedTransaction: () => {
                noWriteState.created = true;
                return Promise.reject(new Error("transport after send"));
              },
            }),
          createFriendbotClient: () => ({
            fundAccount: (accountId: string) => {
              noWriteState.fbFunded = true;
              return Promise.resolve({
                status: "funded",
                network: "testnet",
                accountId,
                endpointUrl: "https://friendbot.stellar.org/",
                attempts: 1,
                accountVerifiedOnLedger: false,
              } as FriendbotFundingResult);
            },
          }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    const noWriteOut = JSON.parse(noWriteCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      checkpointWrittenTo?: string;
    };
    expect(noWriteOut.resetAccepted).toBe(true);
    expect(noWriteOut.checkpointWrittenTo).toBeUndefined();
    expect(await checkpointSha256(noWriteCpPath)).toBe(noWriteHash);
  });

  it("--accept-reset does not convert not_detected or inconclusive, and RPC failures still abort first", async () => {
    const dir = await makeTempDir();
    const pkA = getTestnetPk("ext-a");
    const manifestPath = join(dir, "present-only.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    const presentRpc = () =>
      createFakeRpc({ getAccountEntry: (id) => Promise.resolve(accountEntry(id)) });
    const writeBaseline = async (name: string, ledgerId: string, ledgerSequence: number, closeTime: string) => {
      const path = join(dir, name);
      const text = `${JSON.stringify(
        {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence,
          ledgerId,
          closeTime,
        },
        null,
        2,
      )}\n`;
      await writeFile(path, text, "utf8");
      return { path, hash: await checkpointSha256(path) };
    };

    // not_detected + flag: normal execution, checkpoint writable, no RESET_ACCEPTED.
    const okBaseline = await writeBaseline("ok-cp.json", "hash-1000", 1000, "1700000000");
    const okOutPath = join(dir, "ok-out-cp.json");
    const okCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          okBaseline.path,
          "--write-checkpoint",
          okOutPath,
          "--evidence-store",
          join(dir, "evidence-ok.json"),
          "--json",
        ],
        okCap.io,
        { createRpcClient: presentRpc },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    const okOut = JSON.parse(okCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      checkpointWrittenTo?: string;
      diagnostics: { code: string }[];
    };
    expect(okOut.resetAccepted).toBe(false);
    expect(okOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(false);
    expect(okOut.checkpointWrittenTo).toBe(okOutPath);

    // inconclusive (lag regression) + flag: current behavior preserved —
    // execution proceeds, promotion stays blocked, sentinel bytes unchanged.
    const lagBaseline = await writeBaseline("lag-cp.json", "lag-hash", 1300, "1700002000");
    const lagCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          lagBaseline.path,
          "--write-checkpoint",
          lagBaseline.path,
          "--evidence-store",
          join(dir, "evidence-lag.json"),
          "--json",
        ],
        lagCap.io,
        { createRpcClient: presentRpc },
      ),
    ).toBe(CLI_EXIT_CODES.SUCCESS);
    const lagOut = JSON.parse(lagCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      checkpointWrittenTo?: string;
      resetDetection?: { status: string };
      diagnostics: { code: string }[];
    };
    expect(lagOut.resetAccepted).toBe(false);
    expect(lagOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(false);
    expect(lagOut.resetDetection?.status).toBe("inconclusive");
    expect(lagOut.checkpointWrittenTo).toBeUndefined();
    expect(lagOut.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
    expect(await checkpointSha256(lagBaseline.path)).toBe(lagBaseline.hash);

    // RPC observation failure + flag: existing RPC-error gate aborts (exit 4)
    // before any funding/submission; the flag converts nothing.
    const rpcBaseline = await writeBaseline("rpc-cp.json", "old-hash", 999999, "1699000000");
    const fundSpy = vi.fn();
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const rpcCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          rpcBaseline.path,
          "--write-checkpoint",
          rpcBaseline.path,
          "--evidence-store",
          join(dir, "evidence-rpc.json"),
          "--json",
        ],
        rpcCap.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getNetwork: () =>
                Promise.reject(new Error("rpc down " + TEST_ONLY_FAKE_SECRET)),
              sendSignedTransaction: sendSpy,
            }),
          createFriendbotClient: () => ({ fundAccount: fundSpy }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(fundSpy).not.toHaveBeenCalled();
    expect(sendSpy).not.toHaveBeenCalled();
    const rpcOut = JSON.parse(rpcCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      diagnostics: { code: string }[];
    };
    expect(rpcOut.resetAccepted).toBe(false);
    expect(rpcOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(false);
    expect(rpcCap.stdoutLines.join("\n")).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(await checkpointSha256(rpcBaseline.path)).toBe(rpcBaseline.hash);
  });

  it("--accept-reset failure injection preserves the checkpoint byte-for-byte with no temp leftovers", async () => {
    const root = await makeTempDir();
    const presentPk = getTestnetPk("present-acct");
    const extPk = getTestnetPk("ext-a");

    const writeManifest = async (name: string, value: unknown) => {
      const path = join(root, name);
      await writeFile(path, JSON.stringify(value));
      return path;
    };
    const sacManifestPath = await writeManifest("sac.json", {
      version: 1,
      network: "testnet",
      accounts: [{ alias: "ext-a", source: "external", publicKey: extPk }],
      sacs: [{ asset: "native", source: "ext-a" }],
    });
    const presentManifestPath = await writeManifest("present.json", {
      version: 1,
      network: "testnet",
      accounts: [{ alias: "ext-a", source: "external", publicKey: extPk }],
    });
    const createManifestPath = await writeManifest("create.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "present-acct", source: "derived", funding: { method: "friendbot" } },
        {
          alias: "created-acct",
          source: "derived",
          funding: { method: "createAccount", from: "present-acct", startingBalance: "20" },
        },
      ],
    });
    const twoCreateManifestPath = await writeManifest("create-two.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [
        { alias: "present-acct", source: "derived", funding: { method: "friendbot" } },
        {
          alias: "created-a",
          source: "derived",
          funding: { method: "createAccount", from: "present-acct", startingBalance: "20" },
        },
        {
          alias: "created-b",
          source: "derived",
          funding: { method: "createAccount", from: "present-acct", startingBalance: "20" },
        },
      ],
    });
    const fbManifestPath = await writeManifest("fb.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "fb-acct", source: "derived", funding: { method: "friendbot" } }],
    });
    const fbPk = getTestnetPk("fb-acct");
    const createdAPk = getTestnetPk("created-a");

    const successObs = (txHash: string): TransactionObservationResult => ({
      outcome: "success",
      ambiguous: false,
      network: "testnet",
      txHash,
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 1200,
      diagnostic: "",
    });
    const failedObs = (txHash: string): TransactionObservationResult => ({
      outcome: "failed",
      ambiguous: false,
      network: "testnet",
      txHash,
      getStatus: "FAILED",
      resultCode: "txFailed",
      ledger: 1200,
      diagnostic: "terminal failure",
    });
    const pendingObs = (txHash: string): TransactionObservationResult => ({
      outcome: "unknown",
      ambiguous: true,
      network: "testnet",
      txHash,
      getStatus: "NOT_FOUND",
      diagnostic: "not found yet",
    });

    const makeCase = async (name: string) => {
      const caseDir = join(root, name);
      await mkdir(caseDir, { recursive: true });
      const cpPath = join(caseDir, "checkpoint.json");
      const baselineText = `${JSON.stringify(
        {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 999999,
          ledgerId: "old-hash",
          closeTime: "1699000000",
        },
        null,
        2,
      )}\n`;
      await writeFile(cpPath, baselineText, "utf8");
      const baselineHash = await checkpointSha256(cpPath);
      const evidencePath = join(caseDir, "evidence.json");
      const expectPreserved = async () => {
        expect(await checkpointSha256(cpPath)).toBe(baselineHash);
        await expectNoCheckpointTmpFiles(caseDir);
      };
      const acceptArgs = (manifest: string, writePath: string = cpPath) => [
        "apply",
        manifest,
        "--accept-reset",
        "--checkpoint",
        cpPath,
        "--write-checkpoint",
        writePath,
        "--evidence-store",
        evidencePath,
        "--json",
      ];
      return { caseDir, cpPath, evidencePath, expectPreserved, acceptArgs };
    };

    const makeCreateRpc = (
      sendSpy: CliRpcClient["sendSignedTransaction"],
      observe: (txHash: string) => TransactionObservationResult,
      extraPresent: ReadonlySet<string> = new Set(),
    ) =>
      createFakeRpc({
        getAccountEntry: (id) =>
          Promise.resolve(
            id === presentPk || extraPresent.has(id) ? accountEntry(id) : null,
          ),
        sendSignedTransaction: sendSpy,
        getTransactionStatus: (txHash) => Promise.resolve(observe(txHash)),
      });

    // 1. Unsupported SAC operation halts before any submission.
    {
      const c = await makeCase("sac");
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(sacManifestPath), cap.io, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        }),
      ).toBe(CLI_EXIT_CODES.UNSUPPORTED_EXECUTION);
      expect(cap.stdoutLines.join("\n")).toContain("UNSUPPORTED_OPERATION");
      expect(sendSpy).not.toHaveBeenCalled();
      await c.expectPreserved();
    }

    // 2. Terminal transaction failure.
    {
      const c = await makeCase("terminal-failure");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(createManifestPath), cap.io, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => makeCreateRpc(sendSpy, failedObs),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      await c.expectPreserved();
    }

    // 3. Pending/ambiguous observation never counts as success.
    {
      const c = await makeCase("pending");
      const sendSpy = vi.fn(() => Promise.reject(new Error("transport after send")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(createManifestPath), cap.io, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => makeCreateRpc(sendSpy, pendingObs),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sendSpy).toHaveBeenCalledTimes(1);
      await c.expectPreserved();
    }

    // 4. Later-step failure after an earlier successful step.
    {
      const c = await makeCase("later-step");
      let sends = 0;
      const sendSpy = vi.fn(() => {
        sends += 1;
        return Promise.reject(new Error("transport after send"));
      });
      let observations = 0;
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(twoCreateManifestPath), cap.io, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () =>
            makeCreateRpc(sendSpy, (txHash) => {
              observations += 1;
              return observations === 1 ? successObs(txHash) : failedObs(txHash);
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sends).toBe(2);
      const evidence = JSON.parse(await readFile(c.evidencePath, "utf8")) as {
        attempts: { stage: string; stepId: string }[];
      };
      expect(
        evidence.attempts.some((a) => a.stepId === "account:created-a" && a.stage === "success"),
      ).toBe(true);
      expect(createdAPk).not.toBe(fbPk);
      await c.expectPreserved();
    }

    // 5. Post-run RPC observation failure (getHealth fails only after execution).
    {
      const c = await makeCase("post-run-rpc");
      const healthy = {
        status: "healthy" as const,
        latestLedger: 1200,
        oldestLedger: 100,
        ledgerRetentionWindow: 1000,
      };
      let healthCalls = 0;
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              getHealth: () => {
                healthCalls += 1;
                return healthCalls === 1
                  ? Promise.resolve(healthy)
                  : Promise.reject(new Error("health unavailable"));
              },
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(out.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED")).toBe(true);
      expect(out.diagnostics.some((d) => d.code === "CHECKPOINT_WRITE_SKIPPED")).toBe(true);
      await c.expectPreserved();
    }

    // 6. Post-run evidence reload failure.
    {
      const c = await makeCase("evidence-reload");
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            }),
          createEvidenceStore: (path, network) => {
            const real = createFilesystemExecutorEvidenceStore({ path, network });
            let loads = 0;
            const failing: ExecutorEvidenceStore = {
              load: () => {
                loads += 1;
                return loads >= 3
                  ? Promise.reject(
                      new ExecutorEvidenceStoreError(
                        "STORE_CORRUPT",
                        "Evidence store is corrupt or mismatched.",
                      ),
                    )
                  : real.load();
              },
              persist: (attempt) => real.persist(attempt),
              withHistory: (fn) => real.withHistory(fn),
            };
            return failing;
          },
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      const out = JSON.parse(cap.stdoutLines.join("\n")) as {
        diagnostics: { code: string }[];
      };
      expect(out.diagnostics.some((d) => d.code === "EVIDENCE_RELOAD_FAILED")).toBe(true);
      await c.expectPreserved();
    }

    // 7. Corrupt evidence store fails closed at preflight.
    {
      const c = await makeCase("corrupt-store");
      await writeFile(c.evidencePath, "{corrupt", "utf8");
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(cap.stdoutLines.join("\n")).toContain("STORE_CORRUPT");
      expect(sendSpy).not.toHaveBeenCalled();
      await c.expectPreserved();
    }

    // 8. Locked evidence store fails closed at preflight.
    {
      const c = await makeCase("locked-store");
      await writeFile(`${c.evidencePath}.lock`, "", "utf8");
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              sendSignedTransaction: sendSpy,
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(cap.stdoutLines.join("\n")).toContain("LOCK_CONTENDED");
      expect(sendSpy).not.toHaveBeenCalled();
      await c.expectPreserved();
      await rm(`${c.evidencePath}.lock`, { force: true });
    }

    // 9. Friendbot funded-but-unverified halts before composition.
    {
      const c = await makeCase("friendbot-unverified");
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(fbManifestPath), cap.io, {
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
                accountId: fbPk,
                endpointUrl: "https://friendbot.stellar.org/",
                attempts: 1,
                accountVerifiedOnLedger: false,
              } as FriendbotFundingResult),
          }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(cap.stdoutLines.join("\n")).toContain("FRIENDBOT_NOT_VERIFIED");
      expect(sendSpy).not.toHaveBeenCalled();
      await c.expectPreserved();
    }

    // 10. Checkpoint destination is a directory: write fails, baseline intact.
    {
      const c = await makeCase("dest-directory");
      const destDir = join(c.caseDir, "dest-as-dir");
      await mkdir(destDir, { recursive: true });
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath, destDir), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(await readdir(destDir)).toEqual([]);
      await c.expectPreserved();
    }

    // 11. Checkpoint destination is a symlink: refused, target intact.
    {
      const c = await makeCase("dest-symlink");
      const targetPath = join(c.caseDir, "symlink-target.json");
      const targetText = '{"sentinel":"symlink-target"}\n';
      await writeFile(targetPath, targetText, "utf8");
      const linkPath = join(c.caseDir, "checkpoint-link.json");
      await symlink(targetPath, linkPath);
      const cap = captureIo();
      expect(
        await runCli(c.acceptArgs(presentManifestPath, linkPath), cap.io, {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
            }),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(await readFile(targetPath, "utf8")).toBe(targetText);
      await c.expectPreserved();
    }

    // 12. Unresolved prior attempt blocks accepted-reset recovery (no resubmission).
    {
      const c = await makeCase("unresolved-prior");
      const sendSpy1 = vi.fn(() => Promise.reject(new Error("transport after send")));
      const phase1Cap = captureIo();
      expect(
        await runCli(
          [
            "apply",
            createManifestPath,
            "--evidence-store",
            c.evidencePath,
            "--json",
          ],
          phase1Cap.io,
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: () => makeCreateRpc(sendSpy1, pendingObs),
          },
        ),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sendSpy1).toHaveBeenCalledTimes(1);
      const history = JSON.parse(await readFile(c.evidencePath, "utf8")) as {
        attempts: { stage: string }[];
      };
      expect(history.attempts).toHaveLength(1);
      expect(["intent_recorded", "pending", "ambiguous"]).toContain(history.attempts[0]?.stage);

      const sendSpy2 = vi.fn(() => Promise.reject(new Error("must not resubmit")));
      const phase2Cap = captureIo();
      expect(
        await runCli(c.acceptArgs(createManifestPath), phase2Cap.io, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => makeCreateRpc(sendSpy2, pendingObs),
        }),
      ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(sendSpy2).not.toHaveBeenCalled();
      await c.expectPreserved();
    }
  });

  it("--accept-reset preserves the full initial reset evidence on preflight and post-run failure paths", async () => {
    const dir = await makeTempDir();
    const pkA = getTestnetPk("ext-a");
    const manifestPath = join(dir, "present-evidence.json");
    await writeFile(
      manifestPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        accounts: [{ alias: "ext-a", source: "external", publicKey: pkA }],
      }),
    );
    const baselinePath = join(dir, "checkpoint.json");
    await writeFile(
      baselinePath,
      `${JSON.stringify(
        {
          network: "testnet",
          networkPassphrase: TESTNET_PASSPHRASE,
          ledgerSequence: 999999,
          ledgerId: "old-hash",
          closeTime: "1699000000",
        },
        null,
        2,
      )}\n`,
      "utf8",
    );
    const presentRpc = () =>
      createFakeRpc({ getAccountEntry: (id) => Promise.resolve(accountEntry(id)) });

    // Probe: the complete initial reset evidence object, captured via the
    // read-only verify path against the same baseline and fake RPC.
    const probeCap = captureIo();
    expect(
      await runCli(
        ["verify", manifestPath, "--checkpoint", baselinePath, "--json"],
        probeCap.io,
        { createRpcClient: presentRpc },
      ),
    ).toBe(CLI_EXIT_CODES.RESET_DETECTED);
    const probeOut = JSON.parse(probeCap.stdoutLines.join("\n")) as {
      resetDetection: {
        status: string;
        reasonCode: string;
        evidence: { currentCheckpoint?: { oldestLedger?: number } };
      };
    };
    expect(probeOut.resetDetection.status).toBe("suspected_reset");
    expect(probeOut.resetDetection.evidence.currentCheckpoint?.oldestLedger).toBe(100);
    const expectedReset = probeOut.resetDetection;

    // 1. Accepted reset followed by corrupt evidence-store preflight failure:
    // the full initial evidence survives verbatim (not just status/reason).
    const corruptPath = join(dir, "corrupt-evidence.json");
    await writeFile(corruptPath, "{corrupt", "utf8");
    const corruptCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          baselinePath,
          "--evidence-store",
          corruptPath,
          "--json",
        ],
        corruptCap.io,
        { createRpcClient: presentRpc },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    const corruptOut = JSON.parse(corruptCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      resetDetection?: unknown;
      postExecutionResetDetection?: unknown;
      diagnostics: { code: string }[];
    };
    expect(corruptOut.resetAccepted).toBe(true);
    expect(corruptOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(true);
    expect(corruptOut.diagnostics.some((d) => d.code === "STORE_CORRUPT")).toBe(true);
    expect(corruptOut.resetDetection).toEqual(expectedReset);
    expect(corruptOut.postExecutionResetDetection).toBeUndefined();

    // 1b. Same preservation when the evidence-store path is missing entirely.
    const missingCap = captureIo();
    expect(
      await runCli(
        ["apply", manifestPath, "--accept-reset", "--checkpoint", baselinePath, "--json"],
        missingCap.io,
        { createRpcClient: presentRpc },
      ),
    ).toBe(CLI_EXIT_CODES.USAGE_ERROR);
    const missingOut = JSON.parse(missingCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      resetDetection?: unknown;
      diagnostics: { code: string }[];
    };
    expect(missingOut.resetAccepted).toBe(true);
    expect(missingOut.diagnostics.some((d) => d.code === "EVIDENCE_STORE_PATH_REQUIRED")).toBe(
      true,
    );
    expect(missingOut.resetDetection).toEqual(expectedReset);

    // 2. Accepted reset followed by post-run RPC failure (getHealth fails only
    // on the post-execution reconciliation): exit 4, initial evidence kept
    // under `resetDetection`, later observation additive-only and distinct.
    const healthy = {
      status: "healthy" as const,
      latestLedger: 1200,
      oldestLedger: 100,
      ledgerRetentionWindow: 1000,
    };
    let healthCalls = 0;
    const postCap = captureIo();
    expect(
      await runCli(
        [
          "apply",
          manifestPath,
          "--accept-reset",
          "--checkpoint",
          baselinePath,
          "--write-checkpoint",
          baselinePath,
          "--evidence-store",
          join(dir, "evidence-post.json"),
          "--json",
        ],
        postCap.io,
        {
          createRpcClient: () =>
            createFakeRpc({
              getAccountEntry: (id) => Promise.resolve(accountEntry(id)),
              getHealth: () => {
                healthCalls += 1;
                return healthCalls === 1
                  ? Promise.resolve(healthy)
                  : Promise.reject(new Error("health unavailable"));
              },
            }),
        },
      ),
    ).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    const postOut = JSON.parse(postCap.stdoutLines.join("\n")) as {
      resetAccepted: boolean;
      resetDetection?: {
        status: string;
        evidence: { currentCheckpoint?: { oldestLedger?: number } };
      };
      postExecutionResetDetection?: {
        status: string;
        evidence: { currentCheckpoint?: { oldestLedger?: number } };
      };
      diagnostics: { code: string }[];
    };
    expect(postOut.resetAccepted).toBe(true);
    expect(postOut.diagnostics.some((d) => d.code === "RESET_ACCEPTED")).toBe(true);
    expect(postOut.diagnostics.some((d) => d.code === "RPC_OBSERVATION_FAILED")).toBe(true);
    expect(postOut.resetDetection).toEqual(expectedReset);
    // The later observation differs (no health data) and must not replace the
    // initial evidence: initial keeps oldestLedger from the first reconcile.
    expect(postOut.resetDetection?.evidence.currentCheckpoint?.oldestLedger).toBe(100);
    expect(postOut.postExecutionResetDetection?.status).toBe("suspected_reset");
    expect(postOut.postExecutionResetDetection?.evidence.currentCheckpoint?.oldestLedger).toBe(
      undefined,
    );
    expect(postOut.postExecutionResetDetection).not.toEqual(postOut.resetDetection);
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
