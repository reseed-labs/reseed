import { Asset, Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  InvalidInputError,
  UnsupportedLedgerEntryError,
  buildAccountLedgerKeyBase64,
  buildOfferLedgerKeyBase64,
  decodeAccountEntryBase64,
  decodeLedgerEntryDataBase64,
  decodeLedgerKeyBase64,
  decodeOfferEntryBase64,
  decodeOfferResultBase64,
} from "../src/index.js";

// Ephemeral test-only keys. These XDR fixtures are synthetic, never submitted.
const seller = Keypair.random();
const issuer = Keypair.random();
const sellerId = seller.publicKey();
const largeId = 9_007_199_254_740_993n;
const maxId = 9_223_372_036_854_775_807n;

function entry(offerId = largeId, amount = maxId, n = 7, d = 13): xdr.OfferEntry {
  return new xdr.OfferEntry({
    sellerId: seller.xdrPublicKey(), offerId,
    selling: Asset.native().toXdrObject(),
    buying: new Asset("CREDIT12", issuer.publicKey()).toXdrObject(),
    amount, price: new xdr.Price({ n, d }), flags: 1, ext: xdr.OfferEntryExt.v0(),
  });
}

describe("exact offer ledger identity (ADR-0011 D4)", () => {
  it.each([1n, largeId, maxId])("round-trips seller and int64 ID %s", (offerId) => {
    const key = buildOfferLedgerKeyBase64(sellerId, String(offerId));
    expect(key).toBe(xdr.LedgerKey.offer(new xdr.LedgerKeyOffer({
      sellerId: seller.xdrPublicKey(), offerId,
    })).toXdr("base64"));
    expect(decodeLedgerKeyBase64(key)).toEqual({ type: "offer", sellerId, offerId: String(offerId) });
  });

  it.each(["", "0", "-1", "01", "1.0", "+1", " 1", "1\n", "1e2", String(maxId + 1n)])(
    "rejects invalid standing offer ID %j",
    (id) => { expect(() => buildOfferLedgerKeyBase64(sellerId, id)).toThrow(InvalidInputError); },
  );

  it("validates both key components at runtime", () => {
    expect(() => buildOfferLedgerKeyBase64("invalid", "1")).toThrow(InvalidInputError);
    expect(() => buildOfferLedgerKeyBase64(sellerId, 1 as unknown as string)).toThrow(InvalidInputError);
    for (const offerId of [0n, -1n]) {
      const key = xdr.LedgerKey.offer(new xdr.LedgerKeyOffer({
        sellerId: seller.xdrPublicKey(), offerId,
      })).toXdr("base64");
      expect(() => decodeLedgerKeyBase64(key)).toThrow(InvalidInputError);
    }
  });

  it("preserves exact sell-side quantities, rational price, assets and flags", () => {
    const data = xdr.LedgerEntryData.offer(entry()).toXdr("base64");
    const offer = decodeOfferEntryBase64(data);
    expect(offer).toEqual({
      type: "offer", sellerId, offerId: String(largeId), amountStroops: String(maxId),
      selling: { type: "native" },
      buying: { type: "issued", code: "CREDIT12", issuer: issuer.publicKey() },
      price: { n: 7, d: 13 }, flags: 1,
    });
    expect(decodeLedgerEntryDataBase64(data)).toEqual(offer);
    expect(() => decodeAccountEntryBase64(data)).toThrow(UnsupportedLedgerEntryError);
    expect(() => decodeOfferEntryBase64(data + "\n")).toThrow(InvalidInputError);
    expect(() => decodeOfferEntryBase64(buildAccountLedgerKeyBase64(sellerId))).toThrow(InvalidInputError);
  });

  it("refuses a different valid ledger entry type", () => {
    const data = xdr.LedgerEntryData.data(new xdr.DataEntry({
      accountId: seller.xdrPublicKey(), dataName: "test", dataValue: Buffer.alloc(1),
      ext: xdr.DataEntryExt.v0(),
    })).toXdr("base64");
    expect(() => decodeOfferEntryBase64(data)).toThrow(UnsupportedLedgerEntryError);
  });

  it("rejects invalid standing IDs, amounts and price components", () => {
    for (const offer of [entry(0n), entry(-1n), entry(2n, 0n), entry(2n, -1n),
      entry(2n, 1n, -1), entry(2n, 1n, 1, 0)]) {
      expect(() => decodeLedgerEntryDataBase64(xdr.LedgerEntryData.offer(offer).toXdr("base64")))
        .toThrow(InvalidInputError);
    }
  });
});

