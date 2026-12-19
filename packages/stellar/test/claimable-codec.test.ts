import { Asset, Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  InvalidInputError,
  UnsupportedLedgerEntryError,
  buildClaimableBalanceLedgerKeyBase64,
  decodeClaimableBalanceEntryBase64,
  decodeLedgerEntryDataBase64,
  decodeLedgerKeyBase64,
} from "../src/index.js";

// Test-only ephemeral accounts (never funded or committed).
const ISSUER_ID = Keypair.random().publicKey();
const DEST_A = Keypair.random().publicKey();
const DEST_B = Keypair.random().publicKey();
const DEST_C = Keypair.random().publicKey();

const BALANCE_ID_HEX = `00000000${Buffer.alloc(32, 7).toString("hex")}`;

function xdrClaimant(destination: string, predicate: xdr.ClaimPredicate): xdr.Claimant {
  return xdr.Claimant.claimantTypeV0(
    new xdr.ClaimantV0({
      destination: Keypair.fromPublicKey(destination).xdrPublicKey(),
      predicate,
    }),
  );
}

function claimableEntryBase64(): string {
  const entry = new xdr.ClaimableBalanceEntry({
    balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 7)),
    asset: new Asset("USDC", ISSUER_ID).toXdrObject(),
    amount: 9223372036854775807n,
    claimants: [
      xdrClaimant(DEST_A, xdr.ClaimPredicate.claimPredicateUnconditional()),
      xdrClaimant(
        DEST_B,
        xdr.ClaimPredicate.claimPredicateBeforeAbsoluteTime(1893456000n),
      ),
      xdrClaimant(
        DEST_C,
        xdr.ClaimPredicate.claimPredicateAnd([
          xdr.ClaimPredicate.claimPredicateBeforeRelativeTime(60n),
          xdr.ClaimPredicate.claimPredicateNot(
            xdr.ClaimPredicate.claimPredicateBeforeAbsoluteTime(1893456000n),
          ),
        ]),
      ),
    ],
    ext: xdr.ClaimableBalanceEntryExt.v0(),
  });
  return xdr.LedgerEntryData.claimableBalance(entry).toXdr("base64");
}

describe("claimable balance LedgerKey builder (ADR-0009 D2)", () => {
  it("round-trips v0 BalanceIDs through decodeLedgerKeyBase64", () => {
    const keyBase64 = buildClaimableBalanceLedgerKeyBase64(BALANCE_ID_HEX);
    expect(keyBase64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(decodeLedgerKeyBase64(keyBase64)).toEqual({
      type: "claimableBalance",
      balanceIdHex: BALANCE_ID_HEX,
    });
  });

  it("normalizes uppercase hex to canonical lowercase form", () => {
    const keyBase64 = buildClaimableBalanceLedgerKeyBase64(BALANCE_ID_HEX.toUpperCase());
    expect(decodeLedgerKeyBase64(keyBase64)).toEqual({
      type: "claimableBalance",
      balanceIdHex: BALANCE_ID_HEX,
    });
  });

  it("rejects malformed and non-v0 BalanceIDs without echoing the input", () => {
    const badInputs = [
      Buffer.alloc(32, 7).toString("hex"), // missing 4-byte discriminator
      `00000001${Buffer.alloc(32, 7).toString("hex")}`, // unknown discriminator 1
      "not-hex-at-all",
      "",
    ];
    for (const bad of badInputs) {
      expect(() => buildClaimableBalanceLedgerKeyBase64(bad)).toThrow(InvalidInputError);
    }
    try {
      buildClaimableBalanceLedgerKeyBase64("z".repeat(72));
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain("z".repeat(72));
    }
  });
});

describe("claimable balance entry decoder (ADR-0009 D2)", () => {
  it("decodes asset, amount, and every predicate form", () => {
    const decoded = decodeLedgerEntryDataBase64(claimableEntryBase64());
    expect(decoded).toEqual({
      type: "claimableBalance",
      flags: 0,
      balanceIdHex: BALANCE_ID_HEX,
      asset: { type: "issued", code: "USDC", issuer: ISSUER_ID },
      amountStroops: "9223372036854775807",
      claimants: [
        { destination: DEST_A, predicate: { type: "unconditional" } },
        {
          destination: DEST_B,
          predicate: { type: "beforeAbsoluteTime", timeSeconds: "1893456000" },
        },
        {
          destination: DEST_C,
          predicate: {
            type: "and",
            predicates: [
              { type: "beforeRelativeTime", seconds: "60" },
              {
                type: "not",
                predicate: { type: "beforeAbsoluteTime", timeSeconds: "1893456000" },
              },
            ],
          },
        },
      ],
    });
    expect(decodeClaimableBalanceEntryBase64(claimableEntryBase64())).toEqual(decoded);
  });

  it("decodes native assets", () => {
    const entry = new xdr.ClaimableBalanceEntry({
      balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 9)),
      asset: Asset.native().toXdrObject(),
      amount: 5n,
      claimants: [
        xdrClaimant(
          DEST_A,
          xdr.ClaimPredicate.claimPredicateOr([
            xdr.ClaimPredicate.claimPredicateBeforeRelativeTime(30n),
            xdr.ClaimPredicate.claimPredicateUnconditional(),
          ]),
        ),
      ],
      ext: xdr.ClaimableBalanceEntryExt.v0(),
    });
    const decoded = decodeClaimableBalanceEntryBase64(
      xdr.LedgerEntryData.claimableBalance(entry).toXdr("base64"),
    );
    expect(decoded.asset).toEqual({ type: "native" });
    expect(decoded.amountStroops).toBe("5");
    expect(decoded.claimants[0]?.predicate).toEqual({
      type: "or",
      predicates: [
        { type: "beforeRelativeTime", seconds: "30" },
        { type: "unconditional" },
      ],
    });
  });

  it("rejects excessively nested predicates with a sanitized depth error", () => {
    let predicate: xdr.ClaimPredicate = xdr.ClaimPredicate.claimPredicateUnconditional();
    for (let i = 0; i < 40; i++) {
      predicate = xdr.ClaimPredicate.claimPredicateNot(predicate);
    }
    const entry = new xdr.ClaimableBalanceEntry({
      balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 3)),
      asset: Asset.native().toXdrObject(),
      amount: 1n,
      claimants: [xdrClaimant(DEST_A, predicate)],
      ext: xdr.ClaimableBalanceEntryExt.v0(),
    });
    const entryBase64 = xdr.LedgerEntryData.claimableBalance(entry).toXdr("base64");

    let caught: unknown;
    try {
      decodeClaimableBalanceEntryBase64(entryBase64);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(InvalidInputError);
    expect((caught as Error).message).toContain("maximum supported depth");
  });

  it("throws UnsupportedLedgerEntryError when a data entry is decoded as claimable", () => {
    const dataEntry = xdr.LedgerEntryData.data(
      new xdr.DataEntry({
        accountId: Keypair.fromPublicKey(DEST_A).xdrPublicKey(),
        dataName: "config",
        dataValue: Buffer.from("v"),
        ext: xdr.DataEntryExt.v0(),
      }),
    ).toXdr("base64");
    expect(() => decodeClaimableBalanceEntryBase64(dataEntry)).toThrow(
      UnsupportedLedgerEntryError,
    );
  });
});
