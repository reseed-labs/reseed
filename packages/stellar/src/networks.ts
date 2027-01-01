import { createHash } from "node:crypto";
import { Networks } from "@stellar/stellar-sdk";
import {
  InvalidRpcUrlError,
  MainnetRefusedError,
  NetworkMismatchError,
  UnsupportedNetworkError,
} from "./errors.js";

/**
 * Supported Stellar networks per AGENTS.md (`quickstart`, `testnet`, `futurenet` only).
 *
 * @see https://developers.stellar.org/docs/networks
 */
export const SUPPORTED_NETWORKS = ["quickstart", "testnet", "futurenet"] as const;

export type SupportedNetwork = (typeof SUPPORTED_NETWORKS)[number];

/**
 * Resolved, validated configuration for a supported non-mainnet Stellar RPC target.
 */
export interface NetworkConfig {
  readonly name: SupportedNetwork;
  readonly rpcUrl: string;
  readonly passphrase: string;
  readonly allowHttp: boolean;
}

/**
 * SHA-256 network ID of the refused mainnet passphrase (stored as hash only so
 * the mainnet passphrase string is never embedded in source or docs).
 */
export const REFUSED_MAINNET_NETWORK_ID_HEX =
  "7ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979";

const DEFAULT_RPC_URLS: Record<SupportedNetwork, string> = {
  quickstart: "http://localhost:8000/rpc",
  testnet: "https://soroban-testnet.stellar.org",
  futurenet: "https://rpc-futurenet.stellar.org",
};

const EXPECTED_PASSPHRASES: Record<SupportedNetwork, string> = {
  quickstart: Networks.STANDALONE,
  testnet: Networks.TESTNET,
  futurenet: Networks.FUTURENET,
};

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Type guard verifying `name` is one of `quickstart`, `testnet`, or `futurenet`.
 */
export function isSupportedNetworkName(name: string): name is SupportedNetwork {
  return (SUPPORTED_NETWORKS as readonly string[]).includes(name);
}

/**
 * Asserts `name` is one of `quickstart`, `testnet`, or `futurenet`.
 * Refuses `mainnet` / `pubnet` with {@link MainnetRefusedError}.
 */
export function assertSupportedNetworkName(name: string): asserts name is SupportedNetwork {
  const normalized = name.trim().toLowerCase();
  if (normalized === "mainnet" || normalized === "pubnet" || normalized === "public") {
    throw new MainnetRefusedError();
  }
  if (!isSupportedNetworkName(name)) {
    throw new UnsupportedNetworkError(name);
  }
}

/**
 * Refuses the mainnet passphrase (via SDK `Networks.PUBLIC` and SHA-256 network ID).
 * Use {@link assertNetworkPassphraseMatches} to verify the expected network.
 */
export function assertNotMainnetPassphrase(passphrase: string): void {
  const networkIdHex = createHash("sha256").update(passphrase, "utf8").digest("hex");
  const publicPassphrase: string = Networks.PUBLIC;
  if (passphrase === publicPassphrase || networkIdHex === REFUSED_MAINNET_NETWORK_ID_HEX) {
    throw new MainnetRefusedError();
  }
}

/**
 * Strips userinfo, query parameters, and hash fragments from a URL before
 * returning it in logs or errors.
 */
export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return "[INVALID_URL]";
  }
}

/**
 * Resolves and validates an RPC configuration for a supported non-mainnet network.
 *
 * Security & governance checks:
 * - Only `quickstart`, `testnet`, and `futurenet` are accepted.
 * - Embedded URL credentials (`user:pass@host`) are rejected.
 * - Horizon endpoints and mainnet/pubnet hostnames are rejected.
 * - `testnet` and `futurenet` require HTTPS (`allowHttp: false`).
 * - `quickstart` permits HTTP only on loopback addresses (`localhost`, `127.0.0.1`, `[::1]`).
 */
export function resolveNetworkConfig(
  network: SupportedNetwork,
  rpcUrlOverride?: string,
): NetworkConfig {
  assertSupportedNetworkName(network);

  const rawUrl = (rpcUrlOverride ?? DEFAULT_RPC_URLS[network]).trim();
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new InvalidRpcUrlError(
      `Invalid RPC URL "${redactUrl(rawUrl)}" for network "${network}".`,
    );
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new InvalidRpcUrlError(
      `RPC URL for "${network}" must not embed credentials in userinfo.`,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host.includes("horizon")) {
    throw new InvalidRpcUrlError(
      `Horizon endpoints are forbidden by AGENTS.md ("${redactUrl(rawUrl)}"). Use Stellar RPC only.`,
    );
  }
  if (host.includes("mainnet") || host.includes("pubnet")) {
    throw new MainnetRefusedError(
      `Mainnet-like RPC URL "${redactUrl(rawUrl)}" is refused by Reseed.`,
    );
  }

  let allowHttp: boolean;
  if (parsed.protocol === "https:") {
    allowHttp = false;
  } else if (parsed.protocol === "http:") {
    if (network !== "quickstart" || !LOOPBACK_HOSTNAMES.has(host)) {
      throw new InvalidRpcUrlError(
        `Insecure HTTP RPC URL "${redactUrl(rawUrl)}" is only permitted for loopback quickstart.`,
      );
    }
    allowHttp = true;
  } else {
    throw new InvalidRpcUrlError(
      `Unsupported URL scheme "${parsed.protocol}" for RPC endpoint "${redactUrl(rawUrl)}".`,
    );
  }

  const passphrase = EXPECTED_PASSPHRASES[network];
  assertNotMainnetPassphrase(passphrase);

  return {
    name: network,
    rpcUrl: parsed.toString(),
    passphrase,
    allowHttp,
  };
}

/**
 * Verifies that an RPC node's reported passphrase is not mainnet and matches
 * the expected passphrase for `expectedNetwork`.
 */
export function assertNetworkPassphraseMatches(
  expectedNetwork: SupportedNetwork,
  reportedPassphrase: string,
): void {
  assertSupportedNetworkName(expectedNetwork);
  assertNotMainnetPassphrase(reportedPassphrase);

  const expected = EXPECTED_PASSPHRASES[expectedNetwork];
  if (reportedPassphrase !== expected) {
    throw new NetworkMismatchError(
      expectedNetwork,
      `RPC endpoint reported passphrase "${reportedPassphrase}", which does not match "${expectedNetwork}" ("${expected}").`,
    );
  }
}

/**
 * Returns the canonical network passphrase for a supported network.
 */
export function getExpectedPassphrase(network: SupportedNetwork): string {
  assertSupportedNetworkName(network);
  const passphrase = EXPECTED_PASSPHRASES[network];
  assertNotMainnetPassphrase(passphrase);
  return passphrase;
}