function result(ops: xdr.OperationResult[], failed = false): string {
  return new xdr.TransactionResult({
    feeCharged: 100n,
    result: failed ? xdr.TransactionResultResult.txFailed(ops) : xdr.TransactionResultResult.txSuccess(ops),
    ext: xdr.TransactionResultExt.v0(),
  }).toXdr("base64");
}

function success(offer: xdr.ManageOfferSuccessResultOffer): xdr.ManageOfferSuccessResult {
  return new xdr.ManageOfferSuccessResult({ offersClaimed: [], offer });
}

describe("offer evidence from TransactionResult XDR", () => {
  const created = success(xdr.ManageOfferSuccessResultOffer.manageOfferCreated(entry()));
  const updated = success(xdr.ManageOfferSuccessResultOffer.manageOfferUpdated(entry(42n)));
  const deleted = success(xdr.ManageOfferSuccessResultOffer.manageOfferDeleted());
  const sell = xdr.OperationResult.opInner(xdr.OperationResultTr.manageSellOffer(
    xdr.ManageSellOfferResult.manageSellOfferSuccess(created),
  ));
  const buy = xdr.OperationResult.opInner(xdr.OperationResultTr.manageBuyOffer(
    xdr.ManageBuyOfferResult.manageBuyOfferSuccess(updated),
  ));
  const passive = xdr.OperationResult.opInner(xdr.OperationResultTr.createPassiveSellOffer(
    xdr.ManageSellOfferResult.manageSellOfferSuccess(created),
  ));
  const failure = xdr.OperationResult.opInner(xdr.OperationResultTr.manageSellOffer(
    xdr.ManageSellOfferResult.manageSellOfferUnderfunded(),
  ));

  // A passive creation can return a managed sell arm. Keep the wire
  // discriminant even on a passive entry and check signed intent separately.
  it("preserves the result arm and passive flag at the requested index", () => {
    const encoded = result([sell, buy, passive]);
    const offer = decodeOfferEntryBase64(xdr.LedgerEntryData.offer(entry()).toXdr("base64"));
    expect(decodeOfferResultBase64(encoded, 0)).toEqual({ operationType: "manageSellOffer", effect: "created", offer });
    expect(decodeOfferResultBase64(encoded, 1)).toEqual({
      operationType: "manageBuyOffer", effect: "updated", offer: { ...offer, offerId: "42" },
    });
    expect(decodeOfferResultBase64(encoded, 2)).toEqual({ operationType: "createPassiveSellOffer", effect: "created", offer });
  });

  it("distinguishes success without a remaining offer from a failed transaction", () => {
    const gone = xdr.OperationResult.opInner(xdr.OperationResultTr.manageBuyOffer(
      xdr.ManageBuyOfferResult.manageBuyOfferSuccess(deleted),
    ));
    expect(decodeOfferResultBase64(result([gone]), 0)).toEqual({ operationType: "manageBuyOffer", effect: "deleted" });
    expect(() => decodeOfferResultBase64(result([sell, failure], true), 0)).toThrow(InvalidInputError);
  });

  it("refuses a result that claims to have created an invalid ID", () => {
    const invalid = success(xdr.ManageOfferSuccessResultOffer.manageOfferCreated(entry(0n)));
    const op = xdr.OperationResult.opInner(xdr.OperationResultTr.manageSellOffer(
      xdr.ManageSellOfferResult.manageSellOfferSuccess(invalid),
    ));
    expect(() => decodeOfferResultBase64(result([op]), 0)).toThrow(InvalidInputError);
  });

  it("never falls through to an adjacent offer or accepts unusable evidence", () => {
    const payment = xdr.OperationResult.opInner(xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess()));
    const encoded = result([payment, sell]);
    for (const index of [-1, 0, 0.5, 2, Number.NaN]) {
      expect(() => decodeOfferResultBase64(encoded, index)).toThrow(InvalidInputError);
    }
    for (const bad of ["!", "AQID", encoded + "\n", result([failure]), result([])]) {
      expect(() => decodeOfferResultBase64(bad, 0)).toThrow(InvalidInputError);
    }
  });
});
