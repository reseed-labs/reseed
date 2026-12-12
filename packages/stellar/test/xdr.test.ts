import { Address, Asset, Keypair, StrKey, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  InvalidInputError,
  UnsupportedLedgerEntryError,
  buildAccountLedgerKeyBase64,
  buildContractDataLedgerKeyBase64,
  buildContractInstanceLedgerKeyBase64,
  buildTrustlineLedgerKeyBase64,
  decodeAccountEntryBase64,
  decodeContractDataEntryBase64,
  decodeLedgerEntryDataBase64,
  decodeLedgerKeyBase64,
  decodeTrustlineEntryBase64,
  type ContractDataDurability,
  type ContractDataKeyInput,
  type IssuedAssetRef,
} from "../src/index.js";

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function flipNonZeroPaddingBits(canonicalBase64: string): string {
  if (canonicalBase64.endsWith("==")) {
    const idx = BASE64_ALPHABET.indexOf(canonicalBase64.charAt(canonicalBase64.length - 3));
    const corrupted = BASE64_ALPHABET.charAt(idx ^ 1);
    return `${canonicalBase64.slice(0, -3)}${corrupted}==`;
  }
  if (canonicalBase64.endsWith("=")) {
    const idx = BASE64_ALPHABET.indexOf(canonicalBase64.charAt(canonicalBase64.length - 2));
    const corrupted = BASE64_ALPHABET.charAt(idx ^ 1);
    return `${canonicalBase64.slice(0, -2)}${corrupted}=`;
  }
  throw new Error("Expected padded canonical base64 fixture.");
}

// Test-only keypair and contract helpers (ephemeral, never funded or committed).
function createTestContractId(seedByte: number): string {
  return StrKey.encodeContract(Buffer.alloc(32, seedByte));
}

function createSignedPayloadSignerKey(
  publicKey: xdr.PublicKey,
  payloadBytes: Uint8Array,
): xdr.SignerKey {
  return xdr.SignerKey.signerKeyTypeEd25519SignedPayload(
    new xdr.SignerKeyEd25519SignedPayload({
      ed25519: publicKey.ed25519,
      payload: payloadBytes,
    }),
  );
}

