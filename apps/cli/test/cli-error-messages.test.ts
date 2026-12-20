import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  deriveAccountPublicKey,
  getExpectedPassphrase,
  type DecodedAccountEntry,
} from "@reseed-labs/stellar";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLI_EXIT_CODES,
  runCli,
  type CliRpcClient,
  type CliRuntimeDeps,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-error-message-test-seed-do-not-use";
const TEST_ONLY_FAKE_SECRET = `S${"D".repeat(55)}`;
const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-cli-error-messages-"));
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

async function writeJson(dir: string, name: string, value: unknown): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return path;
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

function createFakeRpc(overrides: Partial<CliRpcClient> = {}): CliRpcClient {
  return {
    config: {
      name: "testnet",
      rpcUrl: "https://soroban-testnet.stellar.org",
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
    getAccountEntry: (accountId) => Promise.resolve(accountEntry(accountId)),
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

function payloadCodes(payload: Record<string, unknown>): string[] {
  const codes: string[] = [];
  const diagnostics = payload["diagnostics"];
  if (Array.isArray(diagnostics)) {
    for (const diagnostic of diagnostics) {
      if (
        typeof diagnostic === "object" &&
        diagnostic !== null &&
        typeof (diagnostic as { code?: unknown }).code === "string"
      ) {
        codes.push((diagnostic as { code: string }).code);
      }
    }
  }
  const error = payload["error"];
  if (
    typeof error === "object" &&
    error !== null &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    codes.push((error as { code: string }).code);
  }
  return codes;
}

interface PairedRun {
  readonly jsonExit: number;
  readonly jsonRaw: string;
  readonly payload: Record<string, unknown>;
  readonly humanExit: number;
  readonly humanStdout: string;
  readonly humanStderr: string;
}

/** Runs the same argv in --json mode and human mode with fresh captures. */
async function runPair(
  argv: readonly string[],
  deps?: CliRuntimeDeps,
): Promise<PairedRun> {
  const jsonCapture = captureIo();
  const jsonExit = await runCli([...argv, "--json"], jsonCapture.io, deps);
  const jsonRaw = jsonCapture.stdoutLines.join("\n");
  const payload = JSON.parse(jsonRaw) as Record<string, unknown>;

  const humanCapture = captureIo();
  const humanExit = await runCli(argv, humanCapture.io, deps);

  return {
    jsonExit,
    jsonRaw,
    payload,
    humanExit,
    humanStdout: humanCapture.stdoutLines.join("\n"),
    humanStderr: humanCapture.stderrLines.join("\n"),
  };
}

const SUCCESS_PHRASES = ["Manifest valid", "Execution succeeded", "Plan built for network"];

/**
 * Shared failure contract: exit parity across modes, JSON `ok: false` with the
 * stable code(s), the same code(s) plus actionable substrings on human stderr,
 * empty human stdout, and no success phrasing anywhere.
 */
function expectFailureContract(
  pair: PairedRun,
  expected: {
    readonly exit: number;
    readonly codes: readonly string[];
    readonly substrings: readonly string[];
  },
): void {
  expect(pair.jsonExit).toBe(expected.exit);
  expect(pair.humanExit).toBe(expected.exit);
  expect(pair.payload["ok"]).toBe(false);
  expect(pair.payload["exitCode"]).toBe(expected.exit);

  const codes = payloadCodes(pair.payload);
  for (const code of expected.codes) {
    expect(codes, `JSON payload must carry code ${code}`).toContain(code);
    expect(pair.humanStderr, `human stderr must carry code ${code}`).toContain(code);
  }
  for (const substring of expected.substrings) {
    expect(pair.humanStderr, `human stderr must contain: ${substring}`).toContain(substring);
  }

  expect(pair.humanStdout).toBe("");
  for (const phrase of SUCCESS_PHRASES) {
    expect(pair.humanStderr).not.toContain(phrase);
    expect(pair.jsonRaw).not.toContain(phrase);
  }
}

function paymentManifest(dir: string, name: string): Promise<string> {
  return writeJson(dir, name, {
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "ext-a", source: "external", publicKey: getTestnetPk("ext-a") },
      { alias: "ext-b", source: "external", publicKey: getTestnetPk("ext-b") },
    ],
    payments: [{ from: "ext-a", to: "ext-b", asset: "native", amount: "5" }],
  });
}

describe("public CLI error message contracts", () => {
  it("pins parser usage errors in JSON and human modes, including the seed warning", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "missing-anyway.json");

    const unknownCommand = await runPair(["frobnicate", manifestPath]);
    expectFailureContract(unknownCommand, {
      exit: CLI_EXIT_CODES.USAGE_ERROR,
      codes: ["UNKNOWN_COMMAND"],
      substrings: [
        'Error [UNKNOWN_COMMAND]: Unknown command "frobnicate". Expected one of: init, validate, resolve, plan, apply, seed, verify, inspect, recover, diff, status, export, doctor.',
      ],
    });

    const seedMissingManifest = await runPair(["seed"]);
    expectFailureContract(seedMissingManifest, {
      exit: CLI_EXIT_CODES.USAGE_ERROR,
      codes: ["MISSING_MANIFEST_PATH", "SEED_DEPRECATED"],
      substrings: [
        'Error [MISSING_MANIFEST_PATH]: Command "seed" requires a manifest JSON file path.',
        "  [warning:SEED_DEPRECATED] 'reseed seed' is deprecated; use 'reseed apply' instead.",
      ],
    });
  });

  it("pins validate error rendering for schema, mainnet, and file failures", async () => {
    const dir = await makeTempDir();

    const devnetPath = await writeJson(dir, "devnet.json", {
      version: 1,
      network: "devnet",
      accounts: [{ alias: "admin", source: "external", publicKey: getTestnetPk("admin") }],
    });
    expectFailureContract(await runPair(["validate", devnetPath]), {
      exit: CLI_EXIT_CODES.VALIDATION_ERROR,
      codes: ["UNSUPPORTED_NETWORK"],
      substrings: [
        "Validation failed (1 error(s)):",
        '- [schema:UNSUPPORTED_NETWORK] network: Unsupported network. Only "quickstart", "testnet", and "futurenet" are allowed.',
      ],
    });

    const mainnetPath = await writeJson(dir, "mainnet.json", {
      version: 1,
      network: "mainnet",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_FAKE_SECRET, testOnly: true },
      accounts: [{ alias: "deployer", source: "derived" }],
    });
    const mainnetRun = await runPair(["validate", mainnetPath]);
    expectFailureContract(mainnetRun, {
      exit: CLI_EXIT_CODES.VALIDATION_ERROR,
      codes: ["MAINNET_REFUSED", "SECRET_NOT_ALLOWED"],
      substrings: [
        "Validation failed (2 error(s)):",
        "- [schema:MAINNET_REFUSED] network: Mainnet is explicitly refused by Reseed governance (AGENTS.md).",
      ],
    });
    expect(mainnetRun.jsonRaw).not.toContain(TEST_ONLY_FAKE_SECRET);
    expect(mainnetRun.humanStderr).not.toContain(TEST_ONLY_FAKE_SECRET);

    expectFailureContract(await runPair(["validate", join(dir, "nope.json")]), {
      exit: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      codes: ["MANIFEST_READ_FAILED"],
      substrings: ["Error [MANIFEST_READ_FAILED]: Failed to read manifest file"],
    });
  });

  it("pins the plan dependency-cycle error rendering", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeJson(dir, "cycle.json", {
      version: 1,
      network: "testnet",
      seed: { mode: "inlineTestSeed", value: TEST_ONLY_ROOT_SEED, testOnly: true },
      accounts: [
        {
          alias: "a",
          source: "derived",
          funding: { method: "createAccount", from: "b", startingBalance: "5" },
        },
        {
          alias: "b",
          source: "derived",
          funding: { method: "createAccount", from: "a", startingBalance: "5" },
        },
      ],
    });

    expectFailureContract(await runPair(["plan", manifestPath]), {
      exit: CLI_EXIT_CODES.VALIDATION_ERROR,
      codes: ["PLAN_DEPENDENCY_CYCLE"],
      substrings: [
        "Execution plan failed (1 error(s)):",
        "- [planner:PLAN_DEPENDENCY_CYCLE] accounts[0]: Dependency cycle detected in manifest plan: account:a -> account:b -> account:a.",
      ],
    });
  });

  it("never renders an unverifiable payment in verify as success", async () => {
    const dir = await makeTempDir();
    const manifestPath = await paymentManifest(dir, "pay-verify.json");
    const deps: CliRuntimeDeps = {
      env: {},
      createRpcClient: () => createFakeRpc(),
    };

    const pair = await runPair(["verify", manifestPath], deps);
    expectFailureContract(pair, {
      exit: CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
      codes: ["PAYMENT_UNVERIFIABLE"],
      substrings: [
        "Verify summary (testnet): present=2, missing=0, drifted=0, unknown=1 (total 3).",
        "payment:0: unknown",
      ],
    });

    const steps = pair.payload["steps"] as readonly { id: string; status: string }[];
    expect(steps.find((step) => step.id === "payment:0")?.status).toBe("unknown");
  });

  it("renders RPC observation failure in verify as a coded non-success", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeJson(dir, "rpc-fail.json", {
      version: 1,
      network: "testnet",
      accounts: [{ alias: "admin", source: "external", publicKey: getTestnetPk("admin") }],
    });
    const deps: CliRuntimeDeps = {
      env: {},
      createRpcClient: () =>
        createFakeRpc({
          getAccountEntry: () => Promise.reject(new Error("rpc transport down")),
        }),
    };

    const pair = await runPair(["verify", manifestPath], deps);
    expectFailureContract(pair, {
      exit: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      codes: ["RPC_OBSERVATION_FAILED"],
      substrings: ["unknown=1"],
    });
  });

  it("pins apply/seed gate rendering: evidence-store requirement and dry-run unknown payments", async () => {
    const dir = await makeTempDir();
    const presentPath = await writeJson(dir, "present.json", {
      version: 1,
      network: "testnet",
      accounts: [{ alias: "admin", source: "external", publicKey: getTestnetPk("admin") }],
    });
    const deps: CliRuntimeDeps = {
      env: {},
      createRpcClient: () => createFakeRpc(),
    };

    expectFailureContract(await runPair(["apply", presentPath], deps), {
      exit: CLI_EXIT_CODES.USAGE_ERROR,
      codes: ["EVIDENCE_STORE_PATH_REQUIRED"],
      substrings: [
        "aborted: live execution requires --evidence-store <path> (testnet).",
        "[error:EVIDENCE_STORE_PATH_REQUIRED] Live seed execution requires --evidence-store <path>.",
      ],
    });

    const paymentPath = await paymentManifest(dir, "pay-dry.json");
    expectFailureContract(await runPair(["seed", paymentPath, "--dry-run"], deps), {
      exit: CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
      codes: ["BLOCKING_UNRESOLVED_RESOURCES", "SEED_DEPRECATED"],
      substrings: [
        "(dry-run, signed=false, submitted=false, network=testnet)",
        "unknown=1",
        "[error:BLOCKING_UNRESOLVED_RESOURCES]",
      ],
    });
  });
});
