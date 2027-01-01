import { Asset, Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  RpcRequestError,
  buildClaimableBalanceLedgerKeyBase64,
  decodeClaimableBalanceResultIdHex,
} from "../src/index.js";
import { createRpcClientWithAdapter, type RpcServerAdapter } from "../src/rpc-client.js";

// Test-only ephemeral accounts (never funded or committed).
const ISSUER_ID = Keypair.random().publicKey();
const DEST_A = Keypair.random().publicKey();

const BALANCE_ID_HEX = `00000000${Buffer.alloc(32, 7).toString("hex")}`;

function claimableKey(balanceIdHex = BALANCE_ID_HEX): xdr.LedgerKey {
  return xdr.LedgerKey.fromXdr(buildClaimableBalanceLedgerKeyBase64(balanceIdHex), "base64");
}

function xdrClaimant(destination: string, predicate: xdr.ClaimPredicate): xdr.Claimant {
  return xdr.Claimant.claimantTypeV0(
    new xdr.ClaimantV0({
      destination: Keypair.fromPublicKey(destination).xdrPublicKey(),
      predicate,
    }),
  );
}

function claimableEntryValue(): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.claimableBalance(
    new xdr.ClaimableBalanceEntry({
      balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 7)),
      asset: new Asset("USDC", ISSUER_ID).toXdrObject(),
      amount: 105000000n,
      claimants: [
        xdrClaimant(DEST_A, xdr.ClaimPredicate.claimPredicateUnconditional()),
        xdrClaimant(
          DEST_A,
          xdr.ClaimPredicate.claimPredicateBeforeRelativeTime(60n),
        ),
      ],
      ext: xdr.ClaimableBalanceEntryExt.v0(),
    }),
  );
}

interface FakeClient {
  readonly client: ReturnType<typeof createRpcClientWithAdapter>;
  readonly getLedgerEntries: ReturnType<typeof vi.fn>;
}

function clientWithEntries(
  entries: readonly { key: xdr.LedgerKey; val: xdr.LedgerEntryData }[],
): FakeClient {
  const getLedgerEntries = vi.fn(() =>
    Promise.resolve({
      latestLedger: 120,
      entries: entries.map((entry) => ({ ...entry, lastModifiedLedgerSeq: 119 })),
    }),
  );
  const adapter = { getLedgerEntries } as unknown as RpcServerAdapter;
  return { client: createRpcClientWithAdapter("quickstart", adapter), getLedgerEntries };
}

