import { Account, Asset, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { bindHistoricalOfferIdentity, bindOfferEvidence, getExpectedPassphrase, InvalidInputError, type OfferEvidenceInput } from "../src/index.js";

// Ephemeral test-only keys. No transactions are submitted.
const seller = Keypair.random();
const issuer = Keypair.random().publicKey();
const buying = new Asset("TEST", issuer);

function fixture(passive = false): OfferEvidenceInput {
  const transaction = new TransactionBuilder(new Account(seller.publicKey(), "1"), {
    fee: "100", networkPassphrase: getExpectedPassphrase("testnet"),
  }).addOperation(passive
    ? Operation.createPassiveSellOffer({ selling: Asset.native(), buying, amount: "1", price: "2" })
    : Operation.manageSellOffer({ selling: Asset.native(), buying, amount: "1", price: "2", offerId: "0" }))
    .setTimeout(0).build();
  transaction.sign(seller);
  const entry = new xdr.OfferEntry({
    sellerId: seller.xdrPublicKey(), offerId: 42n, selling: Asset.native().toXdrObject(),
    buying: buying.toXdrObject(), amount: 10_000_000n,
    price: new xdr.Price({ n: 2, d: 1 }), flags: passive ? 1 : 0, ext: xdr.OfferEntryExt.v0(),
  });
  const success = new xdr.ManageOfferSuccessResult({
    offersClaimed: [], offer: xdr.ManageOfferSuccessResultOffer.manageOfferCreated(entry),
  });
  const op = xdr.OperationResult.opInner(xdr.OperationResultTr.manageSellOffer(
    xdr.ManageSellOfferResult.manageSellOfferSuccess(success),
  ));
  const resultXdr = new xdr.TransactionResult({
    feeCharged: 100n, result: xdr.TransactionResultResult.txSuccess([op]), ext: xdr.TransactionResultExt.v0(),
  }).toXdr("base64");
  const txHash = Buffer.from(transaction.hash()).toString("hex");
  return {
    network: "testnet", expectedTxHash: txHash, expectedSeller: seller.publicKey(),
    expectedOperation: passive ? "createPassiveSellOffer" : "manageSellOffer",
    expectedOfferId: "0", operationIndex: 0,
    terms: { selling: { type: "native" }, buying: { type: "issued", code: "TEST", issuer },
      amount: "1", price: { numerator: "2", denominator: "1" } },
    observation: { txHash, getStatus: "SUCCESS", envelopeXdr: transaction.toXdr(), resultXdr },
  };
}

describe("offer evidence binding", () => {
  it.each([false, true])("binds historical identity without trusting declared terms, passive=%s", (passive) => {
    const input = fixture(passive);
    expect(bindHistoricalOfferIdentity(input)).toMatchObject({
      effect: "created", offer: { sellerId: seller.publicKey(), offerId: "42" },
    });
    for (const bad of [
      { ...input, expectedSeller: issuer },
      { ...input, expectedTxHash: "0".repeat(64) },
      { ...input, observation: { ...input.observation, getStatus: "FAILED" } },
      { ...input, observation: { ...input.observation, resultXdr: "AQID" } },
    ]) expect(() => bindHistoricalOfferIdentity(bad)).toThrow(InvalidInputError);
  });

  it.each([false, true])("binds a signed offer and matching result, passive=%s", (passive) => {
    expect(bindOfferEvidence(fixture(passive))).toMatchObject({
      operationType: "manageSellOffer", effect: "created",
      offer: { sellerId: seller.publicKey(), offerId: "42" },
    });
  });

  it("rejects mismatched hashes, sellers, operation IDs, networks and statuses", () => {
    const input = fixture();
    const otherHash = "0".repeat(64);
    for (const bad of [
      { ...input, expectedTxHash: otherHash },
      { ...input, expectedTxHash: otherHash, observation: { ...input.observation, txHash: otherHash } },
      { ...input, expectedSeller: issuer }, { ...input, expectedOfferId: "42" },
      { ...input, operationIndex: 1 }, { ...input, operationIndex: -1 },
      { ...input, network: "futurenet" as const },
      { ...input, terms: { ...input.terms, amount: "2" } },
      { ...input, terms: { ...input.terms, price: { numerator: "1", denominator: "2" } } },
      { ...input, terms: { ...input.terms, buying: { type: "native" as const } } },
      { ...input, observation: { ...input.observation, getStatus: "FAILED" } },
      { ...input, observation: { ...input.observation, resultXdr: "AQID" } },
    ]) {
      expect(() => bindOfferEvidence(bad)).toThrow(InvalidInputError);
    }
  });
});
