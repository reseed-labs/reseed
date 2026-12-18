import { Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { InvalidInputError } from "./errors.js";
import { parseStellarAmountString } from "./transactions.js";
import {
  assertNotMainnetPassphrase,
  getExpectedPassphrase,
  type SupportedNetwork,
} from "./networks.js";
import {
  assertCanonicalBase64,
  assertValidPublicKey,
  decodeOfferResultBase64,
  decodeClassicAssetXdr,
  type ClassicAssetRef,
  type DecodedOfferResult,
} from "./xdr.js";

export interface OfferEvidenceInput {
  readonly network: SupportedNetwork;
  /** Hash of the prepared transaction recorded for this intent. */
  readonly expectedTxHash: string;
  readonly expectedSeller: string;
  readonly expectedOperation: "manageBuyOffer" | "manageSellOffer" | "createPassiveSellOffer";
  /** Zero for creation, otherwise the explicitly recorded standing ID. */
  readonly expectedOfferId: string;
  readonly terms: {
    readonly selling: ClassicAssetRef;
    readonly buying: ClassicAssetRef;
    readonly amount: string;
    readonly price: { readonly numerator: string; readonly denominator: string };
  };
  readonly operationIndex: number;
  /** A single successful getTransaction response for the recorded hash. */
  readonly observation: {
    readonly txHash: string;
    readonly getStatus: string;
    readonly envelopeXdr: string;
    readonly resultXdr: string;
  };
}

/** Bind a historical offer result to its recorded seller and transaction hash.
 * This proves identity only. It does not establish current standing terms.
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 */
export function bindHistoricalOfferIdentity(input: {
  readonly network: SupportedNetwork;
  readonly expectedTxHash: string;
  readonly expectedSeller: string;
  readonly expectedOperation: OfferEvidenceInput["expectedOperation"];
  readonly observation: OfferEvidenceInput["observation"];
}): DecodedOfferResult {
  const passphrase = getExpectedPassphrase(input.network);
  assertNotMainnetPassphrase(passphrase);
  assertValidPublicKey(input.expectedSeller, "Expected offer seller");
  if (!/^[0-9a-f]{64}$/.test(input.expectedTxHash) ||
      input.observation.txHash !== input.expectedTxHash || input.observation.getStatus !== "SUCCESS") {
    throw new InvalidInputError("Historical offer transaction does not match.");
  }
  const envelope = assertCanonicalBase64(input.observation.envelopeXdr, "TransactionEnvelope");
  let transaction: ReturnType<typeof TransactionBuilder.fromXdr>;
  try {
    transaction = TransactionBuilder.fromXdr(envelope, passphrase);
  } catch {
    throw new InvalidInputError("Invalid historical offer envelope.");
  }
  if (!(transaction instanceof Transaction) || transaction.signatures.length === 0 ||
      Buffer.from(transaction.hash()).toString("hex") !== input.expectedTxHash ||
      transaction.operations.length !== 1) {
    throw new InvalidInputError("Historical offer envelope does not match.");
  }
  const operation = transaction.operations[0];
  if (operation === undefined || operation.type !== input.expectedOperation ||
      (operation.source ?? transaction.source) !== input.expectedSeller) {
    throw new InvalidInputError("Historical offer source or operation does not match.");
  }
  const result = decodeOfferResultBase64(input.observation.resultXdr, 0);
  if ((result.operationType !== input.expectedOperation &&
      !(input.expectedOperation === "createPassiveSellOffer" && result.operationType === "manageSellOffer")) ||
      (result.effect !== "deleted" && result.offer.sellerId !== input.expectedSeller)) {
    throw new InvalidInputError("Historical offer result does not match.");
  }
  const requestedId = operation.type === "manageBuyOffer" || operation.type === "manageSellOffer"
    ? operation.offerId : "0";
  if ((result.effect === "created" && requestedId !== "0") ||
      (result.effect === "updated" && (requestedId === "0" || result.offer.offerId !== requestedId)) ||
      (operation.type === "createPassiveSellOffer" && result.effect !== "deleted" && (result.offer.flags & 1) === 0)) {
    throw new InvalidInputError("Historical offer effect does not match.");
  }
  if (result.effect === "updated" &&
      (operation.type === "manageBuyOffer" || operation.type === "manageSellOffer") &&
      operation.offerId !== result.offer.offerId) {
    throw new InvalidInputError("Historical offer target does not match.");
  }
  return result;
}

/**
 * Bind a successful RPC result to a recorded transaction and offer intent.
 * The caller must obtain the observation from its trusted Stellar RPC client.
 * A deleted effect has no ID and can also represent an immediate fill.
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 */
export function bindOfferEvidence(input: OfferEvidenceInput): DecodedOfferResult {
  const passphrase = getExpectedPassphrase(input.network);
  assertNotMainnetPassphrase(passphrase);
  assertValidPublicKey(input.expectedSeller, "Expected offer seller");
  const { observation } = input;
  if (
    !/^[0-9a-f]{64}$/.test(input.expectedTxHash) ||
    observation.txHash !== input.expectedTxHash ||
    observation.getStatus !== "SUCCESS" ||
    !Number.isSafeInteger(input.operationIndex) || input.operationIndex < 0 ||
    !/^(?:0|[1-9][0-9]{0,18})$/.test(input.expectedOfferId) ||
    BigInt(input.expectedOfferId) > 9_223_372_036_854_775_807n ||
    (input.expectedOperation === "createPassiveSellOffer" && input.expectedOfferId !== "0")
  ) {
    throw new InvalidInputError("Offer evidence does not match the recorded intent.");
  }
  const envelope = assertCanonicalBase64(observation.envelopeXdr, "TransactionEnvelope");
  let transaction: ReturnType<typeof TransactionBuilder.fromXdr>;
  try {
    transaction = TransactionBuilder.fromXdr(envelope, passphrase);
  } catch {
    throw new InvalidInputError("Invalid offer transaction envelope.");
  }
  if (!(transaction instanceof Transaction) || transaction.signatures.length === 0 ||
      Buffer.from(transaction.hash()).toString("hex") !== input.expectedTxHash) {
    throw new InvalidInputError("Offer transaction hash or signature presence does not match.");
  }
  const operation = transaction.operations[input.operationIndex];
  if (operation === undefined || operation.type !== input.expectedOperation ||
      (operation.source ?? transaction.source) !== input.expectedSeller) {
    throw new InvalidInputError("Offer operation or seller does not match the recorded intent.");
  }
  if (operation.type === "manageBuyOffer" || operation.type === "manageSellOffer") {
    if (operation.offerId !== input.expectedOfferId) {
      throw new InvalidInputError("Offer ID does not match the recorded intent.");
    }
  }
  const envelopeXdr = transaction.toEnvelope();
  if (envelopeXdr.type !== "envelopeTypeTx") throw new InvalidInputError("Expected a classic transaction.");
  const body = envelopeXdr.v1.tx.operations[input.operationIndex]?.body;
  if (body === undefined || (body.type !== "manageBuyOffer" && body.type !== "manageSellOffer" &&
      body.type !== "createPassiveSellOffer")) {
    throw new InvalidInputError("Expected an offer operation.");
  }
  const terms = body.value;
  const sameAsset = (actual: ClassicAssetRef, expected: ClassicAssetRef): boolean =>
    actual.type === "native" ? expected.type === "native" :
      expected.type === "issued" && actual.code === expected.code && actual.issuer === expected.issuer;
  const amountText = parseStellarAmountString(input.terms.amount, { allowZero: true, label: "Offer amount" });
  const [whole = "0", fraction = ""] = amountText.split(".");
  const amount = BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
  const { numerator, denominator } = input.terms.price;
  if (!/^[1-9][0-9]{0,9}$/.test(numerator) || !/^[1-9][0-9]{0,9}$/.test(denominator) ||
      BigInt(numerator) > 2_147_483_647n || BigInt(denominator) > 2_147_483_647n ||
      !sameAsset(decodeClassicAssetXdr(terms.selling), input.terms.selling) ||
      !sameAsset(decodeClassicAssetXdr(terms.buying), input.terms.buying) ||
      (body.type === "manageBuyOffer" ? body.value.buyAmount : body.value.amount) !== amount ||
      BigInt(terms.price.n) * BigInt(denominator) !== BigInt(terms.price.d) * BigInt(numerator)) {
    throw new InvalidInputError("Offer terms do not match the recorded intent.");
  }
  const result = decodeOfferResultBase64(observation.resultXdr, input.operationIndex);
  const matchingArm = result.operationType === input.expectedOperation ||
    (input.expectedOperation === "createPassiveSellOffer" && result.operationType === "manageSellOffer");
  const matchingEffect = result.effect === "deleted" ||
    (input.expectedOfferId === "0" ? result.effect === "created" : result.effect === "updated");
  if (!matchingArm || !matchingEffect || (result.effect !== "deleted" && (
    result.offer.sellerId !== input.expectedSeller ||
    (input.expectedOfferId !== "0" && result.offer.offerId !== input.expectedOfferId) ||
    (input.expectedOperation === "createPassiveSellOffer" && (result.offer.flags & 1) === 0)
  ))) {
    throw new InvalidInputError("Offer result does not match the recorded intent.");
  }
  return result;
}
