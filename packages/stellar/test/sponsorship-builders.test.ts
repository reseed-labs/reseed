import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildRevokeSponsorshipTransaction, buildSponsoredTransaction, InvalidInputError,
  PaymentOptInRequiredError, deriveAccountPublicKey, signTransactionInMemory, type SponsorshipTarget } from "../src/index.js";

// Test-only derived keys on supported networks.
const rootSeed = "reseed-test-only-sponsorship";
const signer = (alias: string) => ({ kind: "derived" as const, network: "quickstart" as const, rootSeed, alias });
const sponsor = deriveAccountPublicKey(signer("sponsor")).publicKey;
const beneficiary = deriveAccountPublicKey(signer("beneficiary")).publicKey;
const sourceAccount = { kind: "snapshot" as const, accountId: sponsor, sequence: "10" };
const base = { network: "quickstart" as const, sourceAccount, allowPayments: true as const, sponsoredAccount: beneficiary };

describe("atomic sponsorship builders", () => {
  it("creates a zero-balance account inside a signed sponsorship window", async () => {
    const built = await buildSponsoredTransaction({ ...base, operation: {
      kind: "createAccount", destination: beneficiary, startingBalance: "0",
    } });
    const tx = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase);
    expect(tx.operations.map((op) => op.type)).toEqual(["beginSponsoringFutureReserves", "createAccount", "endSponsoringFutureReserves"]);
    expect(tx.operations[0]).toMatchObject({ sponsoredId: beneficiary });
    expect(tx.operations[2]).toMatchObject({ source: beneficiary });
    const input = { network: base.network, transactionXdr: built.transactionXdr, signers: [signer("sponsor"), signer("beneficiary")] };
    expect(() => signTransactionInMemory(input)).toThrow(PaymentOptInRequiredError);
    expect(signTransactionInMemory({ ...input, allowPayments: true }).signerPublicKeys).toEqual([sponsor, beneficiary]);
  });

  it("places an entry operation on the beneficiary and rejects mismatched targets", async () => {
    const built = await buildSponsoredTransaction({ ...base, operation: { kind: "manageData", name: "key", valueBase64: "YQ==" } });
    const tx = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase);
    expect(tx.operations[1]).toMatchObject({ type: "manageData", source: beneficiary, name: "key" });
    await expect(buildSponsoredTransaction({ ...base, sponsoredAccount: sponsor,
      operation: { kind: "manageData", name: "key", valueBase64: "YQ==" } })).rejects.toThrow(InvalidInputError);
    await expect(buildSponsoredTransaction({ ...base, operation: {
      kind: "createAccount", destination: sponsor, startingBalance: "0",
    } })).rejects.toThrow(InvalidInputError);
    await expect(buildSponsoredTransaction({ ...base, operation: { kind: "manageData", name: "key", valueBase64: null } })).rejects.toThrow(InvalidInputError);
  });

  it("encodes exact revoke targets and gates signing", async () => {
    const issuer = Keypair.random().publicKey();
    const targets: readonly SponsorshipTarget[] = [
      { type: "account", account: beneficiary },
      { type: "trustline", account: beneficiary, asset: { type: "issued", code: "TEST", issuer } },
      { type: "offer", seller: beneficiary, offerId: "42" },
      { type: "data", account: beneficiary, name: "key" },
      { type: "claimableBalance", balanceIdHex: `00000000${"12".repeat(32)}` },
      { type: "liquidityPool", poolId: "12".repeat(32) },
      { type: "signer", account: beneficiary, signer: { type: "ed25519PublicKey", publicKey: issuer } },
    ];
    const names = ["revokeAccountSponsorship", "revokeTrustlineSponsorship", "revokeOfferSponsorship",
      "revokeDataSponsorship", "revokeClaimableBalanceSponsorship", "revokeLiquidityPoolSponsorship", "revokeSignerSponsorship"];
    for (const [index, target] of targets.entries()) {
      const built = await buildRevokeSponsorshipTransaction({ network: base.network, sourceAccount, target, allowPayments: true });
      const input = { network: base.network, transactionXdr: built.transactionXdr, signers: [signer("sponsor")] };
      expect(() => signTransactionInMemory(input)).toThrow(PaymentOptInRequiredError);
      expect(signTransactionInMemory({ ...input, allowPayments: true }).operationTypes).toEqual([names[index]]);
    }
  });
});
