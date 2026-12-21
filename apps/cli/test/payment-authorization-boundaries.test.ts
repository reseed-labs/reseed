import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getExpectedPassphrase, type DecodedAccountEntry } from "@reseed-labs/stellar";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLI_EXIT_CODES,
  runCli,
  type CliRpcClient,
  type CliRuntimeDeps,
} from "../src/index.js";

// Test-only root seed; never a funded key or production secret.
const TEST_ONLY_ROOT_SEED = "reseed-payment-auth-boundary-seed-do-not-use";
const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "reseed-payment-auth-boundary-"));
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

async function writePaymentManifest(dir: string): Promise<string> {
  const manifestPath = join(dir, "payment.json");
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
  return manifestPath;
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

function readJsonOutput(capture: ReturnType<typeof captureIo>): Record<string, unknown> {
  return JSON.parse(capture.stdoutLines.join("\n")) as Record<string, unknown>;
}

function diagnosticCodes(output: Record<string, unknown>): string[] {
  const diagnostics = output["diagnostics"];
  if (!Array.isArray(diagnostics)) {
    return [];
  }
  return diagnostics.flatMap((diagnostic) =>
    typeof diagnostic === "object" &&
    diagnostic !== null &&
    typeof (diagnostic as { code?: unknown }).code === "string"
      ? [(diagnostic as { code: string }).code]
      : [],
  );
}

function outputHasCode(output: Record<string, unknown>, code: string): boolean {
  if (diagnosticCodes(output).includes(code)) {
    return true;
  }
  const error = output["error"];
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}

interface LivePaymentOutput {
  ok: boolean;
  command: string;
  mode: string;
  signed: boolean;
  submitted: boolean;
  exitCode: number;
  steps: { id: string; status: string }[];
  verification: {
    paymentEvidenceDischarge: {
      applicable: boolean;
      discharged: boolean;
      payments: { stepId: string; discharged: boolean }[];
    };
  };
  diagnostics: { code: string }[];
}

interface DryRunPaymentOutput {
  ok: boolean;
  command: string;
  mode: string;
  signed: boolean;
  submitted: boolean;
  exitCode: number;
  summary: { unknown: number };
  unsignedTransactions: {
    stepId: string;
    status: string;
    transactions: { signed: boolean; submitted: boolean }[];
  }[];
  diagnostics: { code: string }[];
}

describe("explicit payment authorization boundaries in @reseed-labs/cli", () => {
  it("live apply/seed without --allow-payments exit 5, never sign or submit, and write no evidence", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writePaymentManifest(dir);

    for (const command of ["apply", "seed"] as const) {
      const evidencePath = join(dir, `evidence-${command}.json`);
      const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
      const capture = captureIo();
      const exit = await runCli(
        [command, manifestPath, "--evidence-store", evidencePath, "--json"],
        capture.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => createFakeRpc({ sendSignedTransaction: sendSpy }),
        },
      );

      expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
      expect(sendSpy).not.toHaveBeenCalled();
      await expect(readFile(evidencePath, "utf8")).rejects.toThrow();

      const output = JSON.parse(capture.stdoutLines.join("\n")) as LivePaymentOutput;
      expect(output.ok).toBe(false);
      expect(output.command).toBe(command);
      expect(output.mode).toBe("live");
      expect(output.signed).toBe(false);
      expect(output.submitted).toBe(false);
      expect(output.exitCode).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
      expect(output.steps.find((step) => step.id === "payment:0")?.status).toBe("unknown");
      expect(output.verification.paymentEvidenceDischarge).toEqual({
        applicable: true,
        discharged: false,
        payments: [{ stepId: "payment:0", discharged: false }],
      });
      expect(output.diagnostics.some((d) => d.code === "EXECUTOR_PAYMENT_OPT_IN_REQUIRED")).toBe(
        true,
      );
      expect(output.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(
        command === "seed",
      );
      expect(capture.stdoutLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
      expect(capture.stderrLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
    }
  });

  it("human apply without --allow-payments prints the opt-in error without leaking the root seed", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writePaymentManifest(dir);
    const evidencePath = join(dir, "evidence-human.json");
    const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
    const capture = captureIo();

    const exit = await runCli(
      ["apply", manifestPath, "--evidence-store", evidencePath],
      capture.io,
      {
        env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
        createRpcClient: () => createFakeRpc({ sendSignedTransaction: sendSpy }),
      },
    );

    expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
    expect(sendSpy).not.toHaveBeenCalled();
    expect(capture.stderrLines.join("\n")).toContain("[error:EXECUTOR_PAYMENT_OPT_IN_REQUIRED]");
    expect(capture.stdoutLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(capture.stderrLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
    expect(capture.stderrLines.join("\n")).not.toContain("signed=true");
  });

  it("dry-run apply/seed never submit payments, with or without --allow-payments", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writePaymentManifest(dir);

    for (const command of ["apply", "seed"] as const) {
      for (const allowPayments of [false, true] as const) {
        const evidencePath = join(dir, `evidence-${command}-${String(allowPayments)}.json`);
        const sendSpy = vi.fn(() => Promise.reject(new Error("must not submit")));
        const fundSpy = vi.fn();
        let friendbotFactoryCalls = 0;
        let evidenceFactoryCalls = 0;
        const deps: CliRuntimeDeps = {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => createFakeRpc({ sendSignedTransaction: sendSpy }),
          createFriendbotClient: () => {
            friendbotFactoryCalls += 1;
            return { fundAccount: fundSpy };
          },
          createEvidenceStore: () => {
            evidenceFactoryCalls += 1;
            throw new Error("dry-run must not open the evidence store");
          },
        };
        const capture = captureIo();
        const exit = await runCli(
          [
            command,
            manifestPath,
            "--dry-run",
            "--evidence-store",
            evidencePath,
            ...(allowPayments ? ["--allow-payments"] : []),
            "--json",
          ],
          capture.io,
          deps,
        );

        expect(exit).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
        expect(sendSpy).not.toHaveBeenCalled();
        expect(fundSpy).not.toHaveBeenCalled();
        expect(friendbotFactoryCalls).toBe(0);
        expect(evidenceFactoryCalls).toBe(0);
        await expect(readFile(evidencePath, "utf8")).rejects.toThrow();

        const output = JSON.parse(capture.stdoutLines.join("\n")) as DryRunPaymentOutput;
        expect(output.ok).toBe(false);
        expect(output.command).toBe(command);
        expect(output.mode).toBe("dry-run");
        expect(output.signed).toBe(false);
        expect(output.submitted).toBe(false);
        expect(output.exitCode).toBe(CLI_EXIT_CODES.RECONCILIATION_MISMATCH);
        expect(output.summary.unknown).toBeGreaterThanOrEqual(1);
        expect(output.unsignedTransactions.some((u) => u.stepId === "payment:0")).toBe(false);
        for (const built of output.unsignedTransactions) {
          for (const transaction of built.transactions) {
            expect(transaction.signed).toBe(false);
            expect(transaction.submitted).toBe(false);
          }
        }
        expect(output.diagnostics.some((d) => d.code === "BLOCKING_UNRESOLVED_RESOURCES")).toBe(
          true,
        );
        expect(output.diagnostics.some((d) => d.code === "SEED_DEPRECATED")).toBe(
          command === "seed",
        );
        expect(capture.stdoutLines.join("\n")).not.toContain(TEST_ONLY_ROOT_SEED);
      }
    }
  });

  it("rejects --allow-payments for validate, plan, and verify before any RPC access", async () => {
    const dir = await makeTempDir();
    const manifestPath = await writePaymentManifest(dir);

    for (const command of ["validate", "plan", "verify"] as const) {
      let rpcFactoryCalls = 0;
      const capture = captureIo();
      const exit = await runCli(
        [command, manifestPath, "--allow-payments", "--json"],
        capture.io,
        {
          env: { RESEED_TEST_SEED: TEST_ONLY_ROOT_SEED },
          createRpcClient: () => {
            rpcFactoryCalls += 1;
            return createFakeRpc();
          },
        },
      );

      expect(exit).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      expect(rpcFactoryCalls).toBe(0);
      const output = readJsonOutput(capture);
      expect(output["exitCode"]).toBe(CLI_EXIT_CODES.USAGE_ERROR);
      expect(output["ok"]).toBe(false);
      expect(outputHasCode(output, "UNSUPPORTED_FLAG_FOR_COMMAND")).toBe(true);
    }
  });
});
