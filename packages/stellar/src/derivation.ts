import { hkdfSync } from "node:crypto";
import { Address, Asset, Keypair, StrKey, hash, xdr } from "@stellar/stellar-sdk";
import { InvalidInputError, UnsupportedNetworkError } from "./errors.js";
import {
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  type SupportedNetwork,
} from "./networks.js";
import {
  assertRuntimeObject,
  toSdkAsset,
  type ClassicAssetRef,
} from "./xdr.js";

/**
 * Version identifier for Reseed's deterministic HKDF-SHA256 derivation spec.
 */
export const RESEED_KDF_VERSION = "reseed-kdf-v1" as const;

/**
 * Minimum UTF-8 byte length required for test-only root derivation entropy.
 */
export const RESEED_KDF_MIN_SEED_BYTES = 16;

/**
 * Strict alias format disallowing `:` so HKDF `info` domain boundaries remain unambiguous.
 */
export const RESEED_KDF_ALIAS_PATTERN = /^[a-z][a-z0-9-]{0,63}$/;

const STELLAR_SECRET_SEED_SHAPE = /^S[A-Z2-7]{55}$/;
const CONTRACT_SALT_HEX_PATTERN = /^[0-9a-fA-F]{64}$/;

const KDF_ACCOUNT_SALT = Buffer.from("reseed-kdf-v1|ed25519", "utf8");
const KDF_CONTRACT_SALT = Buffer.from("reseed-kdf-v1|contract-salt", "utf8");

export interface DeriveForAliasInput {
  /** Test-only root seed entropy (minimum 16 UTF-8 bytes; must not be an `S...` secret). */
  readonly rootSeed: string;
  readonly network: SupportedNetwork;
  readonly alias: string;
}

export interface DerivedAccountIdentity {
  readonly kdfVersion: typeof RESEED_KDF_VERSION;
  readonly network: SupportedNetwork;
  readonly alias: string;
  readonly publicKey: string;
}

export interface DerivedContractSalt {
  readonly kdfVersion: typeof RESEED_KDF_VERSION;
  readonly network: SupportedNetwork;
  readonly alias: string;
  readonly saltHex: string;
}

export interface DeriveContractIdInput {
  readonly network: SupportedNetwork;
  readonly deployerAddress: string;
  readonly saltHex: string;
}

export interface DerivedContractId {
  readonly network: SupportedNetwork;
  readonly deployerAddress: string;
  readonly saltHex: string;
  readonly contractId: string;
}

export interface DeriveSacIdInput {
  readonly network: SupportedNetwork;
  readonly asset: ClassicAssetRef;
}

export interface DerivedSacId {
  readonly network: SupportedNetwork;
  readonly asset: ClassicAssetRef;
  readonly contractId: string;
}

function resolveValidatedNetworkPassphrase(network: SupportedNetwork): {
  network: SupportedNetwork;
  passphrase: string;
} {
  if (typeof network !== "string") {
    throw new UnsupportedNetworkError(String(network));
  }
  assertSupportedNetworkName(network);
  const passphrase = getExpectedPassphrase(network);
  assertNotMainnetPassphrase(passphrase);
  return { network, passphrase };
}

function assertValidAlias(alias: string): string {
  if (typeof alias !== "string" || !RESEED_KDF_ALIAS_PATTERN.test(alias)) {
    throw new InvalidInputError(
      "Derivation alias must match ^[a-z][a-z0-9-]{0,63}$ (lowercase alphanumeric or hyphen).",
    );
  }
  return alias;
}

function assertValidRootSeed(rootSeed: string): string {
  if (typeof rootSeed !== "string") {
    throw new InvalidInputError("Test root seed must be a non-empty UTF-8 string.");
  }
  const trimmed = rootSeed.trim();
  if (trimmed.length === 0) {
    throw new InvalidInputError("Test root seed must not be empty or whitespace-only.");
  }
  if (StrKey.isValidEd25519SecretSeed(trimmed) || STELLAR_SECRET_SEED_SHAPE.test(trimmed)) {
    throw new InvalidInputError(
      'Test root seed must not be a Stellar secret seed ("S..."); provide dedicated test-only root entropy.',
    );
  }
  // Ignore surrounding whitespace for this minimum length check only.
  // Preserve the original bytes for deterministic identities and recovery.
  if (Buffer.byteLength(trimmed, "utf8") < RESEED_KDF_MIN_SEED_BYTES) {
    throw new InvalidInputError(
      `Test root seed must be at least ${String(RESEED_KDF_MIN_SEED_BYTES)} UTF-8 bytes excluding surrounding whitespace.`,
    );
  }
  return rootSeed;
}

function assertValidDeployerAddress(deployerAddress: string): string {
  if (typeof deployerAddress !== "string") {
    throw new InvalidInputError(
      "Deployer address must be a valid Stellar account (G...) or contract (C...) strkey.",
    );
  }
  if (
    !StrKey.isValidEd25519PublicKey(deployerAddress) &&
    !StrKey.isValidContract(deployerAddress)
  ) {
    throw new InvalidInputError(
      "Deployer address must be a valid Stellar account (G...) or contract (C...) strkey.",
    );
  }
  return deployerAddress;
}

function assertValidSaltHex(saltHex: string): string {
  if (typeof saltHex !== "string" || !CONTRACT_SALT_HEX_PATTERN.test(saltHex)) {
    throw new InvalidInputError(
      "Contract salt must be a 64-character hex string representing 32 bytes.",
    );
  }
  return saltHex.toLowerCase();
}

