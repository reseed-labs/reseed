import { Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { InvalidInputError } from "./errors.js";
import { getExpectedPassphrase, type SupportedNetwork } from "./networks.js";
import { buildPoolOperationTransaction, type PoolOperationInput } from "./transactions.js";
import { assertCanonicalBase64, assertValidPublicKey } from "./xdr.js";

/** Verify the exact pool operation in a successful RPC transaction.
 * Balance changes alone cannot establish that a deposit or withdrawal occurred.
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 */
export async function verifyPoolOperationEvidence(input: {
  readonly network: SupportedNetwork;
  readonly account: string;
  readonly txHash: string;
  readonly operation: PoolOperationInput;
  readonly observation: { readonly txHash: string; readonly getStatus: string;
    readonly envelopeXdr: string; readonly resultXdr: string };
}): Promise<void> {
  const fail = (): never => { throw new InvalidInputError("Pool transaction evidence does not match the declared operation."); };
  const passphrase = getExpectedPassphrase(input.network);
  assertValidPublicKey(input.account);
  if (!/^[0-9a-f]{64}$/.test(input.txHash) || input.observation.txHash !== input.txHash ||
      input.observation.getStatus !== "SUCCESS" ||
      input.operation.operationSource !== undefined && input.operation.operationSource !== input.account) return fail();
  let tx: ReturnType<typeof TransactionBuilder.fromXdr>;
  let result: xdr.TransactionResult;
  try {
    tx = TransactionBuilder.fromXdr(assertCanonicalBase64(input.observation.envelopeXdr, "TransactionEnvelope"), passphrase);
    result = xdr.TransactionResult.fromXdr(assertCanonicalBase64(input.observation.resultXdr, "TransactionResult"), "base64");
  } catch { return fail(); }
  if (!(tx instanceof Transaction) || tx.source !== input.account || tx.signatures.length === 0 ||
      Buffer.from(tx.hash()).toString("hex") !== input.txHash || tx.operations.length !== 1 ||
      result.result.type !== "txSuccess" || result.result.results.length !== 1) return fail();
  const outcome = result.result.results[0];
  if (outcome?.type !== "opInner" ||
      !(outcome.value.type === "liquidityPoolDeposit" && outcome.value.value.type === "liquidityPoolDepositSuccess" &&
        input.operation.kind === "liquidityPoolDeposit" ||
        outcome.value.type === "liquidityPoolWithdraw" && outcome.value.value.type === "liquidityPoolWithdrawSuccess" &&
        input.operation.kind === "liquidityPoolWithdraw")) return fail();
  const expected = await buildPoolOperationTransaction({ network: input.network,
    sourceAccount: { kind: "snapshot", accountId: input.account, sequence: (BigInt(tx.sequence) - 1n).toString() },
    operation: input.operation });
  const expectedTx = TransactionBuilder.fromXdr(expected.transactionXdr, passphrase);
  if (!(expectedTx instanceof Transaction)) return fail();
  const actualEnvelope = tx.toEnvelope(), expectedEnvelope = expectedTx.toEnvelope();
  if (actualEnvelope.type !== "envelopeTypeTx" || expectedEnvelope.type !== "envelopeTypeTx") return fail();
  const actual = actualEnvelope.v1.tx.operations[0], intended = expectedEnvelope.v1.tx.operations[0];
  if (actual === undefined || intended === undefined || !Buffer.from(actual.toXdr()).equals(Buffer.from(intended.toXdr()))) return fail();
}
