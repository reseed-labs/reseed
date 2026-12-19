import { Asset, Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError, RpcRequestError, buildLiquidityPoolLedgerKeyBase64, buildPoolShareTrustlineLedgerKeyBase64,
  decodeLedgerEntryDataBase64, decodeLedgerKeyBase64, deriveLiquidityPoolIdentity,
} from "../src/index.js";
import { createRpcClientWithAdapter, type RpcServerAdapter } from "../src/rpc-client.js";

// Ephemeral test-only accounts and synthetic ledger entries.
const account = Keypair.random();
const issuer = Keypair.random().publicKey();
const native = { type: "native" } as const;
const credit = { type: "issued", code: "TEST", issuer } as const;
const identity = deriveLiquidityPoolIdentity(native, credit);
const id = xdr.PoolId.fromXdrObject(Buffer.from(identity.poolId, "hex"));

function shareEntry(): xdr.LedgerEntryData {
  return xdr.LedgerEntryData.trustline(new xdr.TrustLineEntry({
    accountId: account.xdrPublicKey(), asset: xdr.TrustLineAsset.assetTypePoolShare(id),
    balance: 123456789012345n, limit: 9223372036854775807n, flags: 1, ext: xdr.TrustLineEntryExt.v0(),
  }));
}

function poolEntry(poolId = id): xdr.LedgerEntryData {
  const params = new xdr.LiquidityPoolConstantProductParameters({
    assetA: Asset.native().toXdrObject(), assetB: new Asset("TEST", issuer).toXdrObject(), fee: 30,
  });
  return xdr.LedgerEntryData.liquidityPool(new xdr.LiquidityPoolEntry({
    liquidityPoolId: poolId, body: xdr.LiquidityPoolEntryBody.liquidityPoolConstantProduct(
      new xdr.LiquidityPoolEntryConstantProduct({ params, reserveA: 200n, reserveB: 400n,
        totalPoolShares: 250n, poolSharesTrustLineCount: 2n }),
    ),
  }));
}

describe("liquidity pool identity and ledger entries", () => {
  it("orders assets canonically and rejects identical reserves", () => {
    expect(deriveLiquidityPoolIdentity(credit, native)).toEqual(identity);
    expect(identity).toMatchObject({ assetA: native, assetB: credit, fee: 30 });
    expect(identity.poolId).toMatch(/^[a-f0-9]{64}$/);
    expect(() => deriveLiquidityPoolIdentity(credit, credit)).toThrow(InvalidInputError);
  });

  it("round-trips exact keys and decodes quantities without numeric precision loss", () => {
    expect(decodeLedgerKeyBase64(buildPoolShareTrustlineLedgerKeyBase64(account.publicKey(), identity.poolId.toUpperCase())))
      .toEqual({ type: "poolShareTrustline", accountId: account.publicKey(), poolId: identity.poolId });
    expect(decodeLedgerKeyBase64(buildLiquidityPoolLedgerKeyBase64(identity.poolId)))
      .toEqual({ type: "liquidityPool", poolId: identity.poolId });
    expect(decodeLedgerEntryDataBase64(shareEntry().toXdr("base64"))).toEqual({
      type: "poolShareTrustline", accountId: account.publicKey(), poolId: identity.poolId,
      balanceStroops: "123456789012345", limitStroops: "9223372036854775807", flags: 1,
    });
    expect(decodeLedgerEntryDataBase64(poolEntry().toXdr("base64"))).toEqual({
      type: "liquidityPool", ...identity, reserveAStroops: "200", reserveBStroops: "400",
      totalSharesStroops: "250", trustlineCount: "2",
    });
  });

  it("rejects invalid IDs and mismatched pool parameters", () => {
    for (const invalid of ["", "a".repeat(63), "z".repeat(64), "a".repeat(65)]) {
      expect(() => buildLiquidityPoolLedgerKeyBase64(invalid)).toThrow(InvalidInputError);
      expect(() => buildPoolShareTrustlineLedgerKeyBase64(account.publicKey(), invalid)).toThrow(InvalidInputError);
    }
    expect(() => buildPoolShareTrustlineLedgerKeyBase64("invalid", identity.poolId)).toThrow(InvalidInputError);
    const wrongId = xdr.PoolId.fromXdrObject(Buffer.alloc(32));
    expect(() => decodeLedgerEntryDataBase64(poolEntry(wrongId).toXdr("base64"))).toThrow(InvalidInputError);
  });

  it("reads only the requested keys and verifies returned identities", async () => {
    const keys = [
      xdr.LedgerKey.fromXdr(buildPoolShareTrustlineLedgerKeyBase64(account.publicKey(), identity.poolId), "base64"),
      xdr.LedgerKey.fromXdr(buildLiquidityPoolLedgerKeyBase64(identity.poolId), "base64"),
    ];
    const getLedgerEntries = vi.fn((requested: xdr.LedgerKey) => Promise.resolve({
      latestLedger: 10, entries: [{ key: requested, val: requested.type === "trustline" ? shareEntry() : poolEntry() }],
    }));
    const client = createRpcClientWithAdapter("quickstart", { getLedgerEntries } as unknown as RpcServerAdapter);
    expect((await client.getPoolShareTrustlineEntry(account.publicKey(), identity.poolId))?.poolId).toBe(identity.poolId);
    expect((await client.getLiquidityPoolEntry(identity.poolId))?.poolId).toBe(identity.poolId);
    expect(getLedgerEntries.mock.calls.map(([requested]) => requested.toXdr("base64")))
      .toEqual(keys.map((key) => key.toXdr("base64")));
    await expect(client.getPoolShareTrustlineEntry(Keypair.random().publicKey(), identity.poolId)).rejects.toThrow(RpcRequestError);
  });
});
