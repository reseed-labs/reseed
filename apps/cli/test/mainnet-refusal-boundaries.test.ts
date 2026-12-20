import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLI_EXIT_CODES,
  runCli,
  type CliFriendbotClient,
  type CliRpcClient,
  type CliRuntimeDeps,
  type ExecutorEvidenceStore,
} from "../src/index.js";

// Test-only values; never funded keys or production secrets.
const TEST_ONLY_ROOT_SEED = "reseed-mainnet-cli-boundary-seed-do-not-use";
const TESTNET_PUBLIC_KEY = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "admin",
}).publicKey;
const CHECKPOINT_PASSPHRASE_CANARY = "test-only-checkpoint-passphrase-canary";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-mainnet-cli-boundary-"));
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

function throwingEnv(): Readonly<Record<string, string | undefined>> {
  return new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`Environment read attempted for "${String(property)}".`);
      },
      has(_target, property) {
        throw new Error(`Environment lookup attempted for "${String(property)}".`);
      },
    },
  );
}

async function writeJson(dir: string, name: string, value: unknown): Promise<string> {
  const path = join(dir, name);
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return path;
}

function mainnetManifest() {
  return {
    version: 1,
    network: "mainnet",
    seed: {
      mode: "inlineTestSeed",
      value: TEST_ONLY_ROOT_SEED,
      testOnly: true,
    },
    accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
  };
}

function testnetManifest() {
  return {
    version: 1,
    network: "testnet",
    accounts: [{ alias: "admin", source: "external", publicKey: TESTNET_PUBLIC_KEY }],
  };
}

function readJsonOutput(capture: ReturnType<typeof captureIo>): Record<string, unknown> {
  return JSON.parse(capture.stdoutLines.join("\n")) as Record<string, unknown>;
}

function outputHasCode(output: Record<string, unknown>, code: string): boolean {
  const diagnostics = output["diagnostics"];
  if (
    Array.isArray(diagnostics) &&
    diagnostics.some(
      (diagnostic) =>
        typeof diagnostic === "object" &&
        diagnostic !== null &&
        (diagnostic as { code?: unknown }).code === code,
    )
  ) {
    return true;
  }
  const error = output["error"];
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}

describe("mainnet refusal boundaries in @reseed-labs/cli", () => {
  it("refuses mainnet manifests at every command before env, RPC, Friendbot, or evidence-store access", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeJson(dir, "mainnet.json", mainnetManifest());
    const evidenceStorePath = join(dir, "evidence.json");

    let rpcCalls = 0;
    let friendbotCalls = 0;
    let evidenceStoreCalls = 0;
    const deps: CliRuntimeDeps = {
      env: throwingEnv(),
      createRpcClient: (): CliRpcClient => {
        rpcCalls += 1;
        throw new Error("createRpcClient must not be called for mainnet input.");
      },
      createFriendbotClient: (): CliFriendbotClient => {
        friendbotCalls += 1;
        throw new Error("createFriendbotClient must not be called for mainnet input.");
      },
      createEvidenceStore: (): ExecutorEvidenceStore => {
        evidenceStoreCalls += 1;
        throw new Error("createEvidenceStore must not be called for mainnet input.");
      },
    };

    const invocations: readonly string[][] = [
      ["validate", manifestPath, "--json"],
      ["plan", manifestPath, "--json"],
      ["verify", manifestPath, "--json"],
      ["apply", manifestPath, "--evidence-store", evidenceStorePath, "--json"],
      ["seed", manifestPath, "--evidence-store", evidenceStorePath, "--json"],
    ];

    for (const argv of invocations) {
      const capture = captureIo();
      expect(await runCli(argv, capture.io, deps)).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);

      const output = readJsonOutput(capture);
      expect(output["exitCode"]).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
      expect(output["ok"]).toBe(false);
      expect(outputHasCode(output, "MAINNET_REFUSED")).toBe(true);
      expect(capture.stdoutLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
      expect(capture.stderrLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
    }

    expect(rpcCalls).toBe(0);
    expect(friendbotCalls).toBe(0);
    expect(evidenceStoreCalls).toBe(0);
  });

  it("refuses a mainnet-like --rpc-url on a valid testnet manifest before any RPC request", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeJson(dir, "testnet.json", testnetManifest());
    const queryCanary = "mainnet-rpc-query-canary";

    const capture = captureIo();
    const exit = await runCli(
      [
        "verify",
        manifestPath,
        "--rpc-url",
        `https://mainnet.example.org/rpc?apiKey=${queryCanary}`,
        "--json",
      ],
      capture.io,
      { env: {} },
    );

    expect(exit).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    const output = readJsonOutput(capture);
    expect(outputHasCode(output, "MAINNET_REFUSED")).toBe(true);
    const serialized = JSON.stringify(output);
    expect(serialized).not.toContain(queryCanary);
    expect(serialized).toContain("https://mainnet.example.org/rpc");
  });

  it("refuses a mainnet checkpoint before creating an RPC client", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writeJson(dir, "testnet.json", testnetManifest());
    const checkpointPath = await writeJson(dir, "checkpoint.json", {
      network: "mainnet",
      networkPassphrase: CHECKPOINT_PASSPHRASE_CANARY,
      ledgerSequence: 42,
      ledgerId: "test-only-ledger-id",
    });

    let rpcCalls = 0;
    const capture = captureIo();
    const exit = await runCli(
      ["verify", manifestPath, "--checkpoint", checkpointPath, "--json"],
      capture.io,
      {
        env: {},
        createRpcClient: (): CliRpcClient => {
          rpcCalls += 1;
          throw new Error("createRpcClient must not be called for a mainnet checkpoint.");
        },
      },
    );

    expect(exit).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
    expect(rpcCalls).toBe(0);
    const output = readJsonOutput(capture);
    expect(outputHasCode(output, "MAINNET_REFUSED")).toBe(true);
    expect(JSON.stringify(output)).not.toContain(CHECKPOINT_PASSPHRASE_CANARY);
  });
});
