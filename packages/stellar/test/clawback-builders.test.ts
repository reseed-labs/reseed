import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { buildClawbackTransaction, buildClassicOperationsTransaction, InvalidInputError, MainnetRefusedError, type SupportedNetwork } from "../src/index.js";
import { decodeClassicTransactionEnvelopeInternal } from "../src/signing.js";

// Test-only ephemeral keys, never funded or committed.
const issuer = Keypair.random().publicKey();
const holder = Keypair.random().publicKey();
const sourceAccount = { kind: "snapshot" as const, accountId: issuer, sequence: "10" };
const asset = { type: "issued" as const, code: "TEST", issuer };
const balanceIdHex = `00000000${"12".repeat(32)}`;

describe("unsigned clawback builders", () => {
  it("encodes an issuer clawback with the requested amount and holder", async () => {
    const built = await buildClawbackTransaction({ network: "quickstart", sourceAccount, kind: "clawback", asset, from: holder, amount: "2.5" });
    const operation = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase).operations[0];
    expect(operation).toMatchObject({ type: "clawback", from: holder, amount: "2.5000000" });
    expect(built.signed).toBe(false);
    expect(built.submitted).toBe(false);
  });

  it("encodes the exact claimable balance ID", async () => {
    const built = await buildClawbackTransaction({ network: "quickstart", sourceAccount, kind: "clawbackClaimableBalance", balanceIdHex });
    const operation = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase).operations[0];
    expect(operation).toMatchObject({ type: "clawbackClaimableBalance", balanceId: balanceIdHex });
  });

  it("rejects mismatched issuers, invalid amounts and malformed IDs", async () => {
    const base = { network: "quickstart" as const, sourceAccount, kind: "clawback" as const, asset, from: holder, amount: "1" };
    await expect(buildClawbackTransaction({ ...base, operationSource: holder })).rejects.toThrow(InvalidInputError);
    await expect(buildClawbackTransaction({ ...base, amount: "0" })).rejects.toThrow(InvalidInputError);
    await expect(buildClawbackTransaction({ network: "quickstart", sourceAccount, kind: "clawbackClaimableBalance", balanceIdHex: "invalid" })).rejects.toThrow(InvalidInputError);
  });

  it("refuses unsupported networks before building", async () => {
    await expect(buildClawbackTransaction({ network: "mainnet" as SupportedNetwork, sourceAccount, kind: "clawback", asset, from: holder, amount: "1" })).rejects.toThrow(MainnetRefusedError);
  });

  it("requires explicit authorization for batches and envelope validation", async () => {
    const input = { network: "quickstart" as const, sourceAccount, operations: [{ kind: "clawback" as const, asset, from: holder, amount: "1" }] };
    await expect(buildClassicOperationsTransaction(input)).rejects.toThrow(/allowPayments/);
    const built = await buildClassicOperationsTransaction({ ...input, allowPayments: true });
    for (const operationContext of ["sign", "submit"] as const) {
      const envelope = { network: "quickstart" as const, envelopeBase64: built.transactionXdr, label: "test", requireSigned: false, operationContext };
      expect(() => decodeClassicTransactionEnvelopeInternal({ ...envelope, allowPayments: undefined })).toThrow();
      expect(() => decodeClassicTransactionEnvelopeInternal({ ...envelope, allowPayments: true })).not.toThrow();
    }
  });
});