describe("packages/stellar XDR LedgerKey builders and decoder", () => {
  it("builds and round-trips account LedgerKey base64 XDR", () => {
    // Test-only ephemeral keypair.
    const accountId = Keypair.random().publicKey();
    const keyB64 = buildAccountLedgerKeyBase64(accountId);

    const sdkDecoded = xdr.LedgerKey.fromXdr(keyB64, "base64");
    expect(sdkDecoded.type).toBe("account");

    expect(decodeLedgerKeyBase64(keyB64)).toEqual({
      type: "account",
      accountId,
    });
  });

  it("builds and round-trips trustline LedgerKey base64 XDR for alphanum4 and alphanum12 assets", () => {
    // Test-only ephemeral keypairs.
    const accountId = Keypair.random().publicKey();
    const issuerId = Keypair.random().publicKey();

    for (const code of ["USDC", "LONGASSET12"]) {
      const keyB64 = buildTrustlineLedgerKeyBase64(accountId, {
        type: "issued",
        code,
        issuer: issuerId,
      });

      const sdkDecoded = xdr.LedgerKey.fromXdr(keyB64, "base64");
      expect(sdkDecoded.type).toBe("trustline");

      expect(decodeLedgerKeyBase64(keyB64)).toEqual({
        type: "trustline",
        accountId,
        asset: {
          type: "issued",
          code,
          issuer: issuerId,
        },
      });
    }
  });

  it("builds and round-trips contractData LedgerKey base64 XDR (instance, symbol, rawKeyXdr)", () => {
    // Test-only deterministic contract ID.
    const contractId = createTestContractId(7);

    const instanceB64 = buildContractInstanceLedgerKeyBase64(contractId);
    expect(instanceB64).toBe(
      buildContractDataLedgerKeyBase64(contractId, { kind: "instance" }),
    );
    expect(decodeLedgerKeyBase64(instanceB64)).toEqual({
      type: "contractData",
      contractId,
      durability: "persistent",
      keyType: "scvLedgerKeyContractInstance",
      keyXdr: xdr.ScVal.scvLedgerKeyContractInstance().toXdr("base64"),
    });

    const symbolB64 = buildContractDataLedgerKeyBase64(contractId, {
      kind: "symbol",
      symbol: "Admin",
      durability: "temporary",
    });
    expect(decodeLedgerKeyBase64(symbolB64)).toEqual({
      type: "contractData",
      contractId,
      durability: "temporary",
      keyType: "scvSymbol",
      keyXdr: xdr.ScVal.scvSymbol("Admin").toXdr("base64"),
    });

    const rawScValB64 = xdr.ScVal.scvU32(42).toXdr("base64");
    const rawKeyB64 = buildContractDataLedgerKeyBase64(contractId, {
      kind: "rawKeyXdr",
      keyScValBase64: rawScValB64,
      durability: "persistent",
    });
    expect(decodeLedgerKeyBase64(rawKeyB64)).toEqual({
      type: "contractData",
      contractId,
      durability: "persistent",
      keyType: "scvU32",
      keyXdr: rawScValB64,
    });
  });

  it("rejects invalid account IDs, secret seeds, contract IDs, assets, and symbols without leaking secrets", () => {
    // Test-only ephemeral keypair & secret string to assert redaction.
    const kp = Keypair.random();
    const secret = kp.secret();

    expect(() => buildAccountLedgerKeyBase64("not-a-key")).toThrow(InvalidInputError);

    let secretErr: unknown;
    try {
      buildAccountLedgerKeyBase64(secret);
    } catch (error) {
      secretErr = error;
    }
    expect(secretErr).toBeInstanceOf(InvalidInputError);
    expect((secretErr as Error).message).not.toContain(secret);

    expect(() =>
      buildTrustlineLedgerKeyBase64(kp.publicKey(), {
        type: "issued",
        code: "TOOLONGCODE13",
        issuer: kp.publicKey(),
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildTrustlineLedgerKeyBase64(kp.publicKey(), {
        type: "issued",
        code: "USDC",
        issuer: secret,
      }),
    ).toThrow(InvalidInputError);

    expect(() => buildContractInstanceLedgerKeyBase64(kp.publicKey())).toThrow(InvalidInputError);
    expect(() =>
      buildContractDataLedgerKeyBase64(createTestContractId(1), {
        kind: "symbol",
        symbol: "",
        durability: "persistent",
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildContractDataLedgerKeyBase64(createTestContractId(1), {
        kind: "symbol",
        symbol: "a".repeat(33),
        durability: "persistent",
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildContractDataLedgerKeyBase64(createTestContractId(1), {
        kind: "rawKeyXdr",
        keyScValBase64: "not-valid-base64!",
        durability: "persistent",
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildContractDataLedgerKeyBase64(createTestContractId(1), {
        kind: "rawKeyXdr",
        keyScValBase64: Buffer.from([1, 2, 3]).toString("base64"),
        durability: "persistent",
      }),
    ).toThrow(InvalidInputError);
  });

  it("validates runtime durability and rejects malformed inputs with sanitized InvalidInputError", () => {
    // Test-only ephemeral keypair, secret seed, and contract ID.
    const kp = Keypair.random();
    const secret = kp.secret();
    const contractId = createTestContractId(2);
    const validScValB64 = xdr.ScVal.scvU32(42).toXdr("base64");

    for (const badDurability of [
      "invalid",
      "PERSISTENT",
      "Temporary",
      "",
      undefined,
      null,
      123,
    ]) {
      expect(() =>
        buildContractDataLedgerKeyBase64(contractId, {
          kind: "symbol",
          symbol: "Admin",
          durability: badDurability as ContractDataDurability,
        }),
      ).toThrow(InvalidInputError);

      expect(() =>
        buildContractDataLedgerKeyBase64(contractId, {
          kind: "rawKeyXdr",
          keyScValBase64: validScValB64,
          durability: badDurability as ContractDataDurability,
        }),
      ).toThrow(InvalidInputError);
    }

    expect(() =>
      buildContractDataLedgerKeyBase64(contractId, { kind: "unknown" } as unknown as ContractDataKeyInput),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildContractDataLedgerKeyBase64(contractId, null as unknown as ContractDataKeyInput),
    ).toThrow(InvalidInputError);
    expect(() =>
      buildTrustlineLedgerKeyBase64(kp.publicKey(), { type: "native" } as unknown as IssuedAssetRef),
    ).toThrow(InvalidInputError);

    const maliciousMalformedInputs = [
      secret,
      `Bearer ${secret}`,
      `https://user:${secret}@rpc.example.org?token=${secret}`,
    ];
    for (const bad of maliciousMalformedInputs) {
      for (const fn of [
        () => buildAccountLedgerKeyBase64(bad),
        () => buildContractInstanceLedgerKeyBase64(bad),
        () =>
          buildTrustlineLedgerKeyBase64(kp.publicKey(), {
            type: "issued",
            code: bad,
            issuer: kp.publicKey(),
          }),
        () =>
          buildContractDataLedgerKeyBase64(contractId, {
            kind: "rawKeyXdr",
            keyScValBase64: bad,
            durability: "persistent",
          }),
        () => decodeLedgerKeyBase64(bad),
        () => decodeLedgerEntryDataBase64(bad),
        () => decodeAccountEntryBase64(bad),
        () => decodeTrustlineEntryBase64(bad),
        () => decodeContractDataEntryBase64(bad),
      ]) {
        let caught: unknown;
        try {
          fn();
        } catch (error) {
          caught = error;
        }
        expect(caught).toBeInstanceOf(InvalidInputError);
        const err = caught as InvalidInputError;
        expect(err.message).not.toContain(secret);
        expect(err.cause).toBeUndefined();
      }
    }
  });

  it("rejects non-canonical Base64, malformed base64, truncated XDR, and trailing-byte XDR", () => {
    // Test-only ephemeral keypair and contract ID.
    const kp = Keypair.random();
    const contractId = createTestContractId(3);
    const validKeyB64 = buildAccountLedgerKeyBase64(kp.publicKey());
    const validKeyBytes = Buffer.from(validKeyB64, "base64");
    const validScValB64 = xdr.ScVal.scvU32(42).toXdr("base64"); // 8 bytes -> single "=" padding
    const validAccountEntryB64 = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: kp.xdrPublicKey(),
        balance: 100n,
        seqNum: 1n,
        numSubEntries: 0,
        inflationDest: null,
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    ).toXdr("base64");
    const validTrustlineEntryB64 = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId: kp.xdrPublicKey(),
        asset: xdr.TrustLineAsset.assetTypeNative(),
        balance: 0n,
        limit: 100n,
        flags: 0,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    ).toXdr("base64");
    const validContractEntryB64 = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvSymbol("k"),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvU32(1),
      }),
    ).toXdr("base64");

    const nonCanonicalCasesFor = (canonical: string): string[] => {
      const urlSafe = canonical.replace(/\+/g, "-").replace(/\//g, "_");
      const urlSafeTarget = urlSafe === canonical ? `${canonical.slice(0, -2)}-_` : urlSafe;
      const cases = [
        ` ${canonical}`,
        `${canonical}\n`,
        `${canonical.slice(0, 4)} ${canonical.slice(4)}`,
        `${canonical}=`,
        `${canonical.slice(0, -1)}===`,
        urlSafeTarget,
      ];
      if (canonical.endsWith("=")) {
        cases.push(canonical.replace(/=+$/, ""));
        cases.push(flipNonZeroPaddingBits(canonical));
      }
      return cases;
    };

    for (const bad of nonCanonicalCasesFor(validKeyB64)) {
      expect(() => decodeLedgerKeyBase64(bad)).toThrow(InvalidInputError);
    }
    for (const bad of nonCanonicalCasesFor(validScValB64)) {
      expect(() =>
        buildContractDataLedgerKeyBase64(contractId, {
          kind: "rawKeyXdr",
          keyScValBase64: bad,
          durability: "persistent",
        }),
      ).toThrow(InvalidInputError);
    }
    for (const bad of nonCanonicalCasesFor(validAccountEntryB64)) {
      expect(() => decodeLedgerEntryDataBase64(bad)).toThrow(InvalidInputError);
      expect(() => decodeAccountEntryBase64(bad)).toThrow(InvalidInputError);
    }
    for (const bad of nonCanonicalCasesFor(validTrustlineEntryB64)) {
      expect(() => decodeTrustlineEntryBase64(bad)).toThrow(InvalidInputError);
    }
    for (const bad of nonCanonicalCasesFor(validContractEntryB64)) {
      expect(() => decodeContractDataEntryBase64(bad)).toThrow(InvalidInputError);
    }

    // Confirm flipNonZeroPaddingBits handles both "==" and "=" even when payload size is exact 3-byte multiple.
    const twoPadB64 = Buffer.from([1, 2, 3, 4]).toString("base64");
    const onePadB64 = Buffer.from([1, 2]).toString("base64");
    for (const bad of [flipNonZeroPaddingBits(twoPadB64), flipNonZeroPaddingBits(onePadB64)]) {
      expect(() => decodeLedgerKeyBase64(bad)).toThrow(InvalidInputError);
      expect(() => decodeLedgerEntryDataBase64(bad)).toThrow(InvalidInputError);
    }

    const truncated = validKeyBytes.subarray(0, 8).toString("base64");
    const trailingBytes = Buffer.concat([validKeyBytes, Buffer.from([0x01, 0x02])]).toString(
      "base64",
    );

    for (const bad of ["", "   ", "not-base64!", "abcd=", truncated, trailingBytes]) {
      expect(() => decodeLedgerKeyBase64(bad)).toThrow(InvalidInputError);
      expect(() => decodeLedgerEntryDataBase64(bad)).toThrow(InvalidInputError);
    }
  });

  it("throws UnsupportedLedgerEntryError for unsupported LedgerKey variants", () => {
    // Test-only ephemeral keypair.
    const kp = Keypair.random();
    const unsupportedKeys: readonly xdr.LedgerKey[] = [
      xdr.LedgerKey.offer(
        new xdr.LedgerKeyOffer({
          sellerId: kp.xdrPublicKey(),
          offerId: 1n,
        }),
      ),
      xdr.LedgerKey.claimableBalance(
        new xdr.LedgerKeyClaimableBalance({
          balanceId: xdr.ClaimableBalanceId.claimableBalanceIdTypeV0(Buffer.alloc(32, 2)),
        }),
      ),
      xdr.LedgerKey.liquidityPool(
        new xdr.LedgerKeyLiquidityPool({
          liquidityPoolId: xdr.PoolId.fromXdrObject(Buffer.alloc(32, 3)),
        }),
      ),
      xdr.LedgerKey.contractCode(
        new xdr.LedgerKeyContractCode({
          hash: Buffer.alloc(32, 4),
        }),
      ),
      xdr.LedgerKey.configSetting(
        new xdr.LedgerKeyConfigSetting({
          configSettingId: xdr.ConfigSettingId.configSettingContractMaxSizeBytes,
        }),
      ),
      xdr.LedgerKey.ttl(
        new xdr.LedgerKeyTtl({
          keyHash: Buffer.alloc(32, 5),
        }),
      ),
      xdr.LedgerKey.trustline(
        new xdr.LedgerKeyTrustLine({
          accountId: kp.xdrPublicKey(),
          asset: xdr.TrustLineAsset.assetTypePoolShare(xdr.PoolId.fromXdrObject(Buffer.alloc(32, 6))),
        }),
      ),
    ];

    for (const key of unsupportedKeys) {
      expect(() => decodeLedgerKeyBase64(key.toXdr("base64"))).toThrow(
        UnsupportedLedgerEntryError,
      );
    }
  });
});

describe("packages/stellar XDR LedgerEntryData decoders", () => {
  it("decodes AccountEntry including thresholds and all four signer key types", () => {
    // Test-only ephemeral keypairs (master + co-signer).
    const accountKp = Keypair.random();
    const cosignerKp = Keypair.random();
    const preAuthHash = Buffer.alloc(32, 0x11);
    const sha256Hash = Buffer.alloc(32, 0x22);
    const signedPayloadBytes = Buffer.from("reseed-test-payload", "utf8");

    const signedPayloadKey = createSignedPayloadSignerKey(
      cosignerKp.xdrPublicKey(),
      signedPayloadBytes,
    );
    const expectedSignedPayloadStrKey = StrKey.encodeSignedPayload(
      signedPayloadKey.value.toXdr(),
    );

    const accountEntryB64 = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: accountKp.xdrPublicKey(),
        balance: 1000000000n,
        seqNum: 42n,
        numSubEntries: 3,
        inflationDest: null,
        flags: 1,
        homeDomain: "reseed.example",
        thresholds: Buffer.from([10, 1, 5, 8]),
        signers: [
          new xdr.Signer({
            key: xdr.SignerKey.signerKeyTypeEd25519(cosignerKp.rawPublicKey()),
            weight: 2,
          }),
          new xdr.Signer({
            key: xdr.SignerKey.signerKeyTypePreAuthTx(preAuthHash),
            weight: 3,
          }),
          new xdr.Signer({
            key: xdr.SignerKey.signerKeyTypeHashX(sha256Hash),
            weight: 4,
          }),
          new xdr.Signer({
            key: signedPayloadKey,
            weight: 5,
          }),
        ],
        ext: xdr.AccountEntryExt.v0(),
      }),
    ).toXdr("base64");

    const expected = {
      type: "account",
      accountId: accountKp.publicKey(),
      balanceStroops: "1000000000",
      sequence: "42",
      numSubEntries: 3,
      inflationDest: null,
      flags: 1,
      homeDomain: "reseed.example",
      thresholds: {
        masterWeight: 10,
        low: 1,
        medium: 5,
        high: 8,
      },
      signers: [
        { type: "ed25519", key: cosignerKp.publicKey(), weight: 2 },
        { type: "preAuthTx", key: StrKey.encodePreAuthTx(preAuthHash), weight: 3 },
        { type: "sha256Hash", key: StrKey.encodeSha256Hash(sha256Hash), weight: 4 },
        { type: "signedPayload", key: expectedSignedPayloadStrKey, weight: 5 },
      ],
    } as const;

    expect(decodeAccountEntryBase64(accountEntryB64)).toEqual(expected);
    expect(decodeLedgerEntryDataBase64(accountEntryB64)).toEqual(expected);

    // Explicitly verify non-null inflationDest decoding as G... StrKey (while null stays null).
    const inflationDestKp = Keypair.random();
    const withInflationB64 = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: accountKp.xdrPublicKey(),
        balance: 500000000n,
        seqNum: 43n,
        numSubEntries: 0,
        inflationDest: inflationDestKp.xdrPublicKey(),
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    ).toXdr("base64");

    const decodedWithInflation = decodeAccountEntryBase64(withInflationB64);
    expect(decodedWithInflation.inflationDest).toBe(inflationDestKp.publicKey());
    expect(decodeLedgerEntryDataBase64(withInflationB64)).toEqual(decodedWithInflation);
  });

  it("decodes TrustLineEntry for alphanum4, alphanum12, and native assets", () => {
    // Test-only ephemeral keypairs.
    const holderKp = Keypair.random();
    const issuerKp = Keypair.random();

    for (const code of ["USDC", "RESEEDTOKEN1"]) {
      const trustlineB64 = xdr.LedgerEntryData.trustline(
        new xdr.TrustLineEntry({
          accountId: holderKp.xdrPublicKey(),
          asset: new Asset(code, issuerKp.publicKey()).toTrustLineXdrObject(),
          balance: 25000000n,
          limit: 9223372036854775807n,
          flags: 1,
          ext: xdr.TrustLineEntryExt.v0(),
        }),
      ).toXdr("base64");

      const expected = {
        type: "trustline",
        accountId: holderKp.publicKey(),
        asset: {
          type: "issued",
          code,
          issuer: issuerKp.publicKey(),
        },
        balanceStroops: "25000000",
        limitStroops: "9223372036854775807",
        flags: 1,
      } as const;

      expect(decodeTrustlineEntryBase64(trustlineB64)).toEqual(expected);
      expect(decodeLedgerEntryDataBase64(trustlineB64)).toEqual(expected);
    }

    const nativeTrustlineB64 = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId: holderKp.xdrPublicKey(),
        asset: xdr.TrustLineAsset.assetTypeNative(),
        balance: 500n,
        limit: 1000n,
        flags: 0,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    ).toXdr("base64");

    expect(decodeTrustlineEntryBase64(nativeTrustlineB64)).toEqual({
      type: "trustline",
      accountId: holderKp.publicKey(),
      asset: { type: "native" },
      balanceStroops: "500",
      limitStroops: "1000",
      flags: 0,
    });
  });

  it("decodes ContractDataEntry for SAC, WASM, externalRef instances and non-instance entries", () => {
    // Test-only contract IDs.
    const contractId = createTestContractId(0x31);
    const ownerContractId = createTestContractId(0x42);
    const wasmHash = Buffer.alloc(32, 0xaa);

    const sacInstanceB64 = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableStellarAsset(),
            storage: null,
          }),
        ),
      }),
    ).toXdr("base64");

    const decodedSac = decodeContractDataEntryBase64(sacInstanceB64);
    expect(decodedSac.type).toBe("contractData");
    expect(decodedSac.contractId).toBe(contractId);
    expect(decodedSac.durability).toBe("persistent");
    expect(decodedSac.keyType).toBe("scvLedgerKeyContractInstance");
    expect(decodedSac.valType).toBe("scvContractInstance");
    expect(decodedSac.instance).toEqual({
      executable: { type: "stellarAsset" },
    });
    expect(decodeLedgerEntryDataBase64(sacInstanceB64)).toEqual(decodedSac);

    const wasmInstanceB64 = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(wasmHash),
            storage: null,
          }),
        ),
      }),
    ).toXdr("base64");

    expect(decodeContractDataEntryBase64(wasmInstanceB64).instance).toEqual({
      executable: { type: "wasm", wasmHashHex: wasmHash.toString("hex") },
    });

    const externalRefB64 = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent,
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableExternalRef(
              new xdr.ContractExecutableExternalRef({
                executableOwner: Address.fromString(ownerContractId).toScAddress(),
                tag: "reseed-test",
              }),
            ),
            storage: null,
          }),
        ),
      }),
    ).toXdr("base64");

    expect(decodeContractDataEntryBase64(externalRefB64).instance).toEqual({
      executable: { type: "externalRef", ownerContractId },
    });

    const symbolKey = xdr.ScVal.scvSymbol("AssetInfo");
    const symbolVal = xdr.ScVal.scvU32(99);
    const symbolEntryB64 = xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: xdr.ExtensionPoint.v0(),
        contract: Address.fromString(contractId).toScAddress(),
        key: symbolKey,
        durability: xdr.ContractDataDurability.temporary,
        val: symbolVal,
      }),
    ).toXdr("base64");

    const decodedSymbol = decodeContractDataEntryBase64(symbolEntryB64);
    expect(decodedSymbol).toEqual({
      type: "contractData",
      contractId,
      durability: "temporary",
      keyType: "scvSymbol",
      keyXdr: symbolKey.toXdr("base64"),
      valType: "scvU32",
      valXdr: symbolVal.toXdr("base64"),
    });
    expect("instance" in decodedSymbol).toBe(false);
  });

  it("throws UnsupportedLedgerEntryError on unsupported LedgerEntryData variants and type mismatches", () => {
    // Test-only ephemeral keypair.
    const kp = Keypair.random();

    const unsupportedEntries: readonly xdr.LedgerEntryData[] = [
      xdr.LedgerEntryData.offer(
        new xdr.OfferEntry({
          sellerId: kp.xdrPublicKey(),
          offerId: 1n,
          selling: Asset.native().toXdrObject(),
          buying: new Asset("USDC", kp.publicKey()).toXdrObject(),
          amount: 100n,
          price: new xdr.Price({ n: 1, d: 1 }),
          flags: 0,
          ext: xdr.OfferEntryExt.v0(),
        }),
      ),
      xdr.LedgerEntryData.claimableBalance(
        xdr.ClaimableBalanceEntry.fromXdrObject({
          balanceId: { type: 0, v0: Buffer.alloc(32, 1) },
          claimants: [],
          asset: { type: 0 },
          amount: 100n,
          ext: { v: 0 },
        }),
      ),
      xdr.LedgerEntryData.liquidityPool(
        xdr.LiquidityPoolEntry.fromXdrObject({
          liquidityPoolId: Buffer.alloc(32, 2),
          body: {
            type: 0,
            constantProduct: {
              params: {
                assetA: { type: 0 },
                assetB: { type: 0 },
                fee: 30,
              },
              reserveA: 0n,
              reserveB: 0n,
              totalPoolShares: 0n,
              poolSharesTrustLineCount: 0n,
            },
          },
        }),
      ),
      xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({
          ext: xdr.ContractCodeEntryExt.v0(),
          hash: Buffer.alloc(32, 3),
          code: Buffer.from([0x00, 0x61, 0x73, 0x6d]),
        }),
      ),
      xdr.LedgerEntryData.configSetting(
        xdr.ConfigSettingEntry.fromXdrObject({
          configSettingID: 0,
          contractMaxSizeBytes: 65536,
        }),
      ),
      xdr.LedgerEntryData.ttl(
        new xdr.TtlEntry({
          keyHash: Buffer.alloc(32, 4),
          liveUntilLedgerSeq: 1000,
        }),
      ),
      xdr.LedgerEntryData.trustline(
        new xdr.TrustLineEntry({
          accountId: kp.xdrPublicKey(),
          asset: xdr.TrustLineAsset.assetTypePoolShare(xdr.PoolId.fromXdrObject(Buffer.alloc(32, 5))),
          balance: 10n,
          limit: 100n,
          flags: 0,
          ext: xdr.TrustLineEntryExt.v0(),
        }),
      ),
    ];

    for (const entry of unsupportedEntries) {
      expect(() => decodeLedgerEntryDataBase64(entry.toXdr("base64"))).toThrow(
        UnsupportedLedgerEntryError,
      );
    }

    const accountB64 = xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId: kp.xdrPublicKey(),
        balance: 100n,
        seqNum: 1n,
        numSubEntries: 0,
        inflationDest: null,
        flags: 0,
        homeDomain: "",
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: xdr.AccountEntryExt.v0(),
      }),
    ).toXdr("base64");

    const trustlineB64 = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId: kp.xdrPublicKey(),
        asset: xdr.TrustLineAsset.assetTypeNative(),
        balance: 0n,
        limit: 100n,
        flags: 0,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    ).toXdr("base64");

    expect(() => decodeAccountEntryBase64(trustlineB64)).toThrow(UnsupportedLedgerEntryError);
    expect(() => decodeTrustlineEntryBase64(accountB64)).toThrow(UnsupportedLedgerEntryError);
    expect(() => decodeContractDataEntryBase64(accountB64)).toThrow(UnsupportedLedgerEntryError);

    // Corrupted inner TrustLine asset code (all NUL bytes) must raise InvalidInputError, not raw SDK Error.
    const badAssetTrustlineB64 = xdr.LedgerEntryData.trustline(
      new xdr.TrustLineEntry({
        accountId: kp.xdrPublicKey(),
        asset: xdr.TrustLineAsset.assetTypeCreditAlphanum4(
          new xdr.AlphaNum4({
            assetCode: Buffer.alloc(4, 0),
            issuer: kp.xdrPublicKey(),
          }),
        ),
        balance: 0n,
        limit: 100n,
        flags: 0,
        ext: xdr.TrustLineEntryExt.v0(),
      }),
    ).toXdr("base64");
    expect(() => decodeTrustlineEntryBase64(badAssetTrustlineB64)).toThrow(InvalidInputError);
  });
});
