import { Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  RpcRequestError,
  buildDataLedgerKeyBase64,
} from "../src/index.js";
import { createRpcClientWithAdapter, type RpcServerAdapter } from "../src/rpc-client.js";

// Test-only ephemeral account (never funded or committed).
const ACCOUNT_ID = Keypair.random().publicKey();

function dataKey(name: string): xdr.LedgerKey {
  return xdr.LedgerKey.fromXdr(buildDataLedgerKeyBase64(ACCOUNT_ID, name), "base64");
}

function dataEntryValue(
  name: string,
  value: Uint8Array,
): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.data(
    new xdr.DataEntry({
      accountId: Keypair.fromPublicKey(ACCOUNT_ID).xdrPublicKey(),
      dataName: name,
      dataValue: Buffer.from(value),
      ext: xdr.DataEntryExt.v0(),
    }),
  );
}

interface FakeClient {
  readonly client: ReturnType<typeof createRpcClientWithAdapter>;
  readonly getLedgerEntries: ReturnType<typeof vi.fn>;
}

function clientWithEntries(entries: readonly { key: xdr.LedgerKey; val: xdr.LedgerEntryData }[]): FakeClient {
  const getLedgerEntries = vi.fn(() =>
    Promise.resolve({
      latestLedger: 120,
      entries: entries.map((entry) => ({ ...entry, lastModifiedLedgerSeq: 119 })),
    }),
  );
  const adapter = { getLedgerEntries } as unknown as RpcServerAdapter;
  return { client: createRpcClientWithAdapter("quickstart", adapter), getLedgerEntries };
}

describe("StellarRpcClient.getDataEntry (ADR-0008 D2/D5)", () => {
  it("requests the canonical LedgerKey.data key and decodes present entries", async () => {
    const { client, getLedgerEntries } = clientWithEntries([
      {
        key: dataKey("config"),
        val: dataEntryValue("config", Buffer.from("héllo", "utf8")),
      },
    ]);

    const decoded = await client.getDataEntry(ACCOUNT_ID, "config");

    expect(getLedgerEntries).toHaveBeenCalledTimes(1);
    const requestedKey = (getLedgerEntries.mock.calls[0]?.[0] as xdr.LedgerKey).toXdr(
      "base64",
    );
    expect(requestedKey).toBe(buildDataLedgerKeyBase64(ACCOUNT_ID, "config"));
    expect(decoded).toEqual({
      type: "data",
      accountId: ACCOUNT_ID,
      name: "config",
      valueBase64: Buffer.from("héllo", "utf8").toString("base64"),
      valueUtf8: "héllo",
    });
    // Core observation shape (ADR-0008 D5): accountId/name/valueBase64 fields.
    expect(decoded).toMatchObject({
      accountId: ACCOUNT_ID,
      name: "config",
      valueBase64: Buffer.from("héllo", "utf8").toString("base64"),
    });
  });

  it("decodes binary values without valueUtf8", async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
    const { client } = clientWithEntries([
      { key: dataKey("blob"), val: dataEntryValue("blob", bytes) },
    ]);

    const decoded = await client.getDataEntry(ACCOUNT_ID, "blob");
    expect(decoded?.valueBase64).toBe(Buffer.from(bytes).toString("base64"));
    expect(decoded?.valueUtf8).toBeUndefined();
  });

  it("returns null when the entry is absent", async () => {
    const { client } = clientWithEntries([]);
    await expect(client.getDataEntry(ACCOUNT_ID, "missing")).resolves.toBeNull();
  });

  it("rejects invalid accounts and overlong names before any RPC call", async () => {
    const { client, getLedgerEntries } = clientWithEntries([]);

    await expect(client.getDataEntry("not-a-key", "config")).rejects.toThrow(
      InvalidInputError,
    );
    await expect(client.getDataEntry(ACCOUNT_ID, "a".repeat(65))).rejects.toThrow(
      InvalidInputError,
    );
    // 33 × "é" is 66 UTF-8 bytes: rejected by bytes, not characters.
    await expect(client.getDataEntry(ACCOUNT_ID, "é".repeat(33))).rejects.toThrow(
      InvalidInputError,
    );
    expect(getLedgerEntries).not.toHaveBeenCalled();
  });

  it("throws a typed RpcRequestError for wrong-type entries", async () => {
    const accountVal = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: Keypair.fromPublicKey(ACCOUNT_ID).xdrPublicKey(),
        balance: 100000000000n,
        seqNum: 42n,
        numSubEntries: 0,
        inflationDest: null,
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    );
    const { client } = clientWithEntries([{ key: dataKey("config"), val: accountVal }]);

    await expect(client.getDataEntry(ACCOUNT_ID, "config")).rejects.toThrow(RpcRequestError);
  });

  it("refuses mainnet-configured clients at construction", () => {
    expect(() =>
      createRpcClientWithAdapter(
        "mainnet" as never,
        { getLedgerEntries: () => Promise.resolve({ latestLedger: 1, entries: [] }) } as unknown as RpcServerAdapter,
      ),
    ).toThrow(MainnetRefusedError);
  });
});
