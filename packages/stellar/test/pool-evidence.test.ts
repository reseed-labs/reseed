import { Keypair, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildPoolOperationTransaction, InvalidInputError, verifyPoolOperationEvidence, type PoolOperationInput } from "../src/index.js";

// Test-only keys and synthetic transaction results.
const signer = Keypair.random();
const poolId = "ab".repeat(32);
const operations: readonly PoolOperationInput[] = [
  { kind: "liquidityPoolDeposit", poolId, maxAmountA: "1", maxAmountB: "2",
    minPrice: { n: 1, d: 2 }, maxPrice: { n: 2, d: 1 } },
  { kind: "liquidityPoolWithdraw", poolId, amount: "1", minAmountA: "0", minAmountB: "0" },
];

async function fixture(operation: PoolOperationInput) {
  const built = await buildPoolOperationTransaction({ network: "quickstart", operation,
    sourceAccount: { kind: "snapshot", accountId: signer.publicKey(), sequence: "4" } });
  const tx = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase);
  tx.sign(signer);
  const result = operation.kind === "liquidityPoolDeposit"
    ? xdr.OperationResultTr.liquidityPoolDeposit(xdr.LiquidityPoolDepositResult.liquidityPoolDepositSuccess())
    : xdr.OperationResultTr.liquidityPoolWithdraw(xdr.LiquidityPoolWithdrawResult.liquidityPoolWithdrawSuccess());
  const resultXdr = new xdr.TransactionResult({ feeCharged: 100n,
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(result)]),
    ext: xdr.TransactionResultExt.v0() }).toXdr("base64");
  const txHash = Buffer.from(tx.hash()).toString("hex");
  return { network: "quickstart" as const, account: signer.publicKey(), operation, txHash,
    observation: { txHash, getStatus: "SUCCESS", envelopeXdr: tx.toXdr(), resultXdr } };
}

describe("pool operation evidence", () => {
  it.each(operations)("binds a successful signed %s to the exact intent", async (operation) => {
    const input = await fixture(operation);
    await expect(verifyPoolOperationEvidence(input)).resolves.toBeUndefined();
    for (const bad of [
      { ...input, account: Keypair.random().publicKey() },
      { ...input, txHash: "00".repeat(32) },
      { ...input, operation: { ...operation, poolId: "cd".repeat(32) } },
      { ...input, observation: { ...input.observation, getStatus: "NOT_FOUND" } },
      { ...input, observation: { ...input.observation, resultXdr: "AQID" } },
    ]) await expect(verifyPoolOperationEvidence(bad)).rejects.toThrow(InvalidInputError);
  });
});
