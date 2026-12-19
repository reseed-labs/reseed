import { Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it, vi } from "vitest";
import {
  InvalidInputError,
  MainnetRefusedError,
  buildClassicOperationsTransaction,
  buildOfferTransaction,
  type BuildOfferTxInput,
  type OfferOperationInput,
  type SupportedNetwork,
} from "../src/index.js";

// Ephemeral test-only accounts for offline XDR inspection.
const accountId = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const base = {
  network: "testnet",
  sourceAccount: { kind: "snapshot", accountId, sequence: "27" },
} as const;
const pair = {
  selling: { type: "native" }, buying: { type: "issued", code: "TEST", issuer },
  price: { n: 2_147_483_647, d: 13 },
} as const;
const sell = { ...pair, kind: "manageSellOffer", amount: "0.0000001", offerId: "0" } as const;
const buy = { ...pair, kind: "manageBuyOffer", buyAmount: "2.25", offerId: "9223372036854775807" } as const;
const passive = { ...pair, kind: "createPassiveSellOffer", amount: "1" } as const;

function operations(transactionXdr: string) {
  const envelope = xdr.TransactionEnvelope.fromXdr(transactionXdr, "base64");
  if (envelope.type !== "envelopeTypeTx") throw new Error("Expected a classic transaction.");
  expect(envelope.v1.signatures).toHaveLength(0);
  return envelope.v1.tx.operations.map((op) => op.body);
}

describe("unsigned classic offer builders (ADR-0011 D4)", () => {
  it("encodes an exact ID, buy amount, unchanged rational price and operation source", async () => {
    const built = await buildOfferTransaction({ ...base, ...buy, operationSource: issuer });
    expect(built).toMatchObject({
      operationType: buy.kind, operationSourceAccount: issuer,
      transactionSequence: "28", signed: false, submitted: false,
    });
    const [op] = operations(built.transactionXdr);
    if (op?.type !== "manageBuyOffer") throw new Error("Expected a buy offer.");
    expect(op.value.offerId).toBe(9_223_372_036_854_775_807n);
    expect(op.value.buyAmount).toBe(22_500_000n);
    expect(op.value.price).toMatchObject(pair.price);
    expect(op.value.selling.type).toBe("assetTypeNative");
    expect(op.value.buying.type).toBe("assetTypeCreditAlphanum4");
  });

  it("requires batch opt-in and preserves the order of all offer kinds and cancellation", async () => {
    const ops: OfferOperationInput[] = [sell, buy, passive, { ...sell, amount: "0", offerId: "3" }];
    const input = { ...base, operations: ops };
    await expect(buildClassicOperationsTransaction(input)).rejects.toThrow("allowPayments");
    const built = await buildClassicOperationsTransaction({ ...input, allowPayments: true });
    const bodies = operations(built.transactionXdr);
    expect(bodies.map((op) => op.type)).toEqual(ops.map((op) => op.kind));
    expect(bodies[0]?.value).toMatchObject({ offerId: 0n, amount: 1n, price: pair.price });
    expect(bodies[2]?.value).toMatchObject({ amount: 10_000_000n, price: pair.price });
    expect(bodies[2]?.value).not.toHaveProperty("offerId");
    expect(bodies[3]?.value).toMatchObject({ offerId: 3n, amount: 0n });
  });

  it("rejects invalid terms before reading a source sequence", async () => {
    const getAccountSummary = vi.fn(() => Promise.resolve(null));
    const sourceAccount = { kind: "rpc", accountId, rpcClient: { getAccountSummary } } as const;
    for (const bad of [
      { ...sell, offerId: undefined }, { ...sell, offerId: "01" }, { ...sell, offerId: 0 },
      { ...buy, offerId: "9223372036854775808" }, { ...passive, offerId: "1" },
      { ...sell, amount: "0" }, { ...buy, buyAmount: "0.0", offerId: "0" },
      { ...passive, amount: "0" }, { ...sell, amount: "1.00000001" },
      { ...buy, buyAmount: "-1" }, { ...buy, amount: "3" }, { ...sell, buyAmount: "3" },
      { ...buy, buying: pair.selling }, { ...passive, selling: pair.buying },
      { ...buy, operationSource: "bad" }, { ...sell, kind: "other" },
      ...[null, 1, "0.5", { n: 1, d: 0 }, { n: 1.1, d: 2 }, { n: -1, d: 1 },
        { n: 1, d: 2_147_483_648 }].map((price) => ({ ...sell, price })),
    ]) {
      const input = { ...base, sourceAccount, ...bad } as unknown as BuildOfferTxInput;
      await expect(buildOfferTransaction(input)).rejects.toThrow(InvalidInputError);
    }
    for (const op of [sell, buy, passive]) {
      await expect(buildOfferTransaction({ ...op, network: "mainnet" as SupportedNetwork, sourceAccount }))
        .rejects.toThrow(MainnetRefusedError);
    }
    expect(getAccountSummary).not.toHaveBeenCalled();
  });
});
