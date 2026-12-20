import { createHash } from "node:crypto";
import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  FriendbotClient,
  MainnetRefusedError,
  REFUSED_MAINNET_NETWORK_ID_HEX,
  StellarRpcClient,
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  buildCreateAccountTransaction,
  deriveAccountPublicKey,
  deriveContractSalt,
  getExpectedPassphrase,
  resolveNetworkConfig,
  signTransactionInMemory,
  type DeriveForAliasInput,
  type SupportedNetwork,
  type TransactionSignerInput,
  type TransactionSourceInput,
} from "../src/index.js";

// Test-only root entropy; never a funded key or production secret.
const TEST_ONLY_ROOT_SEED = "reseed-mainnet-boundary-test-seed-do-not-use";
const TEST_ONLY_ALIAS = "deployer";

const MAINNET_NAMES = ["mainnet", "pubnet", "public", "MAINNET", " PubNet "] as const;

function asSupportedNetwork(network: string): SupportedNetwork {
  return network as SupportedNetwork;
}

function trackingDeriveInput(network: SupportedNetwork): {
  readonly input: DeriveForAliasInput;
  readonly rootSeedReads: () => number;
} {
  let rootSeedReads = 0;
  const input: DeriveForAliasInput = {
    network,
    alias: TEST_ONLY_ALIAS,
    get rootSeed() {
      rootSeedReads += 1;
      return TEST_ONLY_ROOT_SEED;
    },
  };
  return { input, rootSeedReads: () => rootSeedReads };
}

describe("mainnet refusal boundaries in @reseed-labs/stellar", () => {
  it("refuses every mainnet name and the mainnet passphrase before resolving a config", () => {
    expect(createHash("sha256").update(Networks.PUBLIC, "utf8").digest("hex")).toBe(
      REFUSED_MAINNET_NETWORK_ID_HEX,
    );

    for (const name of MAINNET_NAMES) {
      const network = asSupportedNetwork(name);
      expect(() => {
        assertSupportedNetworkName(name);
      }).toThrow(MainnetRefusedError);
      expect(() => resolveNetworkConfig(network)).toThrow(MainnetRefusedError);
      expect(() => getExpectedPassphrase(network)).toThrow(MainnetRefusedError);
    }

    expect(() => {
      assertNotMainnetPassphrase(Networks.PUBLIC);
    }).toThrow(MainnetRefusedError);
    expect(() => {
      assertNetworkPassphraseMatches("testnet", Networks.PUBLIC);
    }).toThrow(MainnetRefusedError);

    for (const supported of ["quickstart", "testnet", "futurenet"] as const) {
      expect(() => {
        assertNotMainnetPassphrase(getExpectedPassphrase(supported));
      }).not.toThrow();
    }
  });

  it("refuses mainnet-like RPC and Friendbot URLs before constructing clients", () => {
    const queryCanary = "mainnet-url-query-canary";

    const urlError = (() => {
      try {
        resolveNetworkConfig(
          "testnet",
          `https://mainnet.example.org/rpc?apiKey=${queryCanary}#fragment`,
        );
        return undefined;
      } catch (error) {
        return error;
      }
    })();
    expect(urlError).toBeInstanceOf(MainnetRefusedError);
    expect((urlError as Error).message).not.toContain(queryCanary);

    for (const name of MAINNET_NAMES) {
      expect(() => new StellarRpcClient(asSupportedNetwork(name))).toThrow(
        MainnetRefusedError,
      );
      expect(() => new FriendbotClient(asSupportedNetwork(name))).toThrow(
        MainnetRefusedError,
      );
    }

    expect(
      () => new StellarRpcClient("testnet", { rpcUrl: "https://pubnet.example.org/rpc" }),
    ).toThrow(MainnetRefusedError);
    expect(
      () =>
        new FriendbotClient("testnet", {
          friendbotUrl: "https://mainnet.example.org/friendbot",
        }),
    ).toThrow(MainnetRefusedError);
  });

  it("refuses mainnet derivation before reading root seed entropy", () => {
    for (const name of MAINNET_NAMES) {
      const account = trackingDeriveInput(asSupportedNetwork(name));
      expect(() => deriveAccountPublicKey(account.input)).toThrow(MainnetRefusedError);
      expect(account.rootSeedReads()).toBe(0);

      const salt = trackingDeriveInput(asSupportedNetwork(name));
      expect(() => deriveContractSalt(salt.input)).toThrow(MainnetRefusedError);
      expect(salt.rootSeedReads()).toBe(0);
    }
  });

  it("refuses mainnet transaction builds before reading the source account provider", async () => {
    const sourceAccount = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: TEST_ONLY_ALIAS,
    }).publicKey;

    let sourceReads = 0;
    const rpcSource = {
      get kind(): "rpc" {
        sourceReads += 1;
        throw new Error("source account provider must not be read");
      },
      get accountId(): string {
        sourceReads += 1;
        throw new Error("source account provider must not be read");
      },
      get rpcClient(): never {
        sourceReads += 1;
        throw new Error("source account provider must not be read");
      },
    } as unknown as TransactionSourceInput;

    for (const name of MAINNET_NAMES) {
      await expect(
        buildCreateAccountTransaction({
          network: asSupportedNetwork(name),
          sourceAccount: rpcSource,
          destination: sourceAccount,
          startingBalance: "1",
        }),
      ).rejects.toThrow(MainnetRefusedError);
    }
    expect(sourceReads).toBe(0);
  });

  it("refuses mainnet signing before processing signers or deriving a key", async () => {
    const sourceAccount = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: TEST_ONLY_ALIAS,
    }).publicKey;
    const destination = deriveAccountPublicKey({
      rootSeed: TEST_ONLY_ROOT_SEED,
      network: "quickstart",
      alias: "destination",
    }).publicKey;

    const unsigned = await buildCreateAccountTransaction({
      network: "quickstart",
      sourceAccount: {
        kind: "snapshot",
        accountId: sourceAccount,
        sequence: "1",
      },
      destination,
      startingBalance: "1",
    });

    let kindReads = 0;
    const signer = {
      get kind(): "derived" {
        kindReads += 1;
        return "derived";
      },
      alias: TEST_ONLY_ALIAS,
      rootSeed: TEST_ONLY_ROOT_SEED,
    } as TransactionSignerInput;

    for (const name of MAINNET_NAMES) {
      expect(() =>
        signTransactionInMemory({
          network: asSupportedNetwork(name),
          transactionXdr: unsigned.transactionXdr,
          signers: [signer],
        }),
      ).toThrow(MainnetRefusedError);
    }
    expect(kindReads).toBe(0);
  });
});
