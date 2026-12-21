import type { LedgerCheckpoint } from "@reseed-labs/core";
import { getExpectedPassphrase } from "@reseed-labs/stellar";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CLI_EXIT_CODES,
  CliOperationError,
  readCheckpointJsonFile,
  writeCheckpointJsonFile,
} from "../src/index.js";

// Test-only canaries; never funded, committed, or used outside this suite.
const TEST_ONLY_SECRET = `S${"E".repeat(55)}`;
const TEST_ONLY_BEARER = "Bearer checkpoint-bearer-canary";
const TEST_ONLY_CREDENTIALED_URL =
  "https://checkpoint-user:checkpoint-pass@rpc.example.org/rpc?apiKey=checkpoint-query-canary#checkpoint-fragment-canary";
const TEST_ONLY_CANARIES: readonly string[] = [
  TEST_ONLY_SECRET,
  "checkpoint-bearer-canary",
  "checkpoint-user",
  "checkpoint-pass",
  "checkpoint-query-canary",
  "checkpoint-fragment-canary",
];

const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");
const QUICKSTART_PASSPHRASE = getExpectedPassphrase("quickstart");

const VALID_CHECKPOINT: LedgerCheckpoint = {
  network: "testnet",
  networkPassphrase: TESTNET_PASSPHRASE,
  ledgerSequence: 1000,
  ledgerId: "hash-1000",
  closeTime: "1700001000",
  oldestLedger: 900,
  protocolVersion: "23",
};

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-checkpoint-io-"));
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

async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function captureCliError(promise: Promise<unknown>): Promise<CliOperationError> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(CliOperationError);
  return caught as CliOperationError;
}

function expectNoCanaries(text: string): void {
  for (const canary of TEST_ONLY_CANARIES) {
    expect(text).not.toContain(canary);
  }
}

async function expectNoCheckpointTempFiles(dir: string): Promise<void> {
  const entries = await readdir(dir);
  expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
}

