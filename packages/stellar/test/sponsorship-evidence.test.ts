import { Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildSponsoredTransaction, deriveAccountPublicKey, signTransactionInMemory, verifySponsorshipEvidence,
  hasExistingSponsoredSigner } from "../src/index.js";

// Test-only derived keys.
const rootSeed = "reseed-test-only-sponsorship-evidence";
const signer = (alias: string) => ({ kind: "derived" as const, network: "testnet" as const, rootSeed, alias });
const sponsor = deriveAccountPublicKey(signer("sponsor")).publicKey;
const beneficiary = deriveAccountPublicKey(signer("beneficiary")).publicKey;
const operation = { kind: "manageData" as const, name: "key", valueBase64: "YQ==" };

describe("sponsorship evidence", () => {
  it("binds the exact signed window and all successful results", async () => {
    const built = await buildSponsoredTransaction({ network: "testnet", sourceAccount: {
      kind: "snapshot", accountId: sponsor, sequence: "1" }, sponsoredAccount: beneficiary, operation, allowPayments: true });
    const signed = signTransactionInMemory({ network: "testnet", transactionXdr: built.transactionXdr,
      signers: [signer("sponsor"), signer("beneficiary")], allowPayments: true });
    const results = [
      xdr.OperationResultTr.beginSponsoringFutureReserves(xdr.BeginSponsoringFutureReservesResult.beginSponsoringFutureReservesSuccess()),
      xdr.OperationResultTr.manageData(xdr.ManageDataResult.manageDataSuccess()),
      xdr.OperationResultTr.endSponsoringFutureReserves(xdr.EndSponsoringFutureReservesResult.endSponsoringFutureReservesSuccess()),
    ];
    const resultXdr = new xdr.TransactionResult({ feeCharged: 300n,
      result: xdr.TransactionResultResult.txSuccess(results.map((result) => xdr.OperationResult.opInner(result))),
      ext: xdr.TransactionResultExt.v0() }).toXdr("base64");
    const input = { network: "testnet" as const, sponsor, beneficiary, operation, txHash: signed.txHash,
      observation: { txHash: signed.txHash, getStatus: "SUCCESS", envelopeXdr: signed.transactionXdr, resultXdr } };
    await expect(verifySponsorshipEvidence(input)).resolves.toBeUndefined();
    await expect(verifySponsorshipEvidence({ ...input, operation: { ...operation, valueBase64: "Yg==" } })).rejects.toThrow();
    await expect(verifySponsorshipEvidence({ ...input, beneficiary: Keypair.random().publicKey() })).rejects.toThrow();
    await expect(verifySponsorshipEvidence({ ...input, observation: { ...input.observation, resultXdr: "AQID" } })).rejects.toThrow();
  });

  it("detects existing signer identities", () => {
    expect(hasExistingSponsoredSigner([{ type: "ed25519", key: beneficiary, weight: 1 }],
      { type: "ed25519PublicKey", publicKey: beneficiary, weight: 2 })).toBe(true);
    expect(hasExistingSponsoredSigner([], { type: "ed25519PublicKey", publicKey: beneficiary, weight: 1 })).toBe(false);
  });
});

it("binds revocation results to the exact target", async () => {
  const { buildRevokeSponsorshipTransaction, verifySponsorshipRevocationEvidence } = await import("../src/index.js");
  const target = { type: "data" as const, account: beneficiary, name: "key" };
  const built = await buildRevokeSponsorshipTransaction({ network: "testnet", sourceAccount: {
    kind: "snapshot", accountId: sponsor, sequence: "1" }, target, allowPayments: true });
  const signed = signTransactionInMemory({ network: "testnet", transactionXdr: built.transactionXdr,
    signers: [signer("sponsor")], allowPayments: true });
  const resultXdr = new xdr.TransactionResult({ feeCharged: 100n,
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(
      xdr.OperationResultTr.revokeSponsorship(xdr.RevokeSponsorshipResult.revokeSponsorshipSuccess()))]),
    ext: xdr.TransactionResultExt.v0() }).toXdr("base64");
  const input = { network: "testnet" as const, sponsor, target, txHash: signed.txHash,
    observation: { txHash: signed.txHash, getStatus: "SUCCESS", envelopeXdr: signed.transactionXdr, resultXdr } };
  await expect(verifySponsorshipRevocationEvidence(input)).resolves.toBeUndefined();
  await expect(verifySponsorshipRevocationEvidence({ ...input, target: { ...target, name: "other" } })).rejects.toThrow();
});
