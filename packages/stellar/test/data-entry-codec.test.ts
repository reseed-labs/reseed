import { Keypair, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  InvalidInputError,
  buildDataLedgerKeyBase64,
  decodeDataEntryBase64,
  decodeLedgerEntryDataBase64,
  decodeLedgerKeyBase64,
} from "../src/index.js";

// Test-only ephemeral account (never funded).
const ACCOUNT_ID = Keypair.random().publicKey();

function dataEntryBase64(name: string, value: Uint8Array): string {
  return xdr.LedgerEntryData.data(
    new xdr.DataEntry({
      accountId: Keypair.fromPublicKey(ACCOUNT_ID).xdrPublicKey(),
      dataName: name,
      dataValue: Buffer.from(value),
      ext: xdr.DataEntryExt.v0(),
    }),
  ).toXdr("base64");
}

describe("DataEntry LedgerKey builder (ADR-0008 D2)", () => {
  it("round-trips ASCII, multibyte, and empty names through decodeLedgerKeyBase64", () => {
    for (const name of ["config", "project-meta", "héllo-✓", ""]) {
      const keyBase64 = buildDataLedgerKeyBase64(ACCOUNT_ID, name);
      expect(keyBase64).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
      expect(decodeLedgerKeyBase64(keyBase64)).toEqual({
        type: "data",
        accountId: ACCOUNT_ID,
        name,
      });
    }
  });

  it("enforces the 64-byte UTF-8 name bound by bytes, not characters", () => {
    expect(() => buildDataLedgerKeyBase64(ACCOUNT_ID, "a".repeat(64))).not.toThrow();
    expect(() => buildDataLedgerKeyBase64(ACCOUNT_ID, "a".repeat(65))).toThrow(
      InvalidInputError,
    );
    // "é" is 2 UTF-8 bytes: 33 characters is 66 bytes and must be rejected.
    expect(() => buildDataLedgerKeyBase64(ACCOUNT_ID, "é".repeat(32))).not.toThrow();
    expect(() => buildDataLedgerKeyBase64(ACCOUNT_ID, "é".repeat(33))).toThrow(
      InvalidInputError,
    );
  });

  it("rejects invalid account ids without echoing secret-shaped input", () => {
    for (const bad of ["not-a-key", "", `S${"B".repeat(55)}`]) {
      expect(() => buildDataLedgerKeyBase64(bad, "config")).toThrow(InvalidInputError);
    }
    try {
      buildDataLedgerKeyBase64(`S${"B".repeat(55)}`, "config");
      expect.unreachable();
    } catch (error) {
      expect((error as Error).message).not.toContain(`S${"B".repeat(55)}`);
    }
  });
});

describe("DataEntry decoder (ADR-0008 D2)", () => {
  it("decodes ASCII values with valueUtf8 present", () => {
    const decoded = decodeLedgerEntryDataBase64(
      dataEntryBase64("greeting", Buffer.from("hello", "utf8")),
    );
    expect(decoded).toEqual({
      type: "data",
      accountId: ACCOUNT_ID,
      name: "greeting",
      valueBase64: Buffer.from("hello", "utf8").toString("base64"),
      valueUtf8: "hello",
    });
    expect(decodeDataEntryBase64(dataEntryBase64("greeting", Buffer.from("hello")))).toEqual(
      decoded,
    );
  });

  it("preserves multibyte UTF-8 values losslessly", () => {
    const value = "héllo-✓";
    const decoded = decodeDataEntryBase64(
      dataEntryBase64("label", Buffer.from(value, "utf8")),
    );
    expect(decoded.valueUtf8).toBe(value);
    expect(Buffer.from(decoded.valueBase64, "base64").toString("utf8")).toBe(value);
  });

  it("decodes binary values with valueBase64 only and no valueUtf8", () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x00, 0x80]);
    const decoded = decodeDataEntryBase64(dataEntryBase64("blob", bytes));
    expect(decoded.type).toBe("data");
    expect(decoded.valueBase64).toBe(Buffer.from(bytes).toString("base64"));
    expect(decoded.valueUtf8).toBeUndefined();
    expect(decoded).not.toHaveProperty("valueUtf8");
  });

  it("decodes empty values with empty base64 and empty UTF-8", () => {
    const decoded = decodeDataEntryBase64(dataEntryBase64("empty", new Uint8Array()));
    expect(decoded.valueBase64).toBe("");
    expect(decoded.valueUtf8).toBe("");
  });

  it("claimableBalance keys now decode as their own variant (P7-03)", () => {
    const claimableKey = xdr.LedgerKey.claimableBalance(
      new xdr.LedgerKeyClaimableBalance({
        balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 2)),
      }),
    ).toXdr("base64");
    expect(decodeLedgerKeyBase64(claimableKey)).toEqual({
      type: "claimableBalance",
      balanceIdHex: `00000000${Buffer.alloc(32, 2).toString("hex")}`,
    });
  });
});
