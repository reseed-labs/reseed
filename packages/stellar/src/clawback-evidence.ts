import { Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { InvalidInputError } from "./errors.js";
import { assertNotMainnetPassphrase, getExpectedPassphrase, type SupportedNetwork } from "./networks.js";
import { assertCanonicalBase64, assertValidPublicKey } from "./xdr.js";
import { parseStellarAmountString, type ClawbackOperationInput } from "./transactions.js";

function amountStroops(amount: string): bigint {
  const valid = parseStellarAmountString(amount, { allowZero: false, label: "Clawback amount" });
  const [whole = "0", fraction = ""] = valid.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
}

/** Verify a successful RPC result against the exact recorded issuer and burn.
 * https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 */
export function verifyClawbackEvidence(input: {
  readonly network: SupportedNetwork;
  readonly issuer: string;
  readonly txHash: string;
  readonly intent: ClawbackOperationInput;
  readonly observation: { readonly txHash: string; readonly getStatus: string;
    readonly envelopeXdr: string; readonly resultXdr: string };
}): void {
  const fail = (): never => { throw new InvalidInputError("Clawback evidence does not match the recorded intent."); };
  const passphrase = getExpectedPassphrase(input.network);
  assertNotMainnetPassphrase(passphrase);
  assertValidPublicKey(input.issuer, "Clawback issuer");
  if (!/^[0-9a-f]{64}$/.test(input.txHash) || input.observation.txHash !== input.txHash ||
      input.observation.getStatus !== "SUCCESS") fail();
  let transaction: ReturnType<typeof TransactionBuilder.fromXdr>;
  let result: xdr.TransactionResult;
  try {
    transaction = TransactionBuilder.fromXdr(assertCanonicalBase64(input.observation.envelopeXdr, "TransactionEnvelope"), passphrase);
    result = xdr.TransactionResult.fromXdr(assertCanonicalBase64(input.observation.resultXdr, "TransactionResult"), "base64");
  } catch {
    return fail();
  }
  if (!(transaction instanceof Transaction) || transaction.signatures.length === 0 ||
      transaction.source !== input.issuer || Buffer.from(transaction.hash()).toString("hex") !== input.txHash ||
      transaction.operations.length !== 1 || result.result.type !== "txSuccess" ||
      result.result.results.length !== 1) return fail();
  const op = transaction.operations[0];
  const outcome = result.result.results[0];
  if (op === undefined || (op.source ?? transaction.source) !== input.issuer ||
      outcome?.type !== "opInner") return fail();
  const inner = outcome.value;
  const intent = input.intent;
  if (intent.kind === "clawback") {
    if (op.type !== "clawback" || inner.type !== "clawback" || inner.value.type !== "clawbackSuccess" ||
        op.from !== intent.from || op.asset.isNative() || op.asset.getCode() !== intent.asset.code ||
        op.asset.getIssuer() !== intent.asset.issuer || intent.asset.issuer !== input.issuer ||
        amountStroops(op.amount) !== amountStroops(intent.amount)) fail();
  } else if (op.type !== "clawbackClaimableBalance" || inner.type !== "clawbackClaimableBalance" ||
      inner.value.type !== "clawbackClaimableBalanceSuccess" || op.balanceId !== intent.balanceIdHex) fail();
}
