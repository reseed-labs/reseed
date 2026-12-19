import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  buildClassicOperationsTransaction, buildPoolOperationTransaction, buildPoolShareTrustTransaction,
  deriveLiquidityPoolIdentity, InvalidInputError, MainnetRefusedError, type SupportedNetwork,
} from "../src/index.js";
import { decodeClassicTransactionEnvelopeInternal } from "../src/signing.js";

// Ephemeral test-only keys, never funded or committed.
const accountId = Keypair.random().publicKey();
const issuer = Keypair.random().publicKey();
const sourceAccount = { kind: "snapshot" as const, accountId, sequence: "10" };
const native = { type: "native" } as const;
const credit = { type: "issued", code: "TEST", issuer } as const;
const poolId = deriveLiquidityPoolIdentity(native, credit).poolId;
const deposit = { kind: "liquidityPoolDeposit", poolId, maxAmountA: "5", maxAmountB: "10",
  minPrice: { n: 1, d: 3 }, maxPrice: { n: 2, d: 1 } } as const;
const withdraw = { kind: "liquidityPoolWithdraw", poolId, amount: "1", minAmountA: "0", minAmountB: "0.5" } as const;

describe("unsigned liquidity pool operations", () => {
  it("builds a pool share trustline in protocol asset order", async () => {
    const built = await buildPoolShareTrustTransaction({ network: "quickstart", sourceAccount, first: credit, second: native, limit: "10" });
    const operation = TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase).operations[0];
    expect(operation).toMatchObject({ type: "changeTrust", limit: "10.0000000" });
    expect(built.signed).toBe(false);
    expect(built.submitted).toBe(false);
    expect(() => decodeClassicTransactionEnvelopeInternal({ network: "quickstart", envelopeBase64: built.transactionXdr,
      label: "test", requireSigned: false, allowPayments: undefined, operationContext: "sign" })).not.toThrow();
  });

  it.each([deposit, withdraw])("builds and protects %s", async (operation) => {
    const built = await buildPoolOperationTransaction({ network: "quickstart", sourceAccount, operation });
    expect(TransactionBuilder.fromXdr(built.transactionXdr, built.networkPassphrase).operations[0]?.type).toBe(operation.kind);
    for (const operationContext of ["sign", "submit"] as const) {
      const envelope = { network: "quickstart" as const, envelopeBase64: built.transactionXdr, label: "test", requireSigned: false, allowPayments: undefined, operationContext };
      expect(() => decodeClassicTransactionEnvelopeInternal(envelope)).toThrow();
      expect(() => decodeClassicTransactionEnvelopeInternal({ ...envelope, allowPayments: true })).not.toThrow();
    }
    await expect(buildClassicOperationsTransaction({ network: "quickstart", sourceAccount, operations: [operation] })).rejects.toThrow(/allowPayments/);
    expect((await buildClassicOperationsTransaction({ network: "quickstart", sourceAccount, operations: [operation], allowPayments: true })).operationTypes)
      .toEqual([operation.kind]);
  });

  it("rejects malformed IDs, amounts and price bounds", async () => {
    for (const operation of [{ ...deposit, poolId: "bad" }, { ...deposit, maxAmountA: "0" },
      { ...deposit, minPrice: { n: 3, d: 1 } }, { ...deposit, maxPrice: { n: 1, d: 0 } },
      { ...withdraw, amount: "0" }, { ...withdraw, minAmountA: "-1" }]) {
      await expect(buildPoolOperationTransaction({ network: "quickstart", sourceAccount, operation })).rejects.toThrow(InvalidInputError);
    }
    await expect(buildPoolOperationTransaction({ network: "mainnet" as SupportedNetwork, sourceAccount, operation: deposit })).rejects.toThrow(MainnetRefusedError);
    await expect(buildPoolShareTrustTransaction({ network: "mainnet" as SupportedNetwork, sourceAccount, first: native, second: credit })).rejects.toThrow(MainnetRefusedError);
  });
});
