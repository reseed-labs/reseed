import { StrKey, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { InvalidInputError } from "./errors.js";
import { getExpectedPassphrase, type SupportedNetwork } from "./networks.js";
import { assertCanonicalBase64 } from "./xdr.js";
import { buildSponsoredTransaction, type SponsoredEntryOperation } from "./transactions.js";

/** Verify the exact atomic sponsorship window returned by Stellar RPC.
 * https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 */
export async function verifySponsorshipEvidence(input: {
  readonly network: SupportedNetwork;
  readonly sponsor: string;
  readonly beneficiary: string;
  readonly operation: SponsoredEntryOperation;
  readonly txHash: string;
  readonly observation: { readonly txHash: string; readonly getStatus: string;
    readonly envelopeXdr: string; readonly resultXdr: string };
}): Promise<void> {
  const fail = (): never => { throw new InvalidInputError("Sponsorship evidence does not match the declared window."); };
  if (!/^[0-9a-f]{64}$/.test(input.txHash) || input.observation.txHash !== input.txHash ||
      input.observation.getStatus !== "SUCCESS") return fail();
  let tx: ReturnType<typeof TransactionBuilder.fromXdr>;
  let result: xdr.TransactionResult;
  try {
    tx = TransactionBuilder.fromXdr(assertCanonicalBase64(input.observation.envelopeXdr, "TransactionEnvelope"), getExpectedPassphrase(input.network));
    result = xdr.TransactionResult.fromXdr(assertCanonicalBase64(input.observation.resultXdr, "TransactionResult"), "base64");
  } catch { return fail(); }
  if (!(tx instanceof Transaction) || tx.source !== input.sponsor || tx.signatures.length === 0 ||
      Buffer.from(tx.hash()).toString("hex") !== input.txHash || tx.operations.length !== 3 ||
      result.result.type !== "txSuccess" || result.result.results.length !== 3) return fail();
  const expectedTypes = ["beginSponsoringFutureReserves", input.operation.kind, "endSponsoringFutureReserves"];
  if (result.result.results.some((outcome, index) => outcome.type !== "opInner" ||
      outcome.value.type !== expectedTypes[index] || !outcome.value.value.type.endsWith("Success"))) return fail();
  const expected = await buildSponsoredTransaction({ network: input.network,
    sourceAccount: { kind: "snapshot", accountId: input.sponsor, sequence: (BigInt(tx.sequence) - 1n).toString() },
    sponsoredAccount: input.beneficiary, operation: input.operation, allowPayments: true });
  const expectedTx = TransactionBuilder.fromXdr(expected.transactionXdr, getExpectedPassphrase(input.network));
  if (!(expectedTx instanceof Transaction)) return fail();
  const actualEnvelope = tx.toEnvelope();
  const expectedEnvelope = expectedTx.toEnvelope();
  if (actualEnvelope.type !== "envelopeTypeTx" || expectedEnvelope.type !== "envelopeTypeTx") return fail();
  const actualOps = actualEnvelope.v1.tx.operations;
  const expectedOps = expectedEnvelope.v1.tx.operations;
  if (actualOps.some((op, index) => !Buffer.from(op.toXdr()).equals(Buffer.from(expectedOps[index]?.toXdr() ?? [])))) return fail();
}

/** Compare a proposed signer with decoded ledger signers before adding a reserve entry. */
export function hasExistingSponsoredSigner(
  signers: readonly import("./xdr.js").DecodedAccountSigner[],
  proposed: import("./transactions.js").SetOptionsSignerInput,
): boolean {
  const key = proposed.type === "ed25519PublicKey" ? proposed.publicKey :
    proposed.type === "sha256Hash" ? StrKey.encodeSha256Hash(Buffer.from(proposed.hashHex, "hex")) :
    proposed.type === "preAuthTx" ? StrKey.encodePreAuthTx(Buffer.from(proposed.hashHex, "hex")) :
    proposed.payloadStrKey;
  const type = proposed.type === "ed25519PublicKey" ? "ed25519" :
    proposed.type === "signedPayload" ? "signedPayload" : proposed.type;
  return signers.some((signer) => signer.type === type && signer.key === key);
}

/** Verify a successful revoke against the exact historical target.
 * https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#revoke-sponsorship
 */
export async function verifySponsorshipRevocationEvidence(input: {
  readonly network: SupportedNetwork;
  readonly sponsor: string;
  readonly target: import("./transactions.js").SponsorshipTarget;
  readonly txHash: string;
  readonly observation: { readonly txHash: string; readonly getStatus: string;
    readonly envelopeXdr: string; readonly resultXdr: string };
}): Promise<void> {
  const fail = (): never => { throw new InvalidInputError("Revocation evidence does not match the declared target."); };
  if (!/^[0-9a-f]{64}$/.test(input.txHash) || input.observation.txHash !== input.txHash ||
      input.observation.getStatus !== "SUCCESS") return fail();
  let tx: ReturnType<typeof TransactionBuilder.fromXdr>;
  let result: xdr.TransactionResult;
  try {
    tx = TransactionBuilder.fromXdr(assertCanonicalBase64(input.observation.envelopeXdr, "TransactionEnvelope"), getExpectedPassphrase(input.network));
    result = xdr.TransactionResult.fromXdr(assertCanonicalBase64(input.observation.resultXdr, "TransactionResult"), "base64");
  } catch { return fail(); }
  if (!(tx instanceof Transaction) || tx.source !== input.sponsor || tx.signatures.length === 0 ||
      Buffer.from(tx.hash()).toString("hex") !== input.txHash || tx.operations.length !== 1 ||
      result.result.type !== "txSuccess" || result.result.results.length !== 1) return fail();
  const outcome = result.result.results[0];
  if (outcome?.type !== "opInner" || outcome.value.type !== "revokeSponsorship" ||
      outcome.value.value.type !== "revokeSponsorshipSuccess") return fail();
  const { buildRevokeSponsorshipTransaction } = await import("./transactions.js");
  const expected = await buildRevokeSponsorshipTransaction({ network: input.network,
    sourceAccount: { kind: "snapshot", accountId: input.sponsor, sequence: (BigInt(tx.sequence) - 1n).toString() },
    target: input.target, allowPayments: true });
  const expectedTx = TransactionBuilder.fromXdr(expected.transactionXdr, getExpectedPassphrase(input.network));
  if (!(expectedTx instanceof Transaction)) return fail();
  const actualEnvelope = tx.toEnvelope();
  const expectedEnvelope = expectedTx.toEnvelope();
  if (actualEnvelope.type !== "envelopeTypeTx" || expectedEnvelope.type !== "envelopeTypeTx") return fail();
  const actual = actualEnvelope.v1.tx.operations[0];
  const expectedOp = expectedEnvelope.v1.tx.operations[0];
  if (actual === undefined || expectedOp === undefined ||
      !Buffer.from(actual.toXdr()).equals(Buffer.from(expectedOp.toXdr()))) return fail();
}
