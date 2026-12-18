import {
  FriendbotClient,
  StellarRpcClient,
  buildChangeTrustTransaction,
  buildOfferLedgerKeyBase64,
  buildOfferTransaction,
  decodeOfferEntryBase64,
  decodeOfferResultBase64,
  deriveAccountPublicKey,
  signTransactionInMemory,
  type OfferOperationInput,
  type UnsignedTransactionResult,
} from "@reseed/stellar";
import { expect, it } from "vitest";
import { startDisposableQuickstart } from "./quickstart-harness.js";

// Test-only derived issuer on a disposable local network.
const signer = {
  kind: "derived", network: "quickstart", alias: "seller",
  rootSeed: "test-only-disposable-offer-issuer-do-not-use-in-production",
} as const;

it("binds offer results to exact ledger entries across creation, update and removal", async () => {
  const instance = await startDisposableQuickstart("reseed-offers");
  try {
    await instance.waitForReady();
    const rpc = new StellarRpcClient("quickstart", { rpcUrl: instance.rpcUrl });
    const bot = new FriendbotClient("quickstart", { friendbotUrl: instance.friendbotUrl });
    const sellerId = deriveAccountPublicKey(signer).publicKey;
    const buyer = { ...signer, alias: "buyer" };
    const buyerId = deriveAccountPublicKey(buyer).publicKey;
    await bot.fundAccount(sellerId);
    await bot.fundAccount(buyerId);
    await instance.waitForNextLedgers((await rpc.getLatestLedger()).sequence + 2);
    expect(await rpc.getAccountEntry(sellerId)).not.toBeNull();

    const pair = {
      selling: { type: "issued", code: "SALE", issuer: sellerId },
      buying: { type: "native" },
    } as const;
    const settle = async (built: UnsignedTransactionResult, source: typeof buyer) => {
      const signed = signTransactionInMemory({
        network: "quickstart", transactionXdr: built.transactionXdr, signers: [source], allowPayments: true,
      });
      expect(signed.operationTypes).toEqual([built.operationType]);
      const result = await rpc.submitAndPollTransaction({
        signedTransactionXdr: signed.transactionXdr, allowPayments: true,
      });
      expect(result).toMatchObject({
        txHash: signed.txHash, sourceAccount: deriveAccountPublicKey(source).publicKey, outcome: "success", sendAttempts: 1,
      });
      if (result.resultXdr === undefined) throw new Error("Expected transaction result XDR.");
      return result.resultXdr;
    };
    const execute = async (operation: OfferOperationInput) => {
      const built = await buildOfferTransaction({
        ...operation, network: "quickstart",
        sourceAccount: { kind: "rpc", accountId: sellerId, rpcClient: rpc },
      });
      const decoded = decodeOfferResultBase64(await settle(built, signer), 0);
      // On Quickstart a passive creation uses the manageSellOffer result
      // arm. Bind the signed operation above and verify the passive flag below.
      // https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-passive-sell-offer
      if (operation.kind === "createPassiveSellOffer") {
        expect(["manageSellOffer", "createPassiveSellOffer"]).toContain(decoded.operationType);
        expect(decoded).toMatchObject({ effect: "created", offer: { flags: 1 } });
      } else {
        expect(decoded.operationType).toBe(operation.kind);
      }
      if (decoded.effect === "deleted") {
        if (!("offerId" in operation)) throw new Error("Expected a known offer for cancellation.");
        const key = buildOfferLedgerKeyBase64(sellerId, operation.offerId);
        expect((await rpc.getLedgerEntriesBase64([key])).entries).toHaveLength(0);
      } else {
        expect(decoded.offer.sellerId).toBe(sellerId);
        const key = buildOfferLedgerKeyBase64(sellerId, decoded.offer.offerId);
        const { entries } = await rpc.getLedgerEntriesBase64([key]);
        expect(entries).toHaveLength(1);
        const [entry] = entries;
        if (entry === undefined) throw new Error("Expected a standing offer.");
        expect(entry.keyXdr).toBe(key);
        expect(decodeOfferEntryBase64(entry.valXdr)).toEqual(decoded.offer);
      }
      return decoded;
    };

    const sell = { ...pair, kind: "manageSellOffer", price: { n: 1, d: 2 } } as const;
    const created = await execute({ ...sell, amount: "10", offerId: "0" });
    if (created.effect !== "created") throw new Error("Expected a new sell offer.");
    const { offerId } = created.offer;
    expect(created.offer).toMatchObject({ ...pair, amountStroops: "100000000", price: sell.price });
    const buy = { ...pair, kind: "manageBuyOffer", offerId, price: { n: 2, d: 1 } } as const;
    expect(await execute({ ...buy, buyAmount: "4" })).toMatchObject({
      effect: "updated", offer: { offerId, amountStroops: "80000000", price: sell.price },
    });
    expect((await execute({ ...buy, buyAmount: "0" })).effect).toBe("deleted");
    const passive = await execute({
      ...pair, kind: "createPassiveSellOffer", amount: "3", price: sell.price,
    });
    if (passive.effect !== "created") throw new Error("Expected a new passive offer.");
    expect(passive.offer.flags).toBe(1);
    expect(passive.offer.offerId).not.toBe(offerId);
    expect((await execute({ ...sell, amount: "0", offerId: passive.offer.offerId })).effect).toBe("deleted");

    // A fully filled creation also returns deleted, without a new ID.
    // Confirm settlement using both the original key and the buyer's trustline.
    const sourceAccount = { kind: "rpc", accountId: buyerId, rpcClient: rpc } as const;
    await settle(await buildChangeTrustTransaction({
      network: "quickstart", sourceAccount, asset: pair.selling, limit: "10",
    }), buyer);
    const maker = await execute({ ...sell, offerId: "0", amount: "2" });
    if (maker.effect !== "created") throw new Error("Expected a standing maker offer.");
    const take = await buildOfferTransaction({
      network: "quickstart", sourceAccount, kind: "manageBuyOffer", offerId: "0",
      selling: pair.buying, buying: pair.selling, buyAmount: "2", price: sell.price,
    });
    expect(decodeOfferResultBase64(await settle(take, buyer), 0)).toEqual({
      operationType: "manageBuyOffer", effect: "deleted",
    });
    const makerKey = buildOfferLedgerKeyBase64(sellerId, maker.offer.offerId);
    expect((await rpc.getLedgerEntriesBase64([makerKey])).entries).toHaveLength(0);
    expect((await rpc.getTrustlineEntry(buyerId, pair.selling))?.balanceStroops).toBe("20000000");
  } finally {
    await instance.stop();
  }
});