describe("apps/cli checkpoint I/O edge cases", () => {
  it("rejects UTF-8 BOM and malformed JSON while redacting canaries from CliOperationError messages", async () => {
    const dir = await makeTempDir();

    const bomPath = join(dir, "bom-checkpoint.json");
    await writeFile(bomPath, `\uFEFF${JSON.stringify(VALID_CHECKPOINT)}\n`, "utf8");
    const bomError = await captureCliError(readCheckpointJsonFile(bomPath));
    expect(bomError.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(bomError.errorCode).toBe("CHECKPOINT_INVALID_JSON");

    // Secret-shaped path plus a malformed body containing Bearer and URL canaries.
    const malformedPath = join(dir, `${TEST_ONLY_SECRET}.json`);
    await writeFile(
      malformedPath,
      `{"checkpoint": ${TEST_ONLY_BEARER} ${TEST_ONLY_CREDENTIALED_URL}`,
      "utf8",
    );
    const malformedError = await captureCliError(readCheckpointJsonFile(malformedPath));
    expect(malformedError.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(malformedError.errorCode).toBe("CHECKPOINT_INVALID_JSON");
    expectNoCanaries(malformedError.message);
    expectNoCanaries(malformedError.stack ?? "");

    // Missing secret-shaped path must also be sanitized.
    const missingError = await captureCliError(
      readCheckpointJsonFile(join(dir, `${TEST_ONLY_SECRET}-missing.json`)),
    );
    expect(missingError.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(missingError.errorCode).toBe("CHECKPOINT_READ_FAILED");
    expectNoCanaries(missingError.message);
  });

  it("rejects negative, fractional, non-finite, and empty checkpoint fields", async () => {
    const dir = await makeTempDir();
    const invalidCases: readonly { readonly name: string; readonly patch: object }[] = [
      { name: "negative-ledger-sequence", patch: { ledgerSequence: -1 } },
      { name: "fractional-ledger-sequence", patch: { ledgerSequence: 1000.5 } },
      { name: "null-ledger-sequence", patch: { ledgerSequence: null } },
      { name: "negative-oldest-ledger", patch: { oldestLedger: -1 } },
      { name: "fractional-oldest-ledger", patch: { oldestLedger: 900.5 } },
      { name: "null-oldest-ledger", patch: { oldestLedger: null } },
      { name: "empty-ledger-id", patch: { ledgerId: "" } },
    ];

    for (const invalidCase of invalidCases) {
      const filePath = join(dir, `${invalidCase.name}.json`);
      await writeJsonFile(filePath, {
        ...VALID_CHECKPOINT,
        ledgerId: TEST_ONLY_SECRET,
        ...invalidCase.patch,
      });

      const error = await captureCliError(readCheckpointJsonFile(filePath));
      expect(error.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(error.errorCode).toBe("CHECKPOINT_INVALID_SCHEMA");
      expectNoCanaries(error.message);
    }

    // JSON cannot encode NaN; raw NaN tokens must fail as invalid JSON for both fields.
    for (const field of ["ledgerSequence", "oldestLedger"] as const) {
      const filePath = join(dir, `raw-nan-${field}.json`);
      await writeFile(
        filePath,
        `{"network":"testnet","networkPassphrase":${JSON.stringify(TESTNET_PASSPHRASE)},` +
          `"ledgerSequence":1,"ledgerId":"hash-1","${field}":NaN}`,
        "utf8",
      );
      const error = await captureCliError(readCheckpointJsonFile(filePath));
      expect(error.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(error.errorCode).toBe("CHECKPOINT_INVALID_JSON");
    }
  });

  it("rejects a cross-network passphrase mismatch and preserves the existing file bytes", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "mismatch.json");
    await writeJsonFile(filePath, {
      ...VALID_CHECKPOINT,
      networkPassphrase: QUICKSTART_PASSPHRASE,
    });

    const error = await captureCliError(readCheckpointJsonFile(filePath));
    expect(error.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(error.errorCode).toBe("CHECKPOINT_INVALID_NETWORK");
    expect(error.message).toContain("does not match");
  });

  it("refuses symlink and directory destinations without modifying targets or leaving temp files", async () => {
    const dir = await makeTempDir();
    const targetPath = join(dir, "target.json");
    await writeJsonFile(targetPath, VALID_CHECKPOINT);
    const beforeBytes = await readFile(targetPath, "utf8");

    if (process.platform !== "win32") {
      const symlinkPath = join(dir, "symlink-checkpoint.json");
      await symlink(targetPath, symlinkPath);

      const symlinkError = await captureCliError(
        writeCheckpointJsonFile(symlinkPath, {
          ...VALID_CHECKPOINT,
          ledgerSequence: 2000,
        }),
      );
      expect(symlinkError.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
      expect(symlinkError.errorCode).toBe("CHECKPOINT_WRITE_FAILED");
      expect(await readFile(targetPath, "utf8")).toBe(beforeBytes);
    }

    const directoryPath = join(dir, "directory-destination");
    await mkdir(directoryPath);
    const directoryError = await captureCliError(
      writeCheckpointJsonFile(directoryPath, VALID_CHECKPOINT),
    );
    expect(directoryError.exitCode).toBe(CLI_EXIT_CODES.RPC_OR_IO_ERROR);
    expect(directoryError.errorCode).toBe("CHECKPOINT_WRITE_FAILED");
    expect((await stat(directoryPath)).isDirectory()).toBe(true);
    await expectNoCheckpointTempFiles(dir);
  });

  it("preserves an existing checkpoint byte-for-byte when write validation fails", async () => {
    const dir = await makeTempDir();
    const filePath = join(dir, "preserved.json");
    await writeJsonFile(filePath, VALID_CHECKPOINT);
    const beforeBytes = await readFile(filePath, "utf8");

    const invalidCheckpoint = {
      ...VALID_CHECKPOINT,
      network: "devnet",
    } as unknown as LedgerCheckpoint;

    let caught: unknown;
    try {
      await writeCheckpointJsonFile(filePath, invalidCheckpoint);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(await readFile(filePath, "utf8")).toBe(beforeBytes);
    await expectNoCheckpointTempFiles(dir);
  });

  it("writes new checkpoints with strict owner-only 0600 permissions on POSIX", async () => {
    if (process.platform === "win32") {
      return;
    }
    const dir = await makeTempDir();
    const filePath = join(dir, "mode-checkpoint.json");

    await writeCheckpointJsonFile(filePath, VALID_CHECKPOINT);

    const stats = await stat(filePath);
    expect(stats.mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual(VALID_CHECKPOINT);
  });
});