function deriveAlias32Bytes(
  input: DeriveForAliasInput,
  kdfSalt: Buffer,
  domainKind: "account" | "salt",
): { network: SupportedNetwork; alias: string; derivedBytes: Buffer } {
  assertRuntimeObject(input, "Derivation input must be a non-null object.");
  const { network } = resolveValidatedNetworkPassphrase(input.network);
  const alias = assertValidAlias(input.alias);

  const validSeed = assertValidRootSeed(input.rootSeed);
  const ikm = Buffer.from(validSeed, "utf8");
  const info = Buffer.from(`reseed:v1:${domainKind}:${network}:${alias}`, "utf8");
  try {
    const derivedArrayBuffer = hkdfSync("sha256", ikm, kdfSalt, info, 32);
    return { network, alias, derivedBytes: Buffer.from(derivedArrayBuffer) };
  } finally {
    ikm.fill(0);
  }
}

/**
 * Internal `packages/stellar`-only helper that derives an ephemeral Ed25519
 * `Keypair` under `reseed-kdf-v1`, passes it to `fn` strictly in memory, and
 * clears `derivedBytes` with `.fill(0)` in `finally` (best-effort under V8).
 * Never re-exported across `@reseed-labs/stellar`.
 */
export function withDerivedEd25519KeypairInternal<T>(
  input: DeriveForAliasInput,
  fn: (keypair: Keypair, identity: DerivedAccountIdentity) => T,
): T {
  const { network, alias, derivedBytes } = deriveAlias32Bytes(
    input,
    KDF_ACCOUNT_SALT,
    "account",
  );
  try {
    const keypair = Keypair.fromRawEd25519Seed(derivedBytes);
    return fn(keypair, {
      kdfVersion: RESEED_KDF_VERSION,
      network,
      alias,
      publicKey: keypair.publicKey(),
    });
  } finally {
    derivedBytes.fill(0);
  }
}

/**
 * Internal `packages/stellar`-only Ed25519 keypair derivation (`reseed-kdf-v1`).
 * Never re-exported across the `@reseed-labs/stellar` barrel so raw seeds and
 * `Keypair` instances remain strictly in-memory inside `@reseed-labs/stellar`.
 */
export function deriveEd25519KeypairInternal(input: DeriveForAliasInput): Keypair {
  return withDerivedEd25519KeypairInternal(input, (keypair) => keypair);
}

/**
 * Deterministically derives a test-only Stellar account public key (`G...`)
 * under `reseed-kdf-v1`, wiping intermediate byte buffers from memory (best-effort)
 * before returning a public-only DTO.
 */
export function deriveAccountPublicKey(input: DeriveForAliasInput): DerivedAccountIdentity {
  return withDerivedEd25519KeypairInternal(input, (_keypair, identity) => identity);
}

/**
 * Deterministically derives a 32-byte Soroban contract deployment salt
 * (returned as 64 lowercase hex characters) under `reseed-kdf-v1`.
 */
export function deriveContractSalt(input: DeriveForAliasInput): DerivedContractSalt {
  const { network, alias, derivedBytes } = deriveAlias32Bytes(
    input,
    KDF_CONTRACT_SALT,
    "salt",
  );
  try {
    return {
      kdfVersion: RESEED_KDF_VERSION,
      network,
      alias,
      saltHex: derivedBytes.toString("hex"),
    };
  } finally {
    derivedBytes.fill(0);
  }
}

/**
 * Deterministically computes a Soroban contract ID (`C...`) from a supported
 * network, deployer address (`G...` or `C...`), and 32-byte hex salt via
 * `xdr.HashIdPreimage.envelopeTypeContractId` (`SHA-256` + `StrKey.encodeContract`).
 *
 * @see https://developers.stellar.org/docs/learn/encyclopedia/contract-development/contract-interactions/stellar-asset-contract
 */
export function deriveContractId(input: DeriveContractIdInput): DerivedContractId {
  assertRuntimeObject(input, "Contract ID derivation input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);
  const deployerAddress = assertValidDeployerAddress(input.deployerAddress);
  const normalizedSaltHex = assertValidSaltHex(input.saltHex);

  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(passphrase),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerAddress).toScAddress(),
          salt: Buffer.from(normalizedSaltHex, "hex"),
        }),
      ),
    }),
  );

  return {
    network,
    deployerAddress,
    saltHex: normalizedSaltHex,
    contractId: StrKey.encodeContract(hash(preimage.toXdr())),
  };
}

/**
 * Deterministically computes the Stellar Asset Contract (SAC) ID (`C...`) for
 * native XLM or an issued asset on a supported network using
 * `Asset.contractId(networkPassphrase)`.
 *
 * @see https://developers.stellar.org/docs/tokens/stellar-asset-contract
 */
export function deriveSacId(input: DeriveSacIdInput): DerivedSacId {
  assertRuntimeObject(input, "SAC ID derivation input must be a non-null object.");
  const { network, passphrase } = resolveValidatedNetworkPassphrase(input.network);

  const asset = input.asset;
  assertRuntimeObject(asset, "SAC asset must be a non-null object.");

  switch (asset.type) {
    case "native":
      return {
        network,
        asset: { type: "native" },
        contractId: Asset.native().contractId(passphrase),
      };
    case "issued": {
      const sdkAsset = toSdkAsset(asset);
      return {
        network,
        asset: {
          type: "issued",
          code: sdkAsset.getCode(),
          issuer: asset.issuer,
        },
        contractId: sdkAsset.contractId(passphrase),
      };
    }
    default:
      throw new InvalidInputError('SAC asset type must be "native" or "issued".');
  }
}
