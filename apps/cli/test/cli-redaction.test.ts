import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLI_EXIT_CODES,
  runCli,
  type CliRpcClient,
  type CliRuntimeDeps,
} from "../src/index.js";

// Test-only root seed and secret-shaped canaries (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-cli-redaction-root-seed-do-not-use";
const TEST_ONLY_SECRET = `S${"R".repeat(55)}`;
const TEST_ONLY_BEARER = "Bearer cli-redaction-bearer-canary";
const TEST_ONLY_CREDENTIALED_URL =
  "https://cli-user:cli-pass@rpc.example.org/rpc?secret=cli-query-canary#cli-fragment-canary";

const CANARY_VALUES: readonly string[] = [
  TEST_ONLY_ROOT_SEED,
  TEST_ONLY_SECRET,
  "cli-redaction-bearer-canary",
  "cli-user",
  "cli-pass",
  "cli-query-canary",
  "cli-fragment-canary",
];

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-cli-redaction-"));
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

function createFailingRpc(): CliRpcClient {
  const fail = (): Promise<never> =>
    Promise.reject(
      new Error(
        `RPC unavailable for ${TEST_ONLY_ROOT_SEED} with ${TEST_ONLY_SECRET} using ${TEST_ONLY_BEARER} at ${TEST_ONLY_CREDENTIALED_URL}`,
      ),
    );

  return {
    config: { name: "testnet", rpcUrl: TEST_ONLY_CREDENTIALED_URL },
    getNetwork: fail,
    getHealth: fail,
    getLatestLedger: fail,
    getAccountEntry: fail,
    getTrustlineEntry: fail,
    getContractDataEntry: fail,
    getAccountSummary: fail,
    sendSignedTransaction: fail,
    getTransactionStatus: fail,
  };
}

function createManifest(): unknown {
  return {
    version: 1,
    network: "testnet",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [{ alias: "deployer", source: "derived", funding: { method: "friendbot" } }],
  };
}

async function runCaptured(
  argv: readonly string[],
  deps: CliRuntimeDeps = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const code = await runCli(
    argv,
    {
      stdout: (line) => stdout.push(line),
      stderr: (line) => stderr.push(line),
    },
    deps,
  );
  return { code, stdout: stdout.join("\n"), stderr: stderr.join("\n") };
}

function expectNoCanaries(output: string): void {
  for (const canary of CANARY_VALUES) {
    expect(output).not.toContain(canary);
  }
}

describe("@reseed-labs/cli redaction matrix", () => {
  it("runs validate and plan offline in JSON and human modes without echoing seed material", async () => {
    const dir = await makeTempDir();
    const validPath = join(dir, "valid.json");
    const invalidPath = join(dir, "invalid.json");
    await writeFile(validPath, JSON.stringify(createManifest()));
    await writeFile(
      invalidPath,
      JSON.stringify({
        version: 1,
        network: "testnet",
        seed: { mode: "inlineTestSeed", value: `  ${TEST_ONLY_SECRET}  `, testOnly: true },
        accounts: [
          {
            alias: "deployer",
            source: "external",
            publicKey: `  ${TEST_ONLY_SECRET}  `,
          },
        ],
      }),
    );

    for (const command of ["validate", "plan"] as const) {
      for (const json of [false, true]) {
        let rpcCreated = false;
        const result = await runCaptured(
          [command, validPath, ...(json ? ["--json"] : [])],
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: () => {
              rpcCreated = true;
              return createFailingRpc();
            },
          },
        );

        expect(result.code).toBe(CLI_EXIT_CODES.SUCCESS);
        expect(rpcCreated).toBe(false);
        expectNoCanaries(`${result.stdout}\n${result.stderr}`);
      }

      for (const json of [false, true]) {
        const result = await runCaptured(
          [command, invalidPath, ...(json ? ["--json"] : [])],
          {
            env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
            createRpcClient: () => {
              throw new Error("Offline validate/plan must not create an RPC client.");
            },
          },
        );

        expect(result.code).toBe(CLI_EXIT_CODES.VALIDATION_ERROR);
        expectNoCanaries(`${result.stdout}\n${result.stderr}`);
      }
    }
  });

  it("redacts the exact environment root seed and transport credentials from verify and seed --dry-run output", async () => {
    const dir = await makeTempDir();
    const manifestPath = join(dir, "manifest.json");
    await writeFile(manifestPath, JSON.stringify(createManifest()));

    for (const command of ["verify", "seed"] as const) {
      for (const json of [false, true]) {
        const argv = [
          command,
          manifestPath,
          ...(command === "seed" ? ["--dry-run"] : []),
          ...(json ? ["--json"] : []),
        ];
        const result = await runCaptured(argv, {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => createFailingRpc(),
        });

        expect(result.code).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
        expect(`${result.stdout}\n${result.stderr}`).toContain("RPC_OBSERVATION_FAILED");
        expectNoCanaries(`${result.stdout}\n${result.stderr}`);
      }
    }
  });
});
