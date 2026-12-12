import { Keypair, Networks } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  RpcRequestError,
  buildSetOptionsTransaction,
  deriveAccountPublicKey,
  signTransactionInMemory,
} from "../src/index.js";
import { createRpcClientWithAdapter, type RpcServerAdapter } from "../src/rpc-client.js";

// Test-only root entropy vector (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-stellar-redaction-seed-do-not-use";

interface RedactionCanaries {
  readonly secretSeed: string;
  readonly bearerToken: string;
  readonly credentialedUrl: string;
  readonly values: readonly string[];
}

function createCanaries(): RedactionCanaries {
  // Test-only ephemeral secret; generated fresh for this suite and never logged.
  const secretSeed = Keypair.random().secret();
  const encodedSecretSeed = `%53${secretSeed.slice(1)}`;
  const bearerToken = "stellar-redaction-bearer-canary";
  const credentialedUrl =
    `https://stellar-user:stellar-pass@rpc.example.org/rpc?secret=stellar-query-canary&seed=${encodedSecretSeed}#stellar-fragment-canary`;
  return {
    secretSeed,
    bearerToken,
    credentialedUrl,
    values: [
      secretSeed,
      encodedSecretSeed,
      bearerToken,
      "stellar-user",
      "stellar-pass",
      "stellar-query-canary",
      "stellar-fragment-canary",
    ],
  };
}

function makeTransportError(canaries: RedactionCanaries): Error {
  const error = new Error(
    `transport failed for ${canaries.secretSeed} using Bearer ${canaries.bearerToken} at ${canaries.credentialedUrl} (retry ${canaries.secretSeed})`,
  );
  error.name = `RpcTransportError Bearer ${canaries.bearerToken}`;
  (error as Error & { code?: string }).code = `E_${canaries.secretSeed}`;
  return error;
}

function collectErrorText(value: unknown, seen: WeakSet<object> = new WeakSet<object>()): string {
  if (value === null || value === undefined) {
    return "";
  }
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (typeof value !== "object") {
    return "";
  }
  if (seen.has(value)) {
    return "";
  }
  seen.add(value);

  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["name", "message", "stack", "code"]) {
    const field = record[key];
    if (typeof field === "string") {
      parts.push(field);
    }
  }
  if ("cause" in record) {
    parts.push(collectErrorText(record["cause"], seen));
  }
  return parts.join("\n");
}

function createAdapter(overrides: Partial<RpcServerAdapter> = {}): RpcServerAdapter {
  return {
    getHealth: () =>
      Promise.resolve({
        status: "healthy",
        latestLedger: 100,
        oldestLedger: 1,
        ledgerRetentionWindow: 1000,
      }),
    getNetwork: () =>
      Promise.resolve({
        passphrase: Networks.TESTNET,
        protocolVersion: "23",
      }),
    getLatestLedger: () => Promise.reject(new Error("Unexpected getLatestLedger call")),
    getLedgerEntries: () => Promise.resolve({ latestLedger: 100, entries: [] }),
    ...overrides,
  };
}

function expectNoCanaries(text: string, canaries: RedactionCanaries): void {
  for (const value of canaries.values) {
    expect(text).not.toContain(value);
  }
}

async function captureRpcError(
  call: Promise<unknown>,
  canaries: RedactionCanaries,
): Promise<RpcRequestError> {
  let caught: unknown;
  try {
    await call;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(RpcRequestError);
  const rpcError = caught as RpcRequestError;
  expectNoCanaries(collectErrorText(rpcError), canaries);
  return rpcError;
}

describe("packages/stellar RPC redaction matrix", () => {
  it("scrubs secret seeds, bearer tokens, and URL credentials from getHealth, getNetwork, getLatestLedger, and getAccountEntry failures", async () => {
    const canaries = createCanaries();
    const accountId = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    }).publicKey;
    const client = createRpcClientWithAdapter(
      "testnet",
      createAdapter({
        getHealth: () => Promise.reject(makeTransportError(canaries)),
        getNetwork: () => Promise.reject(makeTransportError(canaries)),
        getLatestLedger: () => Promise.reject(makeTransportError(canaries)),
        getLedgerEntries: () => Promise.reject(makeTransportError(canaries)),
      }),
    );

    const healthError = await captureRpcError(client.getHealth(), canaries);
    expect(healthError.operation).toBe("getHealth");
    expect(healthError.message).toContain("[REDACTED_SECRET]");
    expect(healthError.message).toContain("[REDACTED_TOKEN]");
    expect(healthError.message).toContain("[REDACTED_USER]");

    const networkError = await captureRpcError(client.getNetwork(), canaries);
    expect(networkError.operation).toBe("getNetwork");

    const latestLedgerError = await captureRpcError(client.getLatestLedger(), canaries);
    expect(latestLedgerError.operation).toBe("getLatestLedger");

    const accountError = await captureRpcError(client.getAccountEntry(accountId), canaries);
    expect(accountError.operation).toBe("getAccountEntry");
  });

  it("scrubs multi-token transport errors from sendSignedTransaction and getTransactionStatus diagnostics without claiming success", async () => {
    const canaries = createCanaries();
    const deployer = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "testnet",
      alias: "deployer",
    });
    const unsigned = await buildSetOptionsTransaction({
      network: "testnet",
      sourceAccount: { kind: "snapshot", accountId: deployer.publicKey, sequence: "7" },
      homeDomain: "rpc-redaction.reseed.test",
    });
    const signed = signTransactionInMemory({
      network: "testnet",
      transactionXdr: unsigned.transactionXdr,
      signers: [{ kind: "derived", alias: "deployer", rootSeed: TEST_ONLY_ROOT_SEED }],
    });

    const client = createRpcClientWithAdapter(
      "testnet",
      createAdapter({
        sendTransaction: () => Promise.reject(makeTransportError(canaries)),
        getTransaction: () => Promise.reject(makeTransportError(canaries)),
      }),
    );

    const sendResult = await client.sendSignedTransaction({
      signedTransactionXdr: signed.transactionXdr,
    });
    expect(sendResult.outcome).toBe("unknown");
    expect(sendResult.ambiguous).toBe(true);
    expect(sendResult.resubmissionProhibited).toBe(true);
    expect(sendResult.sendAttempts).toBe(1);
    expect(sendResult.diagnostic).toContain("[REDACTED_SECRET]");
    expect(sendResult.diagnostic).toContain("[REDACTED_TOKEN]");
    expect(sendResult.diagnostic).toContain("[REDACTED_USER]");
    expectNoCanaries(JSON.stringify(sendResult), canaries);

    const txHash = "a".repeat(64);
    const observation = await client.getTransactionStatus(txHash);
    expect(observation.outcome).toBe("unknown");
    expect(observation.ambiguous).toBe(true);
    expect(observation.txHash).toBe(txHash);
    expect(observation.diagnostic).toContain("[REDACTED_SECRET]");
    expect(observation.diagnostic).toContain("[REDACTED_TOKEN]");
    expect(observation.diagnostic).toContain("[REDACTED_USER]");
    expectNoCanaries(JSON.stringify(observation), canaries);
  });
});