describe("StellarRpcClient.getClaimableBalanceEntry (ADR-0009 D5)", () => {
  it("requests the canonical LedgerKey.claimableBalance key and decodes present entries", async () => {
    const { client, getLedgerEntries } = clientWithEntries([
      { key: claimableKey(), val: claimableEntryValue() },
    ]);

    const decoded = await client.getClaimableBalanceEntry(BALANCE_ID_HEX);

    expect(getLedgerEntries).toHaveBeenCalledTimes(1);
    const requestedKey = (getLedgerEntries.mock.calls[0]?.[0] as xdr.LedgerKey).toXdr(
      "base64",
    );
    expect(requestedKey).toBe(buildClaimableBalanceLedgerKeyBase64(BALANCE_ID_HEX));
    expect(decoded).toEqual({
      type: "claimableBalance",
      flags: 0,
      balanceIdHex: BALANCE_ID_HEX,
      asset: { type: "issued", code: "USDC", issuer: ISSUER_ID },
      amountStroops: "105000000",
      claimants: [
        { destination: DEST_A, predicate: { type: "unconditional" } },
        { destination: DEST_A, predicate: { type: "beforeRelativeTime", seconds: "60" } },
      ],
    });
    // Core observation compatibility (ADR-0009 D5): same fields the
    // reconciler compares against, and the getClaimableBalance alias agrees.
    expect(await client.getClaimableBalance(BALANCE_ID_HEX)).toEqual(decoded);
  });

  it("normalizes uppercase BalanceIDs for the ledger key", async () => {
    const { client, getLedgerEntries } = clientWithEntries([
      { key: claimableKey(), val: claimableEntryValue() },
    ]);
    await client.getClaimableBalanceEntry(BALANCE_ID_HEX.toUpperCase());
    expect((getLedgerEntries.mock.calls[0]?.[0] as xdr.LedgerKey).toXdr("base64")).toBe(
      buildClaimableBalanceLedgerKeyBase64(BALANCE_ID_HEX),
    );
  });

  it("returns null when the entry is absent", async () => {
    const { client } = clientWithEntries([]);
    await expect(client.getClaimableBalanceEntry(BALANCE_ID_HEX)).resolves.toBeNull();
  });

  it("rejects malformed BalanceIDs before any RPC call without echoing the input", async () => {
    const { client, getLedgerEntries } = clientWithEntries([]);
    const bad = "z".repeat(72);

    let caught: unknown;
    try {
      await client.getClaimableBalanceEntry(bad);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).not.toContain(bad);
    expect(getLedgerEntries).not.toHaveBeenCalled();
  });

  it("throws a typed RpcRequestError for wrong-type entries", async () => {
    const dataVal = xdr.LedgerEntryData.data(
      new xdr.DataEntry({
        accountId: Keypair.fromPublicKey(DEST_A).xdrPublicKey(),
        dataName: "config",
        dataValue: Buffer.from("v"),
        ext: xdr.DataEntryExt.v0(),
      }),
    );
    const { client } = clientWithEntries([{ key: claimableKey(), val: dataVal }]);

    await expect(client.getClaimableBalanceEntry(BALANCE_ID_HEX)).rejects.toThrow(
      RpcRequestError,
    );
  });

  it("refuses mainnet-configured clients at construction", () => {
    expect(() =>
      createRpcClientWithAdapter(
        "mainnet" as never,
        {
          getLedgerEntries: () => Promise.resolve({ latestLedger: 1, entries: [] }),
        } as unknown as RpcServerAdapter,
      ),
    ).toThrow(MainnetRefusedError);
  });
});

describe("decodeClaimableBalanceResultIdHex (ADR-0009 D5 double anchor)", () => {
  function resultXdrWithCreate(balanceBytes: number, succeeded: boolean): string {
    const opResult = xdr.OperationResult.opInner(
      xdr.OperationResultTr.createClaimableBalance(
        xdr.CreateClaimableBalanceResult.createClaimableBalanceSuccess(
          xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, balanceBytes)),
        ),
      ),
    );
    return new xdr.TransactionResult({
      feeCharged: 100n,
      result: succeeded
        ? xdr.TransactionResultResult.txSuccess([opResult])
        : xdr.TransactionResultResult.txFailed([opResult, xdr.OperationResult.opBadAuth()]),
      ext: xdr.TransactionResultExt.v0(),
    }).toXdr("base64");
  }

  it("extracts the result-derived BalanceID from a successful create result", () => {
    expect(decodeClaimableBalanceResultIdHex(resultXdrWithCreate(7, true))).toBe(BALANCE_ID_HEX);
  });

  it("returns undefined for a creation rolled back by a failed transaction", () => {
    expect(decodeClaimableBalanceResultIdHex(resultXdrWithCreate(7, false))).toBeUndefined();
  });

  it("returns undefined for malformed XDR or results without a successful create", () => {
    expect(decodeClaimableBalanceResultIdHex("not-base64-xdr!!!")).toBeUndefined();
    const emptySuccess = new xdr.TransactionResult({
      feeCharged: 100n,
      result: xdr.TransactionResultResult.txSuccess([]),
      ext: xdr.TransactionResultExt.v0(),
    }).toXdr("base64");
    expect(decodeClaimableBalanceResultIdHex(emptySuccess)).toBeUndefined();
  });
});
