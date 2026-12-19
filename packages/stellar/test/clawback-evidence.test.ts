import { Account, Asset, Keypair, Operation, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { getExpectedPassphrase, InvalidInputError, verifyClawbackEvidence, type ClawbackOperationInput } from "../src/index.js";

// Test-only ephemeral keys.
const issuer = Keypair.random();
const holder = Keypair.random().publicKey();
const asset = { type: "issued" as const, code: "TEST", issuer: issuer.publicKey() };
const balanceIdHex = `00000000${"12".repeat(32)}`;

function fixture(balance: boolean) {
  const intent: ClawbackOperationInput = balance ? { kind: "clawbackClaimableBalance", balanceIdHex } :
    { kind: "clawback", asset, from: holder, amount: "2.5" };
  const operation = balance ? Operation.clawbackClaimableBalance({ balanceId: balanceIdHex }) :
    Operation.clawback({ asset: new Asset("TEST", issuer.publicKey()), from: holder, amount: "2.5" });
  const transaction = new TransactionBuilder(new Account(issuer.publicKey(), "1"), {
    fee: "100", networkPassphrase: getExpectedPassphrase("testnet"),
  }).addOperation(operation).setTimeout(0).build();
  transaction.sign(issuer);
  const result = balance
    ? xdr.OperationResultTr.clawbackClaimableBalance(xdr.ClawbackClaimableBalanceResult.clawbackClaimableBalanceSuccess())
    : xdr.OperationResultTr.clawback(xdr.ClawbackResult.clawbackSuccess());
  const resultXdr = new xdr.TransactionResult({ feeCharged: 100n,
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(result)]),
    ext: xdr.TransactionResultExt.v0() }).toXdr("base64");
  const txHash = Buffer.from(transaction.hash()).toString("hex");
  return { network: "testnet" as const, issuer: issuer.publicKey(), txHash, intent,
    observation: { txHash, getStatus: "SUCCESS", envelopeXdr: transaction.toXdr(), resultXdr } };
}

describe("clawback evidence", () => {
  it.each([false, true])("binds successful burns to exact signed operations, balance=%s", (balance) => {
    const input = fixture(balance);
    expect(() => { verifyClawbackEvidence(input); }).not.toThrow();
    const wrongIntent: ClawbackOperationInput = balance
      ? { kind: "clawbackClaimableBalance", balanceIdHex: `00000000${"34".repeat(32)}` }
      : { kind: "clawback", asset, from: holder, amount: "3" };
    for (const bad of [
      { ...input, issuer: holder }, { ...input, txHash: "0".repeat(64) },
      { ...input, intent: wrongIntent },
      { ...input, observation: { ...input.observation, resultXdr: "AQID" } },
    ]) expect(() => { verifyClawbackEvidence(bad); }).toThrow(InvalidInputError);
    if (!balance) expect(() => { verifyClawbackEvidence({
      ...input, intent: { kind: "clawback", asset, from: holder, amount: "2.5000000" },
    }); }).not.toThrow();
  });
});
