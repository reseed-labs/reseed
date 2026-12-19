import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  buildBumpSequenceTransaction,
  buildClassicOperationsTransaction,
  buildSetTrustlineFlagsTransaction,
  type RpcSourceAccountProvider,
  type SupportedNetwork,
} from "../src/index.js";

// Test-only ephemeral accounts (never funded or committed).
const SOURCE_ID = Keypair.random().publicKey();
const TRUSTOR_ID = Keypair.random().publicKey();
const OTHER_ISSUER_ID = Keypair.random().publicKey();
// Accepted-path fixtures use the transaction source as the asset issuer
// (protocol requires issuer == effective operation source).
const ISSUER_ID = SOURCE_ID;

const snapshotSource = {
  kind: "snapshot" as const,
  accountId: SOURCE_ID,
  sequence: "10",
};

function plainOps(txXdr: string, passphrase: string): readonly Record<string, unknown>[] {
  const tx = TransactionBuilder.fromXdr(txXdr, passphrase);
  return tx.operations as unknown as readonly Record<string, unknown>[];
}

describe("bumpSequence unsigned builder (ADR-0011 T1)", () => {
  it("builds an unsigned bump with the exact absolute sequence", async () => {
    const result = await buildBumpSequenceTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      bumpTo: "9999999999",
    });
    expect(result.signed).toBe(false);
    expect(result.submitted).toBe(false);
    expect(result.operationType).toBe("bumpSequence");
    const ops = plainOps(result.transactionXdr, result.networkPassphrase);
    expect(ops[0]?.["type"]).toBe("bumpSequence");
    expect(String(ops[0]?.["bumpTo"])).toBe("9999999999");
  });

  it("accepts the int64 maximum and rejects out-of-range or malformed bumpTo without echoing", async () => {
    const maxed = await buildBumpSequenceTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      bumpTo: "9223372036854775807",
    });
    expect(plainOps(maxed.transactionXdr, maxed.networkPassphrase)[0]?.["bumpTo"]).toBe(
      "9223372036854775807",
    );

    for (const bad of ["9223372036854775808", "-1", "1.5", "", "abc"]) {
      await expect(
        buildBumpSequenceTransaction({
          network: "quickstart",
          sourceAccount: snapshotSource,
          bumpTo: bad,
        }),
      ).rejects.toThrow(InvalidInputError);
    }
    const secretShaped = "x".repeat(40);
    let caught: unknown;
    try {
      await buildBumpSequenceTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        bumpTo: secretShaped,
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).not.toContain(secretShaped);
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
      buildBumpSequenceTransaction({
        network: "mainnet" as SupportedNetwork,
        sourceAccount: { kind: "rpc", accountId: SOURCE_ID, rpcClient: provider },
        bumpTo: "100",
      }),
    ).rejects.toThrow(MainnetRefusedError);
    expect(getAccountSummary).not.toHaveBeenCalled();
  });
});

