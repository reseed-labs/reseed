import { Address, Asset, Keypair, Networks, StrKey, hash, xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import * as stellarPublicBarrel from "../src/index.js";
import {
  InvalidInputError,
  MainnetRefusedError,
  RESEED_KDF_VERSION,
  UnsupportedNetworkError,
  deriveAccountPublicKey,
  deriveContractId,
  deriveContractSalt,
  deriveSacId,
  type SupportedNetwork,
} from "../src/index.js";
import { deriveEd25519KeypairInternal } from "../src/derivation.js";

// Test-only root seed vector defined in docs/adr/0001-phase1-plan.md (§3.2).
// Never use for mainnet or production funds.
const ADR_0001_TEST_VECTOR_SEED = "reseed-test-only-seed-vector-do-not-use-in-prod";

describe("packages/stellar reseed-kdf-v1 deterministic derivation", () => {
  it("does not count surrounding whitespace toward the minimum test-root length", () => {
    const input = { network: "quickstart", alias: "alice" } as const;
    const rootSeed = `  ${"x".repeat(15)}  `;
    expect(() => deriveAccountPublicKey({ ...input, rootSeed })).toThrow(InvalidInputError);
  });

  it("keeps the original root bytes for valid test inputs", () => {
    const input = { network: "quickstart", alias: "alice" } as const;
    const plain = deriveAccountPublicKey({ ...input, rootSeed: ADR_0001_TEST_VECTOR_SEED });
    const padded = deriveAccountPublicKey({ ...input, rootSeed: ` ${ADR_0001_TEST_VECTOR_SEED} ` });
    expect(padded.publicKey).not.toBe(plain.publicKey);
  });

  it("reproduces every ADR 0001 §3.2 test vector deterministically", () => {
    const vectors: readonly {
      network: SupportedNetwork;
      alias: string;
      expectedPublicKey: string;
      expectedSaltHex: string;
    }[] = [
      {
        network: "quickstart",
        alias: "deployer",
        expectedPublicKey: "GAEM3PBNCSM6QLN2MQSWEW737U3CP57DEGSIVFIDNOKBVHLCVC5D4Y2Z",
        expectedSaltHex:
          "a4db064f2ca37a96766f6dfd5750fa59b746af69d6c5c794a5a93362b48671f1",
      },
      {
        network: "testnet",
        alias: "deployer",
        expectedPublicKey: "GABZN525YJF4BRAOIWFOIB2AHKQVFPOWCT7GR7MY5AHBY4SXLFFBE2NA",
        expectedSaltHex:
          "a21b3277b267ffa4fb8c62b4ee79088e72f91aa8f700e5b87528fa5d857d8460",
      },
      {
        network: "quickstart",
        alias: "issuer",
        expectedPublicKey: "GCNFFIS7FCH5WQVNC2UIRWO6BAZHWJF6NCOAK3SCGIHSR5LHIWGQCP2A",
        expectedSaltHex:
          "1e78b41f28b793f2dd558697e6990c1ed9e638d1ced2360115aeff3d4a59631c",
      },
    ];

    for (const vector of vectors) {
      const identity = deriveAccountPublicKey({
        rootSeed: ADR_0001_TEST_VECTOR_SEED,
        network: vector.network,
        alias: vector.alias,
      });
      expect(identity).toEqual({
        kdfVersion: RESEED_KDF_VERSION,
        network: vector.network,
        alias: vector.alias,
        publicKey: vector.expectedPublicKey,
      });

      const salt = deriveContractSalt({
        rootSeed: ADR_0001_TEST_VECTOR_SEED,
        network: vector.network,
        alias: vector.alias,
      });
      expect(salt).toEqual({
        kdfVersion: RESEED_KDF_VERSION,
        network: vector.network,
        alias: vector.alias,
        saltHex: vector.expectedSaltHex,
      });

      // Verify internal Keypair derivation matches and can sign/verify payloads in memory.
      const internalKeypair = deriveEd25519KeypairInternal({
        rootSeed: ADR_0001_TEST_VECTOR_SEED,
        network: vector.network,
        alias: vector.alias,
      });
      expect(internalKeypair.publicKey()).toBe(vector.expectedPublicKey);
      expect(internalKeypair.canSign()).toBe(true);
      const payload = Buffer.from("reseed-sign-check", "utf8");
      const signature = internalKeypair.sign(payload);
      expect(internalKeypair.verify(payload, signature)).toBe(true);
    }
  });

  it("isolates derived keys and salts across quickstart, testnet, and futurenet", () => {
    const networks: readonly SupportedNetwork[] = ["quickstart", "testnet", "futurenet"];
    const publicKeys = networks.map(
      (network) =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network,
          alias: "deployer",
        }).publicKey,
    );
    const salts = networks.map(
      (network) =>
        deriveContractSalt({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network,
          alias: "deployer",
        }).saltHex,
    );

    expect(new Set(publicKeys).size).toBe(3);
    expect(new Set(salts).size).toBe(3);
  });

  it("isolates derived keys and salts across distinct aliases", () => {
    const aliases = ["a", "deployer", "issuer", "deployer-1", "a".repeat(64)];
    const publicKeys = aliases.map(
      (alias) =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: "futurenet",
          alias,
        }).publicKey,
    );
    const salts = aliases.map(
      (alias) =>
        deriveContractSalt({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: "futurenet",
          alias,
        }).saltHex,
    );

    expect(new Set(publicKeys).size).toBe(aliases.length);
    expect(new Set(salts).size).toBe(aliases.length);
  });

  it("is strictly repeatable across multiple invocations", () => {
    const runs = Array.from({ length: 5 }, () => ({
      account: deriveAccountPublicKey({
        rootSeed: ADR_0001_TEST_VECTOR_SEED,
        network: "testnet",
        alias: "treasury-1",
      }),
      salt: deriveContractSalt({
        rootSeed: ADR_0001_TEST_VECTOR_SEED,
        network: "testnet",
        alias: "treasury-1",
      }),
    }));

    for (const run of runs.slice(1)) {
      expect(run).toEqual(runs[0]);
    }
  });

  it("derives deterministic Contract IDs matching Stellar HashIdPreimage across deployers, salts, and networks", () => {
    const deployer = deriveAccountPublicKey({
      rootSeed: ADR_0001_TEST_VECTOR_SEED,
      network: "quickstart",
      alias: "deployer",
    }).publicKey;
    const salt = deriveContractSalt({
      rootSeed: ADR_0001_TEST_VECTOR_SEED,
      network: "quickstart",
      alias: "deployer",
    }).saltHex;

    const derived = deriveContractId({
      network: "quickstart",
      deployerAddress: deployer,
      saltHex: salt.toUpperCase(),
    });
    expect(derived.saltHex).toBe(salt);
    expect(StrKey.isValidContract(derived.contractId)).toBe(true);

    // Cross-check directly against SDK XDR HashIdPreimage encoding.
    const expectedId = StrKey.encodeContract(
      hash(
        xdr.HashIdPreimage.envelopeTypeContractId(
          new xdr.HashIdPreimageContractId({
            networkId: hash(Networks.STANDALONE),
            contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
              new xdr.ContractIdPreimageFromAddress({
                address: Address.fromString(deployer).toScAddress(),
                salt: Buffer.from(salt, "hex"),
              }),
            ),
          }),
        ).toXdr(),
      ),
    );
    expect(derived.contractId).toBe(expectedId);
    expect(
      deriveContractId({
        network: "quickstart",
        deployerAddress: deployer,
        saltHex: salt,
      }),
    ).toEqual(derived);

    const onTestnet = deriveContractId({
      network: "testnet",
      deployerAddress: deployer,
      saltHex: salt,
    });
    const onFuturenet = deriveContractId({
      network: "futurenet",
      deployerAddress: deployer,
      saltHex: salt,
    });
    expect(new Set([derived.contractId, onTestnet.contractId, onFuturenet.contractId]).size).toBe(
      3,
    );

    // Also supports C... contract addresses as deployers (factory pattern).
    const contractDeployer = deriveContractId({
      network: "testnet",
      deployerAddress: onTestnet.contractId,
      saltHex: salt,
    });
    expect(StrKey.isValidContract(contractDeployer.contractId)).toBe(true);
    expect(contractDeployer.contractId).not.toBe(onTestnet.contractId);
  });

  it("derives deterministic SAC IDs matching Asset.contractId(networkPassphrase) for native and issued assets", () => {
    const issuer = deriveAccountPublicKey({
      rootSeed: ADR_0001_TEST_VECTOR_SEED,
      network: "quickstart",
      alias: "issuer",
    }).publicKey;

    const nativeQuickstart = deriveSacId({
      network: "quickstart",
      asset: { type: "native" },
    });
    expect(nativeQuickstart).toEqual({
      network: "quickstart",
      asset: { type: "native" },
      contractId: Asset.native().contractId(Networks.STANDALONE),
    });

    const usdcTestnet = deriveSacId({
      network: "testnet",
      asset: { type: "issued", code: "USDC", issuer },
    });
    expect(usdcTestnet).toEqual({
      network: "testnet",
      asset: { type: "issued", code: "USDC", issuer },
      contractId: new Asset("USDC", issuer).contractId(Networks.TESTNET),
    });

    const longAssetFuturenet = deriveSacId({
      network: "futurenet",
      asset: { type: "issued", code: "RESEEDASSET1", issuer },
    });
    expect(longAssetFuturenet).toEqual({
      network: "futurenet",
      asset: { type: "issued", code: "RESEEDASSET1", issuer },
      contractId: new Asset("RESEEDASSET1", issuer).contractId(Networks.FUTURENET),
    });

    // Different networks produce distinct SAC IDs for the same asset.
    const usdcQuickstart = deriveSacId({
      network: "quickstart",
      asset: { type: "issued", code: "USDC", issuer },
    });
    expect(usdcQuickstart.contractId).not.toBe(usdcTestnet.contractId);
  });

  it("rejects invalid root seeds, aliases, deployer addresses, salts, and assets", () => {
    // Test-only ephemeral Stellar secret key used strictly for rejection assertions.
    const stellarSecret = Keypair.random().secret();

    for (const badSeed of [
      "",
      "                ",
      "short-seed-15bb", // 15 bytes (< 16 minimum)
      "12345678901234", // 14 bytes
      stellarSecret,
      `  ${stellarSecret}  `,
    ]) {
      expect(() =>
        deriveAccountPublicKey({
          rootSeed: badSeed,
          network: "quickstart",
          alias: "deployer",
        }),
      ).toThrow(InvalidInputError);

      expect(() =>
        deriveContractSalt({
          rootSeed: badSeed,
          network: "quickstart",
          alias: "deployer",
        }),
      ).toThrow(InvalidInputError);
    }

    // 16-byte UTF-8 boundary succeeds.
    expect(
      StrKey.isValidEd25519PublicKey(
        deriveAccountPublicKey({
          rootSeed: "exact-16-bytes!!",
          network: "quickstart",
          alias: "deployer",
        }).publicKey,
      ),
    ).toBe(true);

    for (const badAlias of [
      "",
      "Deployer",
      "1deployer",
      "-deployer",
      "bad:alias",
      "bad_alias",
      "bad alias",
      "a".repeat(65),
    ]) {
      expect(() =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: "quickstart",
          alias: badAlias,
        }),
      ).toThrow(InvalidInputError);

      expect(() =>
        deriveContractSalt({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: "quickstart",
          alias: badAlias,
        }),
      ).toThrow(InvalidInputError);
    }

    for (const badSalt of ["", "abcd", "z".repeat(64), "a".repeat(63), "a".repeat(65)]) {
      expect(() =>
        deriveContractId({
          network: "quickstart",
          deployerAddress: Keypair.random().publicKey(),
          saltHex: badSalt,
        }),
      ).toThrow(InvalidInputError);
    }

    for (const badDeployer of ["", "not-a-key", stellarSecret]) {
      expect(() =>
        deriveContractId({
          network: "quickstart",
          deployerAddress: badDeployer,
          saltHex: "a".repeat(64),
        }),
      ).toThrow(InvalidInputError);
    }

    expect(() =>
      deriveSacId({
        network: "testnet",
        asset: { type: "issued", code: "TOOLONGCODE13", issuer: Keypair.random().publicKey() },
      }),
    ).toThrow(InvalidInputError);
    expect(() =>
      deriveSacId({
        network: "testnet",
        asset: { type: "issued", code: "USDC", issuer: stellarSecret },
      }),
    ).toThrow(InvalidInputError);
  });

  it("refuses mainnet variants and rejects unsupported networks", () => {
    const validDeployer = Keypair.random().publicKey();
    const validSalt = "0".repeat(64);

    for (const mainnetName of ["mainnet", "pubnet", "public", "MAINNET", "Pubnet"]) {
      expect(() =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: mainnetName as SupportedNetwork,
          alias: "deployer",
        }),
      ).toThrow(MainnetRefusedError);

      expect(() =>
        deriveContractSalt({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: mainnetName as SupportedNetwork,
          alias: "deployer",
        }),
      ).toThrow(MainnetRefusedError);

      expect(() =>
        deriveContractId({
          network: mainnetName as SupportedNetwork,
          deployerAddress: validDeployer,
          saltHex: validSalt,
        }),
      ).toThrow(MainnetRefusedError);

      expect(() =>
        deriveSacId({
          network: mainnetName as SupportedNetwork,
          asset: { type: "native" },
        }),
      ).toThrow(MainnetRefusedError);

      expect(() =>
        deriveEd25519KeypairInternal({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: mainnetName as SupportedNetwork,
          alias: "deployer",
        }),
      ).toThrow(MainnetRefusedError);
    }

    for (const unknownNet of ["devnet", "local", "testnet2", ""]) {
      expect(() =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: unknownNet as SupportedNetwork,
          alias: "deployer",
        }),
      ).toThrow(UnsupportedNetworkError);
    }
  });

  it("never exposes secrets in public exports, DTOs, or error messages", () => {
    // Verify Keypair-returning internal helper is NOT exposed on @reseed-labs/stellar public barrel.
    expect("deriveEd25519KeypairInternal" in stellarPublicBarrel).toBe(false);

    // Test-only ephemeral secret seed for redaction checks.
    const fakeSecret = Keypair.random().secret();
    const identity = deriveAccountPublicKey({
      rootSeed: ADR_0001_TEST_VECTOR_SEED,
      network: "quickstart",
      alias: "deployer",
    });
    const internalKp = deriveEd25519KeypairInternal({
      rootSeed: ADR_0001_TEST_VECTOR_SEED,
      network: "quickstart",
      alias: "deployer",
    });

    const serializedIdentity = JSON.stringify(identity);
    expect(serializedIdentity).not.toContain(ADR_0001_TEST_VECTOR_SEED);
    expect(serializedIdentity).not.toContain(internalKp.secret());
    expect(Object.keys(identity).sort()).toEqual(["alias", "kdfVersion", "network", "publicKey"]);

    for (const invokeWithSecret of [
      () =>
        deriveAccountPublicKey({
          rootSeed: fakeSecret,
          network: "quickstart",
          alias: "deployer",
        }),
      () =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: "quickstart",
          alias: fakeSecret,
        }),
      () =>
        deriveAccountPublicKey({
          rootSeed: ADR_0001_TEST_VECTOR_SEED,
          network: fakeSecret as SupportedNetwork,
          alias: "deployer",
        }),
      () =>
        deriveContractId({
          network: "quickstart",
          deployerAddress: fakeSecret,
          saltHex: "0".repeat(64),
        }),
      () =>
        deriveContractId({
          network: "quickstart",
          deployerAddress: identity.publicKey,
          saltHex: fakeSecret,
        }),
      () =>
        deriveSacId({
          network: "quickstart",
          asset: { type: "issued", code: "USDC", issuer: fakeSecret },
        }),
    ]) {
      let caught: unknown;
      try {
        invokeWithSecret();
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(Error);
      const err = caught as Error;
      expect(err.message).not.toContain(fakeSecret);
      expect(err.cause).toBeUndefined();
    }
  });
});
