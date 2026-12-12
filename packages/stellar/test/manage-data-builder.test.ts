import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  UnsupportedNetworkError,
  buildClassicOperationsTransaction,
  buildManageDataTransaction,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
  type TransactionSourceInput,
} from "../src/index.js";

// Test-only ephemeral accounts (never funded).
const SOURCE_ID = Keypair.random().publicKey();
const OPERATION_SOURCE_ID = Keypair.random().publicKey();

const snapshotSource: TransactionSourceInput = {
  kind: "snapshot",
  accountId: SOURCE_ID,
  sequence: "10",
};

function b64(text: string): string {
  return Buffer.from(text, "utf8").toString("base64");
}

interface DecodedManageData {
  readonly name: string;
  readonly valueBytes?: Buffer;
  readonly sourceAccount?: string;
}

function decodedManageDataOps(txXdr: string, passphrase: string): DecodedManageData[] {
  const tx = TransactionBuilder.fromXdr(txXdr, passphrase);
  return tx.operations.map((operation) => {
    expect(operation.type).toBe("manageData");
    const op = operation as unknown as {
      name?: unknown;
      value?: unknown;
      source?: unknown;
    };
    return {
      name: typeof op.name === "string" ? op.name : "",
      ...(op.value instanceof Uint8Array
        ? { valueBytes: Buffer.from(op.value) }
        : {}),
      ...(typeof op.source === "string" ? { sourceAccount: op.source } : {}),
    };
  });
}

describe("manageData unsigned builder (ADR-0008 D3)", () => {
  it("builds a set-value transaction locally without signing or submitting", async () => {
    const result = await buildManageDataTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      name: "config",
      valueBase64: b64("hello"),
    });

    expect(result.signed).toBe(false);
    expect(result.submitted).toBe(false);
    expect(result.operationType).toBe("manageData");
    expect(result.sourceAccount).toBe(SOURCE_ID);
    expect(result.transactionSequence).toBe("11");

    const ops = decodedManageDataOps(result.transactionXdr, result.networkPassphrase);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.name).toBe("config");
    expect(ops[0]?.valueBytes).toEqual(Buffer.from("hello", "utf8"));
  });

  it("treats absent and null values as deletes", async () => {
    for (const valueBase64 of [undefined, null] as const) {
      const result = await buildManageDataTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        name: "legacy",
        ...(valueBase64 !== undefined ? { valueBase64 } : {}),
      });
      const ops = decodedManageDataOps(result.transactionXdr, result.networkPassphrase);
      expect(ops[0]?.name).toBe("legacy");
      expect(ops[0]?.valueBytes).toBeUndefined();
    }
  });

  it("propagates an operation-level source account", async () => {
    const result = await buildManageDataTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      name: "config",
      valueBase64: b64("v"),
      operationSource: OPERATION_SOURCE_ID,
    });
    expect(result.operationSourceAccount).toBe(OPERATION_SOURCE_ID);
    const ops = decodedManageDataOps(result.transactionXdr, result.networkPassphrase);
    expect(ops[0]?.sourceAccount).toBe(OPERATION_SOURCE_ID);
  });

  it("enforces 64-byte name and value bounds by bytes, not characters", async () => {
    await expect(
      buildManageDataTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        name: "a".repeat(64),
        valueBase64: b64("x".repeat(64)),
      }),
    ).resolves.toMatchObject({ operationType: "manageData" });

    await expect(
      buildManageDataTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        name: "a".repeat(65),
      }),
    ).rejects.toThrow(InvalidInputError);
    // 33 × "é" is 33 characters but 66 UTF-8 bytes.
    await expect(
      buildManageDataTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        name: "é".repeat(33),
      }),
    ).rejects.toThrow(InvalidInputError);

    const oversized = Buffer.alloc(65, 0x41).toString("base64");
    let caught: unknown;
    try {
      await buildManageDataTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        name: "blob",
        valueBase64: oversized,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).not.toContain(oversized);
  });

  it("rejects non-canonical value base64", async () => {
    for (const bad of ["aGVsbG8", "not base64!", "===="]) {
      await expect(
        buildManageDataTransaction({
          network: "quickstart",
          sourceAccount: snapshotSource,
          name: "config",
          valueBase64: bad,
        }),
      ).rejects.toThrow(InvalidInputError);
    }
  });

  it("refuses mainnet before reading the RPC source provider", async () => {
    const getAccountSummary = vi.fn(() =>
      Promise.resolve({ accountId: SOURCE_ID, sequence: "10", balanceStroops: "0", numSubEntries: 0 }),
    );
    const provider: RpcSourceAccountProvider = {
      config: { name: "mainnet" as SupportedNetwork },
      getAccountSummary,
    };

    await expect(
      buildManageDataTransaction({
        network: "mainnet" as SupportedNetwork,
        sourceAccount: { kind: "rpc", accountId: SOURCE_ID, rpcClient: provider },
        name: "config",
        valueBase64: b64("hello"),
      }),
    ).rejects.toThrow(MainnetRefusedError);
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("rejects unsupported networks", async () => {
    await expect(
      buildManageDataTransaction({
        network: "devnet" as SupportedNetwork,
        sourceAccount: snapshotSource,
        name: "config",
      }),
    ).rejects.toThrow(UnsupportedNetworkError);
  });

  it("integrates with the classic multi-operation builder without payment opt-in", async () => {
    const result = await buildClassicOperationsTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      operations: [
        { kind: "manageData", name: "first", valueBase64: b64("1") },
        { kind: "manageData", name: "second" },
      ],
    });

    expect(result.operationCount).toBe(2);
    expect(result.operationTypes).toEqual(["manageData", "manageData"]);
    expect(result.operationSources).toEqual([null, null]);

    const ops = decodedManageDataOps(result.transactionXdr, result.networkPassphrase);
    expect(ops.map((op) => op.name)).toEqual(["first", "second"]);
    expect(ops[0]?.valueBytes).toEqual(Buffer.from("1", "utf8"));
    expect(ops[1]?.valueBytes).toBeUndefined();
  });
});
