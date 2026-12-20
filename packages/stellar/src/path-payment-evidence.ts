import { Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { InvalidInputError } from "./errors.js";
import { getExpectedPassphrase } from "./networks.js";
import type { TransactionObservationResult } from "./signing.js";
import {
  buildPathPaymentStrictReceiveTransaction,
  buildPathPaymentStrictSendTransaction,
  type BuildPathPaymentStrictReceiveTxInput,
  type BuildPathPaymentStrictSendTxInput,
} from "./transactions.js";
import { assertCanonicalBase64 } from "./xdr.js";

/**
 * Bind a single classic path operation to the transaction and delivery in RPC.
 * https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 * https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations
 */
export async function verifyPathPaymentEvidence(input: {
  readonly request: BuildPathPaymentStrictSendTxInput | BuildPathPaymentStrictReceiveTxInput;
  readonly txHash: string;
  readonly sequence: string;
  readonly observation: TransactionObservationResult;
}): Promise<void> {
  const { request, observation, txHash } = input;
  const fail = (): never => { throw new InvalidInputError("Path payment settlement evidence does not match the declared operation."); };
  const passphrase = getExpectedPassphrase(request.network);
  if (request.sourceAccount.kind !== "snapshot" || observation.network !== request.network ||
      observation.feeBump === true || observation.ambiguous || observation.outcome !== "success" || observation.getStatus !== "SUCCESS" ||
      observation.resultCode !== "txSuccess" || observation.txHash !== txHash ||
      observation.envelopeXdr === undefined || observation.resultXdr === undefined) return fail();
  try {
    const tx = TransactionBuilder.fromXdr(assertCanonicalBase64(observation.envelopeXdr, "TransactionEnvelope"), passphrase);
    const result = xdr.TransactionResult.fromXdr(assertCanonicalBase64(observation.resultXdr, "TransactionResult"), "base64");
    if (!(tx instanceof Transaction) || tx.signatures.length === 0 || tx.source !== request.sourceAccount.accountId ||
        Buffer.from(tx.hash()).toString("hex") !== txHash || tx.sequence !== input.sequence ||
        result.result.type !== "txSuccess" || result.result.results.length !== 1) return fail();
    const expected = "sendAmount" in request
      ? await buildPathPaymentStrictSendTransaction(request)
      : await buildPathPaymentStrictReceiveTransaction(request);
    const reference = TransactionBuilder.fromXdr(expected.transactionXdr, passphrase);
    if (!(reference instanceof Transaction) || reference.sequence !== input.sequence) return fail();
    const actual = tx.toEnvelope(), intended = reference.toEnvelope();
    if (actual.type !== "envelopeTypeTx" || intended.type !== "envelopeTypeTx" ||
        actual.v1.tx.operations.length !== 1) return fail();
    const op = actual.v1.tx.operations[0], wanted = intended.v1.tx.operations[0];
    if (!op || !wanted || !Buffer.from(op.toXdr()).equals(Buffer.from(wanted.toXdr()))) return fail();
    const outcome = result.result.results[0];
    if (outcome?.type !== "opInner") return fail();
    const arm = outcome.value;
    const body = op.body;
    if (body.type !== "pathPaymentStrictSend" && body.type !== "pathPaymentStrictReceive") return fail();
    const last = arm.type === "pathPaymentStrictSend" && arm.value.type === "pathPaymentStrictSendSuccess"
      ? arm.value.success.last
      : arm.type === "pathPaymentStrictReceive" && arm.value.type === "pathPaymentStrictReceiveSuccess"
        ? arm.value.success.last : undefined;
    if (!last || arm.type !== body.type ||
        !Buffer.from(last.destination.toXdr()).equals(Buffer.from(body.value.destination.toXdr())) ||
        !Buffer.from(last.asset.toXdr()).equals(Buffer.from(body.value.destAsset.toXdr())) ||
        (body.type === "pathPaymentStrictSend" ? last.amount < body.value.destMin : last.amount !== body.value.destAmount)) return fail();
  } catch {
    return fail();
  }
}
