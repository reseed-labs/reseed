import { Networks } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  InvalidRpcUrlError,
  MainnetRefusedError,
  NetworkMismatchError,
  REFUSED_MAINNET_NETWORK_ID_HEX,
  SUPPORTED_NETWORKS,
  UnsupportedNetworkError,
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  redactUrl,
  resolveNetworkConfig,
} from "../src/index.js";

describe("packages/stellar network registry and mainnet guardrail", () => {
  it("supports exclusively quickstart, testnet, and futurenet", () => {
    expect(SUPPORTED_NETWORKS).toEqual(["quickstart", "testnet", "futurenet"]);

    const qs = resolveNetworkConfig("quickstart");
    expect(qs).toEqual({
      name: "quickstart",
      rpcUrl: "http://localhost:8000/rpc",
      passphrase: Networks.STANDALONE,
      allowHttp: true,
    });

    const tn = resolveNetworkConfig("testnet");
    expect(tn).toEqual({
      name: "testnet",
      rpcUrl: "https://soroban-testnet.stellar.org/",
      passphrase: Networks.TESTNET,
      allowHttp: false,
    });

    const fn = resolveNetworkConfig("futurenet");
    expect(fn).toEqual({
      name: "futurenet",
      rpcUrl: "https://rpc-futurenet.stellar.org/",
      passphrase: Networks.FUTURENET,
      allowHttp: false,
    });

    expect(getExpectedPassphrase("quickstart")).toBe(Networks.STANDALONE);
    expect(getExpectedPassphrase("testnet")).toBe(Networks.TESTNET);
    expect(getExpectedPassphrase("futurenet")).toBe(Networks.FUTURENET);
  });

  it("refuses mainnet network names, passphrases, and mainnet-like URLs", () => {
    expect(() => {
      assertSupportedNetworkName("mainnet");
    }).toThrow(MainnetRefusedError);
    expect(() => {
      assertSupportedNetworkName("pubnet");
    }).toThrow(MainnetRefusedError);
    expect(() => {
      assertSupportedNetworkName("public");
    }).toThrow(MainnetRefusedError);
    expect(() => {
      assertSupportedNetworkName("devnet");
    }).toThrow(UnsupportedNetworkError);

    expect(() => {
      assertNotMainnetPassphrase(Networks.PUBLIC);
    }).toThrow(MainnetRefusedError);
    expect(() => {
      assertNetworkPassphraseMatches("testnet", Networks.PUBLIC);
    }).toThrow(MainnetRefusedError);
    expect(REFUSED_MAINNET_NETWORK_ID_HEX).toHaveLength(64);

    expect(() =>
      resolveNetworkConfig("testnet", "https://mainnet.sorobanrpc.com"),
    ).toThrow(MainnetRefusedError);
    expect(() =>
      resolveNetworkConfig("testnet", "https://pubnet.example.org/rpc"),
    ).toThrow(MainnetRefusedError);
  });

  it("forbids Horizon URLs, embedded URL credentials, and insecure remote HTTP", () => {
    const horizonHostPrefix = "horizon";
    expect(() =>
      resolveNetworkConfig("testnet", `https://${horizonHostPrefix}-testnet.stellar.org`),
    ).toThrow(InvalidRpcUrlError);
    expect(() =>
      resolveNetworkConfig("futurenet", `https://${horizonHostPrefix}-futurenet.stellar.org`),
    ).toThrow(InvalidRpcUrlError);
    expect(() =>
      resolveNetworkConfig("testnet", "https://user:secret@soroban-testnet.stellar.org"),
    ).toThrow(InvalidRpcUrlError);
    expect(() =>
      resolveNetworkConfig("testnet", "http://soroban-testnet.stellar.org"),
    ).toThrow(InvalidRpcUrlError);
    expect(() =>
      resolveNetworkConfig("quickstart", "http://192.168.1.50:8000/rpc"),
    ).toThrow(InvalidRpcUrlError);

    expect(resolveNetworkConfig("quickstart", "http://127.0.0.1:18000/rpc").allowHttp).toBe(true);
    expect(resolveNetworkConfig("quickstart", "https://localhost:8443/rpc").allowHttp).toBe(false);
  });

  it("throws NetworkMismatchError when reported passphrase disagrees with target network", () => {
    expect(() => {
      assertNetworkPassphraseMatches("testnet", Networks.STANDALONE);
    }).toThrow(NetworkMismatchError);
    expect(() => {
      assertNetworkPassphraseMatches("quickstart", Networks.FUTURENET);
    }).toThrow(NetworkMismatchError);
    expect(() => {
      assertNetworkPassphraseMatches("testnet", Networks.TESTNET);
    }).not.toThrow();
  });

  it("redacts userinfo and query secrets from URLs", () => {
    expect(redactUrl("https://user:pass@rpc.example.org/v1?apiKey=secret123#frag")).toBe(
      "https://rpc.example.org/v1",
    );
    expect(redactUrl("https://rpc.example.org/v1?apiKey=query-only-secret")).toBe(
      "https://rpc.example.org/v1",
    );
    expect(redactUrl("https://rpc.example.org/v1#fragment-only-secret")).toBe(
      "https://rpc.example.org/v1",
    );
    expect(redactUrl("not a url")).toBe("[INVALID_URL]");
  });

  it("strips query and fragment credentials from RPC URL validation errors", () => {
    const queryCanary = "rpc-query-canary";
    const fragmentCanary = "rpc-fragment-canary";

    const mainnetMessage = (() => {
      try {
        resolveNetworkConfig(
          "testnet",
          `https://mainnet.example.org/rpc?apiKey=${queryCanary}#${fragmentCanary}`,
        );
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    })();
    expect(mainnetMessage).toContain("https://mainnet.example.org/rpc");
    expect(mainnetMessage).not.toContain(queryCanary);
    expect(mainnetMessage).not.toContain(fragmentCanary);

    const schemeMessage = (() => {
      try {
        resolveNetworkConfig(
          "testnet",
          `ftp://rpc.example.org/v1?token=${queryCanary}#${fragmentCanary}`,
        );
        return "";
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      }
    })();
    expect(schemeMessage).toContain("ftp://rpc.example.org/v1");
    expect(schemeMessage).not.toContain(queryCanary);
    expect(schemeMessage).not.toContain(fragmentCanary);

    // Query and fragment credentials remain accepted for provider compatibility;
    // surfacing happens only through `redactUrl` at output/error boundaries.
    const accepted = resolveNetworkConfig(
      "testnet",
      `https://rpc.example.org/v1?apiKey=${queryCanary}#${fragmentCanary}`,
    );
    expect(accepted.rpcUrl).toBe(
      `https://rpc.example.org/v1?apiKey=${queryCanary}#${fragmentCanary}`,
    );
  });
});
