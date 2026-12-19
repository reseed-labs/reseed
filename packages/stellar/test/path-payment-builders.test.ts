import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  buildClassicOperationsTransaction,
  buildPathPaymentStrictReceiveTransaction,
  buildPathPaymentStrictSendTransaction,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
} from "../src/index.js";
import { decodeClassicTransactionEnvelopeInternal } from "../src/signing.js";

// Test-only ephemeral accounts (never funded or committed).
const SOURCE_ID = Keypair.random().publicKey();
const DEST_ID = Keypair.random().publicKey();
const ISSUER_ID = Keypair.random().publicKey();

const snapshotSource = { kind: "snapshot" as const, accountId: SOURCE_ID, sequence: "10" };
const USDC = { type: "issued" as const, code: "USDC", issuer: ISSUER_ID };
const EUR = { type: "issued" as const, code: "EUR", issuer: ISSUER_ID };

function plainOps(txXdr: string, passphrase: string): readonly Record<string, unknown>[] {
  const tx = TransactionBuilder.fromXdr(txXdr, passphrase);
  return tx.operations as unknown as readonly Record<string, unknown>[];
}

describe("path payment strict send builder (ADR-0011 T2)", () => {
  it("builds an unsigned send path payment with exact assets, amount, minimum, and path", async () => {
    const result = await buildPathPaymentStrictSendTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      sendAsset: { type: "native" },
      sendAmount: "10",
      destination: DEST_ID,
      destAsset: USDC,
      destMin: "1",
      path: [EUR],
    });
    expect(result.signed).toBe(false);
    expect(result.submitted).toBe(false);
    expect(result.operationType).toBe("pathPaymentStrictSend");
    const op = plainOps(result.transactionXdr, result.networkPassphrase)[0];
    expect(op?.["type"]).toBe("pathPaymentStrictSend");
    expect(String(op?.["sendAmount"])).toBe("10.0000000");
    expect(String(op?.["destMin"])).toBe("1.0000000");
    expect(op?.["destination"]).toBe(DEST_ID);
    expect(op?.["path"]).toEqual([{ code: "EUR", issuer: ISSUER_ID }]);
  });

  it("rejects zero send amount, invalid destination, malformed assets, and over-long paths", async () => {
    const base = {
      network: "quickstart" as const,
      sourceAccount: snapshotSource,
      sendAsset: { type: "native" as const },
      sendAmount: "10",
      destination: DEST_ID,
      destAsset: USDC,
      destMin: "1",
    };
    await expect(
      buildPathPaymentStrictSendTransaction({ ...base, sendAmount: "0" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildPathPaymentStrictSendTransaction({ ...base, destination: "not-a-key" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildPathPaymentStrictSendTransaction({
        ...base,
        destAsset: { type: "issued", code: "TOOLONGCODE123", issuer: ISSUER_ID },
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildPathPaymentStrictSendTransaction({
        ...base,
        path: Array.from({ length: 6 }, () => EUR),
      }),
    ).rejects.toThrow(/at most 5 intermediate assets/);
    await expect(
      buildPathPaymentStrictSendTransaction({ ...base, path: "EUR" as never }),
    ).rejects.toThrow(/Path must be an array/);
  });

  it("rejects a zero or negative destMin (SDK requires a positive bound)", async () => {
    const base = {
      network: "quickstart" as const,
      sourceAccount: snapshotSource,
      sendAsset: { type: "native" as const },
      sendAmount: "10",
      destination: DEST_ID,
      destAsset: USDC,
    };
    await expect(
      buildPathPaymentStrictSendTransaction({ ...base, destMin: "0" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildPathPaymentStrictSendTransaction({ ...base, destMin: "-1" }),
    ).rejects.toThrow(InvalidInputError);
  });
});

describe("path payment strict receive builder (ADR-0011 T2)", () => {
  it("builds an unsigned receive path payment with exact send maximum and destination amount", async () => {
    const result = await buildPathPaymentStrictReceiveTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      sendAsset: { type: "native" },
      sendMax: "20",
      destination: DEST_ID,
      destAsset: USDC,
      destAmount: "5",
      path: [],
    });
    expect(result.operationType).toBe("pathPaymentStrictReceive");
    const op = plainOps(result.transactionXdr, result.networkPassphrase)[0];
    expect(op?.["type"]).toBe("pathPaymentStrictReceive");
    expect(String(op?.["sendMax"])).toBe("20.0000000");
    expect(String(op?.["destAmount"])).toBe("5.0000000");
    expect(op?.["path"]).toEqual([]);
  });

  it("rejects zero send maximum and zero destination amount", async () => {
    const base = {
      network: "quickstart" as const,
      sourceAccount: snapshotSource,
      sendAsset: { type: "native" as const },
      sendMax: "20",
      destination: DEST_ID,
      destAsset: USDC,
      destAmount: "5",
    };
    await expect(
      buildPathPaymentStrictReceiveTransaction({ ...base, sendMax: "0" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildPathPaymentStrictReceiveTransaction({ ...base, destAmount: "0" }),
    ).rejects.toThrow(InvalidInputError);
  });
});

describe("path payment mainnet refusal (ADR-0011 T2)", () => {
  it("refuses mainnet before reading the RPC source provider", async () => {
    const getAccountSummary = vi.fn(() =>
      Promise.resolve({
        accountId: SOURCE_ID,
        sequence: "10",
        balanceStroops: "0",
        numSubEntries: 0,
      }),
    );
    const provider: RpcSourceAccountProvider = {
      config: { name: "mainnet" as SupportedNetwork },
      getAccountSummary,
    };
    await expect(
      buildPathPaymentStrictSendTransaction({
        network: "mainnet" as SupportedNetwork,
        sourceAccount: { kind: "rpc", accountId: SOURCE_ID, rpcClient: provider },
        sendAsset: { type: "native" },
        sendAmount: "10",
        destination: DEST_ID,
        destAsset: USDC,
        destMin: "1",
      }),
    ).rejects.toThrow(MainnetRefusedError);
    expect(getAccountSummary).not.toHaveBeenCalled();
  });
});

describe("path payment multi-operation gating (ADR-0011 D3)", () => {
  it("requires payment opt-in when validating a path payment for signing or submission", async () => {
    const built = await buildPathPaymentStrictSendTransaction({
      network: "quickstart", sourceAccount: snapshotSource, sendAsset: { type: "native" },
      sendAmount: "10", destination: DEST_ID, destAsset: USDC, destMin: "1",
    });
    for (const operationContext of ["sign", "submit"] as const) {
      const envelope = { network: "quickstart" as const, envelopeBase64: built.transactionXdr, label: "test", requireSigned: false, operationContext };
      expect(() => decodeClassicTransactionEnvelopeInternal({ ...envelope, allowPayments: undefined })).toThrow();
      expect(() => decodeClassicTransactionEnvelopeInternal({ ...envelope, allowPayments: true })).not.toThrow();
    }
  });
  it("requires allowPayments for batches containing path payments", async () => {
    const operations = [
      {
        kind: "pathPaymentStrictSend" as const,
        sendAsset: { type: "native" as const },
        sendAmount: "10",
        destination: DEST_ID,
        destAsset: USDC,
        destMin: "1",
      },
    ];
    await expect(
      buildClassicOperationsTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        operations,
      }),
    ).rejects.toThrow(/allowPayments/);

    const result = await buildClassicOperationsTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      operations,
      allowPayments: true,
    });
    expect(result.operationTypes).toEqual(["pathPaymentStrictSend"]);
    expect(result.predictedClaimableBalanceIds).toEqual([null]);
  });
});
