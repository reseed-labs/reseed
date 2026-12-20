import { Asset, Keypair, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { expect, it } from "vitest";
import {
  buildPathPaymentStrictReceiveTransaction, buildPathPaymentStrictSendTransaction,
  InvalidInputError, verifyPathPaymentEvidence,
} from "../src/index.js";

// Ephemeral test-only accounts. The observation is synthetic and never submitted.
const sender = Keypair.random(), receiver = Keypair.random();

function delivery(send: boolean, amount: bigint, destination = receiver, asset = Asset.native()) {
  const last = new xdr.SimplePaymentResult({ destination: destination.xdrPublicKey(), asset: asset.toXdrObject(), amount });
  const success = send
    ? xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(
        new xdr.PathPaymentStrictSendResultSuccess({ last, offers: [] })))
    : xdr.OperationResultTr.pathPaymentStrictReceive(xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveSuccess(
        new xdr.PathPaymentStrictReceiveResultSuccess({ last, offers: [] })));
  return new xdr.TransactionResult({ feeCharged: 100n, ext: xdr.TransactionResultExt.v0(),
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(success)]) }).toXdr("base64");
}

it.each([true, false])("verifies identity, XDR, delivery and bounds for strict send = %s", async (send) => {
  const common = {
    network: "quickstart", sourceAccount: { kind: "snapshot", accountId: sender.publicKey(), sequence: "41" },
    sendAsset: { type: "native" }, destAsset: { type: "native" }, destination: receiver.publicKey(),
  } as const;
  const request = send ? { ...common, sendAmount: "5", destMin: "4" } : { ...common, sendMax: "6", destAmount: "5" };
  const built = "sendAmount" in request
    ? await buildPathPaymentStrictSendTransaction(request) : await buildPathPaymentStrictReceiveTransaction(request);
  const tx = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase);
  tx.sign(sender);
  const txHash = Buffer.from(tx.hash()).toString("hex");
  const observation = { network: common.network, txHash, envelopeXdr: tx.toXdr(), getStatus: "SUCCESS",
    outcome: "success", resultCode: "txSuccess", ambiguous: false, diagnostic: "", resultXdr: delivery(send, 50_000_000n) } as const;
  const input = { request, observation, txHash, sequence: "42" };
  await expect(verifyPathPaymentEvidence(input)).resolves.toBeUndefined();
  for (const invalid of [
    { ...input, sequence: "43" }, { ...input, txHash: "00".repeat(32) },
    { ...input, request: { ...request, destination: Keypair.random().publicKey() } },
    { ...input, observation: { ...observation, getStatus: "NOT_FOUND" as const } },
    { ...input, observation: { ...observation, ambiguous: true } },
    { ...input, observation: { ...observation, feeBump: true } },
    { ...input, observation: { ...observation, envelopeXdr: "AQID" } },
    ...[delivery(!send, 50_000_000n), delivery(send, send ? 39_999_999n : 50_000_001n),
      delivery(send, 50_000_000n, sender), delivery(send, 50_000_000n, receiver, new Asset("RST", sender.publicKey())),
      "AQID"].map((resultXdr) => ({ ...input, observation: { ...observation, resultXdr } })),
  ]) await expect(verifyPathPaymentEvidence(invalid)).rejects.toThrow(InvalidInputError);
});
