import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  buildClaimClaimableBalanceTransaction,
  buildClassicOperationsTransaction,
  buildCreateClaimableBalanceTransaction,
  type DecodedClaimPredicate,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
} from "../src/index.js";

// Test-only ephemeral accounts (never funded or committed).
const SOURCE_ID = Keypair.random().publicKey();
const DEST_A = Keypair.random().publicKey();
const DEST_B = Keypair.random().publicKey();

const snapshotSource = {
  kind: "snapshot" as const,
  accountId: SOURCE_ID,
  sequence: "10",
};

const BALANCE_ID_HEX = `00000000${Buffer.alloc(32, 7).toString("hex")}`;

function plainOps(txXdr: string, passphrase: string): readonly Record<string, unknown>[] {
  const tx = TransactionBuilder.fromXdr(txXdr, passphrase);
  return tx.operations as unknown as readonly Record<string, unknown>[];
}

function sdkPredictedId(txXdr: string, passphrase: string, opIndex: number): string {
  const tx = TransactionBuilder.fromXdr(txXdr, passphrase);
  if (!(tx instanceof Transaction)) {
    throw new Error("expected a non-fee-bump transaction");
  }
  return tx.getClaimableBalanceId(opIndex);
}

describe("createClaimableBalance unsigned builder (ADR-0009 D3)", () => {
  it("builds an unsigned create and predicts the BalanceID from the built transaction", async () => {
    const result = await buildCreateClaimableBalanceTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      asset: { type: "native" },
      amount: "420",
      claimants: [
        { destination: DEST_A, predicate: { type: "unconditional" } },
        {
          destination: DEST_B,
          predicate: { type: "beforeRelativeTime", seconds: "60" },
        },
      ],
    });

    expect(result.signed).toBe(false);
    expect(result.submitted).toBe(false);
    expect(result.operationType).toBe("createClaimableBalance");
    expect(result.sourceAccount).toBe(SOURCE_ID);
    expect(result.predictedBalanceIdHex).toMatch(/^[0-9a-f]{72}$/);
    // Cross-check: SDK derivation from the built unsigned transaction agrees.
    expect(sdkPredictedId(result.transactionXdr, result.networkPassphrase, 0)).toBe(
      result.predictedBalanceIdHex,
    );

    const ops = plainOps(result.transactionXdr, result.networkPassphrase);
    expect(ops[0]?.["type"]).toBe("createClaimableBalance");
    expect(String(ops[0]?.["amount"])).toBe("420.0000000");
    expect(Array.isArray(ops[0]?.["claimants"])).toBe(true);
    expect((ops[0]?.["claimants"] as unknown[]).length).toBe(2);
  });

  it("enforces claimant count, amount, destination, and predicate bounds", async () => {
    const base = {
      network: "quickstart" as const,
      sourceAccount: snapshotSource,
      asset: { type: "native" } as const,
      amount: "1",
      claimants: [{ destination: DEST_A, predicate: { type: "unconditional" } as const }],
    };

    await expect(
      buildCreateClaimableBalanceTransaction({ ...base, claimants: [] }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: Array.from({ length: 11 }, () => base.claimants[0] as never),
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildCreateClaimableBalanceTransaction({ ...base, amount: "0" }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: [{ destination: "not-a-key", predicate: { type: "unconditional" } }],
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: [
          {
            destination: DEST_A,
            predicate: {
              type: "beforeAbsoluteTime",
              timeSeconds: "18446744073709551616",
            },
          },
        ],
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: [{ destination: DEST_A, predicate: { type: "and", predicates: [] } }],
      }),
    ).rejects.toThrow(InvalidInputError);

    let deepPredicate: import("../src/index.js").DecodedClaimPredicate = {
      type: "unconditional",
    };
    for (let i = 0; i < 40; i++) {
      deepPredicate = { type: "not", predicate: deepPredicate };
    }
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: [{ destination: DEST_A, predicate: deepPredicate }],
      }),
    ).rejects.toThrow(/depth/);

    let deep: DecodedClaimPredicate = { type: "unconditional" };
    for (let i = 0; i < 40; i++) {
      deep = { type: "not", predicate: deep };
    }
    await expect(
      buildCreateClaimableBalanceTransaction({
        ...base,
        claimants: [{ destination: DEST_A, predicate: deep }],
      }),
    ).rejects.toThrow(InvalidInputError);
  });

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
      buildCreateClaimableBalanceTransaction({
        network: "mainnet" as SupportedNetwork,
        sourceAccount: { kind: "rpc", accountId: SOURCE_ID, rpcClient: provider },
        asset: { type: "native" },
        amount: "1",
        claimants: [{ destination: DEST_A, predicate: { type: "unconditional" } }],
      }),
    ).rejects.toThrow(MainnetRefusedError);
    expect(getAccountSummary).not.toHaveBeenCalled();
  });
});

describe("claimClaimableBalance unsigned builder (ADR-0009 D3)", () => {
  it("builds a claim for a validated BalanceID", async () => {
    const result = await buildClaimClaimableBalanceTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      balanceIdHex: BALANCE_ID_HEX,
    });

    expect(result.operationType).toBe("claimClaimableBalance");
    expect(result.signed).toBe(false);
    const ops = plainOps(result.transactionXdr, result.networkPassphrase);
    expect(ops[0]?.["type"]).toBe("claimClaimableBalance");
    expect(String(ops[0]?.["balanceId"])).toBe(BALANCE_ID_HEX);
  });

  it("rejects malformed BalanceIDs without echoing the input", async () => {
    const bad = "z".repeat(72);
    let caught: unknown;
    try {
      await buildClaimClaimableBalanceTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        balanceIdHex: bad,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).not.toContain(bad);
  });
});

describe("classic multi-operation claimable integration (ADR-0009 D3)", () => {
  it("reports predicted BalanceIDs aligned by operation index", async () => {
    const result = await buildClassicOperationsTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      allowPayments: true,
      operations: [
        {
          kind: "createClaimableBalance",
          asset: { type: "native" },
          amount: "5",
          claimants: [{ destination: DEST_A, predicate: { type: "unconditional" } }],
        },
        {
          kind: "createClaimableBalance",
          asset: { type: "issued", code: "USDC", issuer: SOURCE_ID },
          amount: "7",
          claimants: [{ destination: DEST_B, predicate: { type: "unconditional" } }],
        },
        {
          kind: "claimClaimableBalance",
          balanceIdHex: BALANCE_ID_HEX,
        },
      ],
    });

    expect(result.operationTypes).toEqual([
      "createClaimableBalance",
      "createClaimableBalance",
      "claimClaimableBalance",
    ]);
    expect(result.predictedClaimableBalanceIds).toHaveLength(3);
    expect(result.predictedClaimableBalanceIds[2]).toBeNull();
    expect(result.predictedClaimableBalanceIds[0]).toBe(
      sdkPredictedId(result.transactionXdr, result.networkPassphrase, 0),
    );
    expect(result.predictedClaimableBalanceIds[1]).toBe(
      sdkPredictedId(result.transactionXdr, result.networkPassphrase, 1),
    );
    expect(result.predictedClaimableBalanceIds[0]).not.toBe(
      result.predictedClaimableBalanceIds[1],
    );
  });
});