describe("setTrustlineFlags unsigned builder (ADR-0011 T1)", () => {
  const base = {
    network: "quickstart" as const,
    sourceAccount: snapshotSource,
    trustor: TRUSTOR_ID,
    asset: { type: "issued" as const, code: "USDC", issuer: ISSUER_ID },
  };

  it("builds an unsigned flag change with exact set/clear masks", async () => {
    const result = await buildSetTrustlineFlagsTransaction({
      ...base,
      flags: { authorized: true, authorizedToMaintainLiabilities: false, clawbackEnabled: true },
    });
    expect(result.signed).toBe(false);
    expect(result.operationType).toBe("setTrustLineFlags");
    const ops = plainOps(result.transactionXdr, result.networkPassphrase);
    expect(ops[0]?.["type"]).toBe("setTrustLineFlags");
    expect(ops[0]?.["trustor"]).toBe(TRUSTOR_ID);
    expect(ops[0]?.["flags"]).toEqual({
      authorized: true,
      authorizedToMaintainLiabilities: false,
      clawbackEnabled: true,
    });
  });

  it("rejects native assets, empty/unknown/non-boolean flags, and mutually exclusive authorizations", async () => {
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        asset: { type: "native" } as never,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildSetTrustlineFlagsTransaction({ ...base, flags: {} }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        flags: { authorized: true, bogusFlag: true } as never,
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        flags: { authorized: "yes" } as never,
      }),
    ).rejects.toThrow(InvalidInputError);
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        flags: { authorized: true, authorizedToMaintainLiabilities: true },
      }),
    ).rejects.toThrow(/mutually exclusive/);
  });

  it("rejects trustor equal to the effective source (transaction or operation)", async () => {
    await expect(
      buildSetTrustlineFlagsTransaction({
        network: "quickstart",
        sourceAccount: { kind: "snapshot", accountId: TRUSTOR_ID, sequence: "10" },
        trustor: TRUSTOR_ID,
        asset: base.asset,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(/must differ from the operation source/);
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        operationSource: TRUSTOR_ID,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(/must differ from the operation source/);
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
      buildSetTrustlineFlagsTransaction({
        network: "mainnet" as SupportedNetwork,
        sourceAccount: { kind: "rpc", accountId: SOURCE_ID, rpcClient: provider },
        trustor: TRUSTOR_ID,
        asset: base.asset,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(MainnetRefusedError);
    expect(getAccountSummary).not.toHaveBeenCalled();
  });

  it("enforces asset issuer == effective source (single-op builder)", async () => {
    const otherAsset = { type: "issued" as const, code: "USDC", issuer: OTHER_ISSUER_ID };
    // Transaction source differs from issuer: rejected.
    await expect(
      buildSetTrustlineFlagsTransaction({
        ...base,
        asset: otherAsset,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(/asset issuer must equal the operation source/);
    // Operation source equals issuer (transaction source differs): accepted.
    const accepted = await buildSetTrustlineFlagsTransaction({
      ...base,
      asset: otherAsset,
      operationSource: OTHER_ISSUER_ID,
      flags: { authorized: true },
    });
    expect(accepted.operationType).toBe("setTrustLineFlags");
    // Operation source differs from issuer even when transaction source is
    // the issuer: rejected (operation source is the effective source).
    await expect(
      buildSetTrustlineFlagsTransaction({
        network: "quickstart",
        sourceAccount: { kind: "snapshot", accountId: OTHER_ISSUER_ID, sequence: "10" },
        trustor: TRUSTOR_ID,
        asset: otherAsset,
        operationSource: SOURCE_ID,
        flags: { authorized: true },
      }),
    ).rejects.toThrow(/asset issuer must equal the operation source/);
  });
});

describe("classic multi-operation integration (ADR-0011 T1)", () => {
  it("accepts bumpSequence and setTrustlineFlags with null predicted claimable IDs", async () => {
    const result = await buildClassicOperationsTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      operations: [
        { kind: "bumpSequence", bumpTo: "50" },
        {
          kind: "setTrustLineFlags",
          trustor: TRUSTOR_ID,
          asset: { type: "issued", code: "USDC", issuer: ISSUER_ID },
          flags: { authorized: true },
        },
      ],
    });
    expect(result.operationTypes).toEqual(["bumpSequence", "setTrustLineFlags"]);
    expect(result.predictedClaimableBalanceIds).toEqual([null, null]);
    const ops = plainOps(result.transactionXdr, result.networkPassphrase);
    expect(ops.map((op) => op["type"])).toEqual(["bumpSequence", "setTrustLineFlags"]);
  });

  it("enforces issuer == effective source in multi-op transactions", async () => {
    // Transaction source differs from issuer: rejected.
    await expect(
      buildClassicOperationsTransaction({
        network: "quickstart",
        sourceAccount: snapshotSource,
        operations: [
          {
            kind: "setTrustLineFlags",
            trustor: TRUSTOR_ID,
            asset: { type: "issued", code: "USDC", issuer: OTHER_ISSUER_ID },
            flags: { authorized: true },
          },
        ],
      }),
    ).rejects.toThrow(/asset issuer must equal the operation source/);
    // Operation source equals issuer while transaction source differs: accepted.
    const accepted = await buildClassicOperationsTransaction({
      network: "quickstart",
      sourceAccount: snapshotSource,
      operations: [
        {
          kind: "setTrustLineFlags",
          trustor: TRUSTOR_ID,
          asset: { type: "issued", code: "USDC", issuer: OTHER_ISSUER_ID },
          operationSource: OTHER_ISSUER_ID,
          flags: { authorized: true },
        },
      ],
    });
    expect(accepted.operationTypes).toEqual(["setTrustLineFlags"]);
  });

  it("rejects multi-op setTrustlineFlags when the operation source differs from the issuer (tx source is issuer)", async () => {
    // Operation-level source is the effective source and overrides the
    // transaction source: even though the transaction source IS the issuer,
    // an explicit different operation source must fail issuer equality.
    await expect(
      buildClassicOperationsTransaction({
        network: "quickstart",
        sourceAccount: { kind: "snapshot", accountId: OTHER_ISSUER_ID, sequence: "10" },
        operations: [
          {
            kind: "setTrustLineFlags",
            trustor: TRUSTOR_ID,
            asset: { type: "issued", code: "USDC", issuer: OTHER_ISSUER_ID },
            operationSource: SOURCE_ID,
            flags: { authorized: true },
          },
        ],
      }),
    ).rejects.toThrow(/asset issuer must equal the operation source/);
  });

  it("rejects setTrustlineFlags with trustor equal to the multi-op transaction source", async () => {
    await expect(
      buildClassicOperationsTransaction({
        network: "quickstart",
        sourceAccount: { kind: "snapshot", accountId: TRUSTOR_ID, sequence: "10" },
        operations: [
          {
            kind: "setTrustLineFlags",
            trustor: TRUSTOR_ID,
            asset: { type: "issued", code: "USDC", issuer: ISSUER_ID },
            flags: { authorized: true },
          },
        ],
      }),
    ).rejects.toThrow(/must differ from the operation source/);
  });
});
