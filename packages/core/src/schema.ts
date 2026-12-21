import type { ManifestSponsorshipRevocation } from "./manifest.js";
import {
  MainnetRefusedError,
  RESEED_KDF_ALIAS_PATTERN,
  RESEED_KDF_MIN_SEED_BYTES,
  assertSupportedNetworkName,
  buildAccountLedgerKeyBase64,
  buildTrustlineLedgerKeyBase64,
  parseStellarAmountString,
  type SupportedNetwork,
} from "@reseed-labs/stellar";
import {
  ManifestValidationError,
  createDiagnostic,
  type ManifestDiagnostic,
  type ManifestSchemaDiagnosticCode,
} from "./errors.js";
import {
  MANIFEST_ACCOUNT_FLAG_NAMES,
  RESEED_MANIFEST_VERSION,
  type ManifestAccount,
  type ManifestAccountFlagName,
  type ManifestAccountFunding,
  type ManifestAccountOptions,
  type ManifestAccountThresholds,
  type ManifestBumpSequence,
  type ManifestClaimableBalance,
  type ManifestClaimableClaim,
  type ManifestClaimPredicate,
  type ManifestClaimant,
  type ManifestDataEntry,
  type ManifestIssuedAsset,
  type ManifestOffer,
  type ManifestClawback,
  type ManifestSponsorship,
  type ManifestLiquidityPool,
  type ManifestPoolShareTrustline,
  type ManifestPoolOperation,
  type ManifestPathPayment,
  type ManifestPayment,
  type ManifestSacDeclaration,
  type ManifestSigner,
  type ManifestTestSeedConfig,
  type ManifestTrustLineFlagMap,
  type ManifestTrustline,
  type ManifestTrustlineFlagChange,
  type ReseedManifest,
} from "./manifest.js";

const ENV_VAR_NAME_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const STELLAR_SECRET_SHAPE_PATTERN = /^S[A-Z2-7]{55}$/;
const HASH_32_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const ASSET_CODE_PATTERN = /^[A-Za-z0-9]{1,12}$/;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const SIGNED_PAYLOAD_VERSION_BYTE = 15 << 3;
const MAX_HOME_DOMAIN_BYTES = 32;

// Valid StrKey Ed25519 public key used strictly as a local dummy account ID when
// validating asset codes via `@reseed-labs/stellar`'s issued-asset guard.
const DUMMY_FORMAT_VALID_ISSUER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

const V1_KEYS = new Set([
  "version",
  "network",
  "seed",
  "accounts",
  "assets",
  "trustlines",
  "payments",
  "sacs",
  "dataEntries",
  "claimableBalances",
  "claimableClaims",
  "bumpSequences",
  "trustlineFlags",
  "pathPayments",
]);

const V2_KEYS = new Set([...V1_KEYS, "offers", "clawbacks", "sponsorships", "sponsorshipRevocations", "liquidityPools", "poolShareTrustlines", "poolOperations"]);

const ENV_SEED_KEYS = new Set(["mode", "envVar", "testOnly"]);
const INLINE_SEED_KEYS = new Set(["mode", "value", "testOnly"]);
const DERIVED_ACCOUNT_KEYS = new Set(["alias", "source", "funding", "options"]);
const EXTERNAL_ACCOUNT_KEYS = new Set(["alias", "source", "publicKey", "funding", "options"]);
const FRIENDBOT_FUNDING_KEYS = new Set(["method"]);
const CREATE_ACCOUNT_FUNDING_KEYS = new Set(["method", "from", "startingBalance"]);
const ACCOUNT_OPTIONS_KEYS = new Set([
  "inflationDest",
  "setFlags",
  "clearFlags",
  "thresholds",
  "homeDomain",
  "signers",
]);
// Manifest account option keys map to Stellar `SetOptions` fields.
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#set-options
const ACCOUNT_OPTIONS_KEYS_MESSAGE = [...ACCOUNT_OPTIONS_KEYS].map((key) => `"${key}"`).join(", ");
// Stellar issued asset codes are 1-12 ASCII alphanumeric characters.
// https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/assets
const ASSET_CODE_RULE =
  '1-12 ASCII alphanumeric characters matching ^[A-Za-z0-9]{1,12}$ (for example, "USDC")';
const THRESHOLD_KEYS = new Set(["masterWeight", "low", "medium", "high"]);
const ACCOUNT_SIGNER_KEYS = new Set(["type", "alias", "weight"]);
const ED25519_SIGNER_KEYS = new Set(["type", "publicKey", "weight"]);
const HASH_SIGNER_KEYS = new Set(["type", "hashHex", "weight"]);
const PAYLOAD_SIGNER_KEYS = new Set(["type", "payloadStrKey", "weight"]);
const ASSET_KEYS = new Set(["alias", "code", "issuer"]);
const TRUSTLINE_KEYS = new Set(["alias", "account", "asset", "limit"]);
const PAYMENT_KEYS = new Set(["alias", "from", "to", "asset", "amount"]);
const SAC_KEYS = new Set(["alias", "asset", "source"]);
const DATA_ENTRY_KEYS = new Set(["account", "name", "value"]);
const CLAIMABLE_BALANCE_KEYS = new Set(["alias", "asset", "amount", "claimants"]);
const CLAIMANT_KEYS = new Set(["destination", "predicate"]);
const CLAIMABLE_CLAIM_KEYS = new Set(["claimant", "balance"]);
const BUMP_SEQUENCE_KEYS = new Set(["alias", "account", "bumpTo"]);
const TRUSTLINE_FLAG_CHANGE_KEYS = new Set(["alias", "issuer", "trustor", "asset", "flags"]);
const TRUSTLINE_FLAG_KEYS = new Set([
  "authorized",
  "authorizedToMaintainLiabilities",
  "clawbackEnabled",
]);
const MAX_INT64 = 9223372036854775807n;
const UNCONDITIONAL_PREDICATE_KEYS = new Set(["type"]);
const BEFORE_ABSOLUTE_TIME_PREDICATE_KEYS = new Set(["type", "timeSeconds"]);
const BEFORE_RELATIVE_TIME_PREDICATE_KEYS = new Set(["type", "seconds"]);
const AND_OR_PREDICATE_KEYS = new Set(["type", "predicates"]);
const NOT_PREDICATE_KEYS = new Set(["type", "predicate"]);
const MAX_CLAIMABLE_CLAIMANTS = 10;
const MAX_CLAIM_PREDICATE_DEPTH = 10;
const MAX_UINT64 = 18446744073709551615n;
const CLAIMABLE_BALANCE_ID_HEX_PATTERN = /^[0-9a-fA-F]{72}$/;
const MAX_DATA_NAME_BYTES = 64;
const MAX_DATA_VALUE_BYTES = 64;
/** Maximum active (positive-weight) additional signers per account (ADR-0010 D2). */
const MAX_ACTIVE_SIGNERS = 20;

export type ManifestSchemaValidationResult =
  | { readonly ok: true; readonly manifest: ReseedManifest; readonly diagnostics: readonly [] }
  | { readonly ok: false; readonly diagnostics: readonly ManifestDiagnostic[] };

const UTF8_ENCODER = new TextEncoder();

function utf8ByteLength(value: string): number {
  return UTF8_ENCODER.encode(value).byteLength;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asUnknownArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? (value as readonly unknown[]) : undefined;
}

function addDiag(
  diagnostics: ManifestDiagnostic[],
  code: ManifestSchemaDiagnosticCode,
  path: string,
  message: string,
): void {
  diagnostics.push(createDiagnostic("schema", code, path, message));
}

function rejectUnknownKeys(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  basePath: string,
  diagnostics: ManifestDiagnostic[],
): void {
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      const path = basePath.length > 0 ? `${basePath}.${key}` : key;
      addDiag(diagnostics, "UNKNOWN_FIELD", path, `Unknown property "${key}" is not allowed.`);
    }
  }
}

function validateAliasField(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Alias must be a string.");
    return undefined;
  }
  if (!RESEED_KDF_ALIAS_PATTERN.test(value)) {
    addDiag(
      diagnostics,
      "INVALID_ALIAS",
      path,
      "Alias must match ^[a-z][a-z0-9-]{0,63}$ (lowercase letters, digits, hyphens).",
    );
    return undefined;
  }
  if (value === "native") {
    addDiag(
      diagnostics,
      "INVALID_ALIAS",
      path,
      'Alias "native" is reserved for native XLM asset references.',
    );
    return undefined;
  }
  return value;
}

function isValidEd25519PublicKey(candidate: string): boolean {
  try {
    buildAccountLedgerKeyBase64(candidate);
    return true;
  } catch {
    return false;
  }
}

function crc16Xmodem(data: Uint8Array): number {
  let crc = 0;
  for (const byte of data) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function isValidSignedPayloadStrKey(candidate: string): boolean {
  if (
    candidate.length < 69 ||
    candidate.length > 170 ||
    !candidate.startsWith("P") ||
    !/^[A-Z2-7]+$/.test(candidate)
  ) {
    return false;
  }

  let bits = 0;
  let value = 0;
  const decodedBytes: number[] = [];
  for (const char of candidate) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx < 0) {
      return false;
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      decodedBytes.push((value >>> bits) & 0xff);
    }
  }
  if ((value & ((1 << bits) - 1)) !== 0) {
    return false;
  }

  // Signed payload raw buffer: [1 version byte][32 ed25519 bytes][4 len bytes][padded payload][2 crc16 bytes]
  if (decodedBytes.length < 43 || decodedBytes[0] !== SIGNED_PAYLOAD_VERSION_BYTE) {
    return false;
  }

  const bytes = Uint8Array.from(decodedBytes);
  const payload = bytes.subarray(0, -2);
  const lo = bytes[bytes.length - 2] ?? 0;
  const hi = bytes[bytes.length - 1] ?? 0;
  const expectedCrc = lo | (hi << 8);
  if (crc16Xmodem(payload) !== expectedCrc) {
    return false;
  }

  const len0 = bytes[33] ?? 0;
  const len1 = bytes[34] ?? 0;
  const len2 = bytes[35] ?? 0;
  const len3 = bytes[36] ?? 0;
  const xdrPayloadLength = ((len0 << 24) | (len1 << 16) | (len2 << 8) | len3) >>> 0;
  if (xdrPayloadLength < 1 || xdrPayloadLength > 64) {
    return false;
  }
  const paddedLength = Math.ceil(xdrPayloadLength / 4) * 4;
  return bytes.length === 1 + 32 + 4 + paddedLength + 2;
}

function validatePublicKeyField(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Public key must be a string.");
    return undefined;
  }
  const trimmed = value.trim();
  if (STELLAR_SECRET_SHAPE_PATTERN.test(trimmed)) {
    addDiag(
      diagnostics,
      "SECRET_NOT_ALLOWED",
      path,
      'Secret seed ("S...") must not appear where an Ed25519 public key ("G...") is required.',
    );
    return undefined;
  }
  if (!isValidEd25519PublicKey(value)) {
    addDiag(
      diagnostics,
      "INVALID_PUBLIC_KEY",
      path,
      'Value must be a valid Stellar Ed25519 public key ("G...").',
    );
    return undefined;
  }
  return value;
}

function validateAssetCodeField(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Asset code must be a string.");
    return undefined;
  }
  if (!ASSET_CODE_PATTERN.test(value)) {
    addDiag(
      diagnostics,
      "INVALID_ASSET_CODE",
      path,
      `Asset code must be ${ASSET_CODE_RULE}.`,
    );
    return undefined;
  }
  try {
    buildTrustlineLedgerKeyBase64(DUMMY_FORMAT_VALID_ISSUER, {
      type: "issued",
      code: value,
      issuer: DUMMY_FORMAT_VALID_ISSUER,
    });
    return value;
  } catch {
    addDiag(
      diagnostics,
      "INVALID_ASSET_CODE",
      path,
      `Asset code failed Stellar trustline encoding; expected ${ASSET_CODE_RULE}.`,
    );
    return undefined;
  }
}

function validateDecimalAmountField(
  value: unknown,
  allowZero: boolean,
  code: "INVALID_AMOUNT" | "INVALID_LIMIT",
  path: string,
  label: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, `${label} must be a decimal string.`);
    return undefined;
  }
  try {
    return parseStellarAmountString(value, { allowZero, label });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Invalid Stellar decimal value.";
    addDiag(diagnostics, code, path, detail);
    return undefined;
  }
}

function validateUint8RangeField(
  value: unknown,
  code: "INVALID_THRESHOLD" | "INVALID_WEIGHT",
  path: string,
  label: string,
  diagnostics: ManifestDiagnostic[],
): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 255) {
    addDiag(diagnostics, code, path, `${label} must be an integer between 0 and 255.`);
    return undefined;
  }
  return value;
}

function validateSeedSection(
  rawSeed: unknown,
  diagnostics: ManifestDiagnostic[],
): ManifestTestSeedConfig | undefined {
  if (!isPlainObject(rawSeed)) {
    addDiag(diagnostics, "INVALID_TYPE", "seed", "Seed configuration must be an object.");
    return undefined;
  }

  const mode = rawSeed["mode"];
  if (mode === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", "seed.mode", "Missing required field seed.mode.");
    return undefined;
  }
  if (typeof mode !== "string" || (mode !== "env" && mode !== "inlineTestSeed")) {
    addDiag(
      diagnostics,
      "INVALID_ENUM",
      "seed.mode",
      'seed.mode must be "env" or "inlineTestSeed".',
    );
    return undefined;
  }

  const testOnly = rawSeed["testOnly"];
  if (testOnly === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      "seed.testOnly",
      "Seed configuration must explicitly set testOnly: true.",
    );
  } else if (testOnly !== true) {
    addDiag(
      diagnostics,
      "INVALID_SEED_CONFIG",
      "seed.testOnly",
      "seed.testOnly must be literal boolean true; production seeds are forbidden.",
    );
  }

  if (mode === "env") {
    rejectUnknownKeys(rawSeed, ENV_SEED_KEYS, "seed", diagnostics);
    const envVar = rawSeed["envVar"];
    if (envVar === undefined) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        "seed.envVar",
        "Missing required field seed.envVar.",
      );
      return undefined;
    }
    if (typeof envVar !== "string" || !ENV_VAR_NAME_PATTERN.test(envVar)) {
      addDiag(
        diagnostics,
        "INVALID_SEED_CONFIG",
        "seed.envVar",
        "seed.envVar must match ^[A-Z][A-Z0-9_]{0,63}$.",
      );
      return undefined;
    }
    if (testOnly !== true) {
      return undefined;
    }
    return { mode: "env", envVar, testOnly: true };
  }

  rejectUnknownKeys(rawSeed, INLINE_SEED_KEYS, "seed", diagnostics);
  const value = rawSeed["value"];
  if (value === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      "seed.value",
      "Missing required field seed.value.",
    );
    return undefined;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    addDiag(
      diagnostics,
      "INVALID_SEED_CONFIG",
      "seed.value",
      "Inline test seed must be a non-empty UTF-8 string.",
    );
    return undefined;
  }
  if (STELLAR_SECRET_SHAPE_PATTERN.test(value.trim())) {
    addDiag(
      diagnostics,
      "SECRET_NOT_ALLOWED",
      "seed.value",
      'Inline seed must not be a raw Stellar "S..." secret key; supply dedicated test-only root entropy.',
    );
    return undefined;
  }
  if (utf8ByteLength(value) < RESEED_KDF_MIN_SEED_BYTES) {
    addDiag(
      diagnostics,
      "INVALID_SEED_CONFIG",
      "seed.value",
      `Inline test seed must be at least ${String(RESEED_KDF_MIN_SEED_BYTES)} UTF-8 bytes.`,
    );
    return undefined;
  }
  if (testOnly !== true) {
    return undefined;
  }
  return { mode: "inlineTestSeed", value, testOnly: true };
}

function validateFunding(
  rawFunding: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
  allowSponsoredZero: boolean,
): ManifestAccountFunding | undefined {
  if (!isPlainObject(rawFunding)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Account funding must be an object.");
    return undefined;
  }

  const method = rawFunding["method"];
  if (method === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      `${path}.method`,
      "Missing required field method.",
    );
    return undefined;
  }
  if (method === "friendbot") {
    rejectUnknownKeys(rawFunding, FRIENDBOT_FUNDING_KEYS, path, diagnostics);
    return { method: "friendbot" };
  }
  if (method === "createAccount") {
    rejectUnknownKeys(rawFunding, CREATE_ACCOUNT_FUNDING_KEYS, path, diagnostics);
    const fromRaw = rawFunding["from"];
    const balanceRaw = rawFunding["startingBalance"];
    const from =
      fromRaw === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.from`, "Missing funding.from."),
          undefined)
        : validateAliasField(fromRaw, `${path}.from`, diagnostics);
    const startingBalance =
      balanceRaw === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.startingBalance`,
            "Missing funding.startingBalance.",
          ),
          undefined)
        : validateDecimalAmountField(
            balanceRaw,
            allowSponsoredZero,
            "INVALID_AMOUNT",
            `${path}.startingBalance`,
            "funding.startingBalance",
            diagnostics,
          );
    if (from === undefined || startingBalance === undefined) {
      return undefined;
    }
    return { method: "createAccount", from, startingBalance };
  }

  addDiag(
    diagnostics,
    "INVALID_ENUM",
    `${path}.method`,
    'Account funding method must be "friendbot" or "createAccount".',
  );
  return undefined;
}

function validateFlagList(
  rawFlags: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestAccountFlagName[] | undefined {
  const flags = asUnknownArray(rawFlags);
  if (flags === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Account flags must be an array.");
    return undefined;
  }
  const seen = new Set<ManifestAccountFlagName>();
  const result: ManifestAccountFlagName[] = [];
  for (let i = 0; i < flags.length; i++) {
    const flag = flags[i];
    const itemPath = `${path}[${String(i)}]`;
    if (
      typeof flag !== "string" ||
      !(MANIFEST_ACCOUNT_FLAG_NAMES as readonly string[]).includes(flag)
    ) {
      addDiag(
        diagnostics,
        "INVALID_FLAGS",
        itemPath,
        'Account flag must be one of "required", "revocable", "immutable", or "clawbackEnabled".',
      );
      continue;
    }
    const typedFlag = flag as ManifestAccountFlagName;
    if (seen.has(typedFlag)) {
      addDiag(diagnostics, "INVALID_FLAGS", itemPath, `Duplicate account flag "${flag}".`);
      continue;
    }
    seen.add(typedFlag);
    result.push(typedFlag);
  }
  return result;
}

function validateThresholds(
  rawThresholds: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): ManifestAccountThresholds | undefined {
  if (!isPlainObject(rawThresholds)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "thresholds must be an object.");
    return undefined;
  }
  rejectUnknownKeys(rawThresholds, THRESHOLD_KEYS, path, diagnostics);

  const mwRaw = rawThresholds["masterWeight"];
  const lowRaw = rawThresholds["low"];
  const medRaw = rawThresholds["medium"];
  const highRaw = rawThresholds["high"];

  if (
    mwRaw === undefined &&
    lowRaw === undefined &&
    medRaw === undefined &&
    highRaw === undefined
  ) {
    addDiag(
      diagnostics,
      "INVALID_THRESHOLD",
      path,
      "thresholds must specify at least one of masterWeight, low, medium, or high.",
    );
    return undefined;
  }

  const masterWeight =
    mwRaw !== undefined
      ? validateUint8RangeField(
          mwRaw,
          "INVALID_THRESHOLD",
          `${path}.masterWeight`,
          "masterWeight",
          diagnostics,
        )
      : undefined;
  const low =
    lowRaw !== undefined
      ? validateUint8RangeField(lowRaw, "INVALID_THRESHOLD", `${path}.low`, "low", diagnostics)
      : undefined;
  const medium =
    medRaw !== undefined
      ? validateUint8RangeField(
          medRaw,
          "INVALID_THRESHOLD",
          `${path}.medium`,
          "medium",
          diagnostics,
        )
      : undefined;
  const high =
    highRaw !== undefined
      ? validateUint8RangeField(
          highRaw,
          "INVALID_THRESHOLD",
          `${path}.high`,
          "high",
          diagnostics,
        )
      : undefined;

  return {
    ...(masterWeight !== undefined ? { masterWeight } : {}),
    ...(low !== undefined ? { low } : {}),
    ...(medium !== undefined ? { medium } : {}),
    ...(high !== undefined ? { high } : {}),
  };
}

function validateSigner(
  rawSigner: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): ManifestSigner | undefined {
  if (!isPlainObject(rawSigner)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Signer entry must be an object.");
    return undefined;
  }

  const signerType = rawSigner["type"];
  if (signerType === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.type`, "Missing signer.type.");
    return undefined;
  }

  const weightRaw = rawSigner["weight"];
  const weight =
    weightRaw === undefined
      ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.weight`, "Missing signer.weight."),
        undefined)
      : validateUint8RangeField(
          weightRaw,
          "INVALID_WEIGHT",
          `${path}.weight`,
          "signer.weight",
          diagnostics,
        );

  switch (signerType) {
    case "account": {
      rejectUnknownKeys(rawSigner, ACCOUNT_SIGNER_KEYS, path, diagnostics);
      const aliasRaw = rawSigner["alias"];
      const alias =
        aliasRaw === undefined
          ? (addDiag(
              diagnostics,
              "MISSING_REQUIRED_FIELD",
              `${path}.alias`,
              "Missing signer.alias.",
            ),
            undefined)
          : validateAliasField(aliasRaw, `${path}.alias`, diagnostics);
      if (alias === undefined || weight === undefined) {
        return undefined;
      }
      return { type: "account", alias, weight };
    }
    case "ed25519PublicKey": {
      rejectUnknownKeys(rawSigner, ED25519_SIGNER_KEYS, path, diagnostics);
      const pkRaw = rawSigner["publicKey"];
      const publicKey =
        pkRaw === undefined
          ? (addDiag(
              diagnostics,
              "MISSING_REQUIRED_FIELD",
              `${path}.publicKey`,
              "Missing signer.publicKey.",
            ),
            undefined)
          : validatePublicKeyField(pkRaw, `${path}.publicKey`, diagnostics);
      if (publicKey === undefined || weight === undefined) {
        return undefined;
      }
      return { type: "ed25519PublicKey", publicKey, weight };
    }
    case "sha256Hash":
    case "preAuthTx": {
      rejectUnknownKeys(rawSigner, HASH_SIGNER_KEYS, path, diagnostics);
      const hashRaw = rawSigner["hashHex"];
      if (hashRaw === undefined) {
        addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.hashHex`, "Missing signer.hashHex.");
        return undefined;
      }
      if (typeof hashRaw !== "string" || !HASH_32_HEX_PATTERN.test(hashRaw)) {
        addDiag(
          diagnostics,
          "INVALID_HASH_HEX",
          `${path}.hashHex`,
          "signer.hashHex must be a 64-character hex string (32 bytes).",
        );
        return undefined;
      }
      if (weight === undefined) {
        return undefined;
      }
      const typedHashKind: "sha256Hash" | "preAuthTx" =
        signerType === "sha256Hash" ? "sha256Hash" : "preAuthTx";
      return { type: typedHashKind, hashHex: hashRaw.toLowerCase(), weight };
    }
    case "signedPayload": {
      rejectUnknownKeys(rawSigner, PAYLOAD_SIGNER_KEYS, path, diagnostics);
      const payloadRaw = rawSigner["payloadStrKey"];
      if (payloadRaw === undefined) {
        addDiag(
          diagnostics,
          "MISSING_REQUIRED_FIELD",
          `${path}.payloadStrKey`,
          "Missing signer.payloadStrKey.",
        );
        return undefined;
      }
      if (typeof payloadRaw !== "string" || !isValidSignedPayloadStrKey(payloadRaw)) {
        addDiag(
          diagnostics,
          "INVALID_SIGNED_PAYLOAD",
          `${path}.payloadStrKey`,
          'signer.payloadStrKey must be a valid Stellar signed payload strkey ("P...").',
        );
        return undefined;
      }
      if (weight === undefined) {
        return undefined;
      }
      return { type: "signedPayload", payloadStrKey: payloadRaw, weight };
    }
    default:
      addDiag(
        diagnostics,
        "INVALID_ENUM",
        `${path}.type`,
        'signer.type must be "account", "ed25519PublicKey", "sha256Hash", "preAuthTx", or "signedPayload".',
      );
      return undefined;
  }
}

function validateAccountOptions(
  rawOptions: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): ManifestAccountOptions | undefined {
  if (!isPlainObject(rawOptions)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Account options must be an object.");
    return undefined;
  }
  rejectUnknownKeys(rawOptions, ACCOUNT_OPTIONS_KEYS, path, diagnostics);

  const inflationDestRaw = rawOptions["inflationDest"];
  const setFlagsRaw = rawOptions["setFlags"];
  const clearFlagsRaw = rawOptions["clearFlags"];
  const thresholdsRaw = rawOptions["thresholds"];
  const homeDomainRaw = rawOptions["homeDomain"];
  const signersRaw = rawOptions["signers"];

  if (
    inflationDestRaw === undefined &&
    setFlagsRaw === undefined &&
    clearFlagsRaw === undefined &&
    thresholdsRaw === undefined &&
    homeDomainRaw === undefined &&
    signersRaw === undefined
  ) {
    addDiag(
      diagnostics,
      "INVALID_TYPE",
      path,
      `Account options must specify at least one option when present; allowed keys: ${ACCOUNT_OPTIONS_KEYS_MESSAGE}.`,
    );
    return undefined;
  }

  const inflationDest =
    inflationDestRaw !== undefined
      ? validateAliasField(inflationDestRaw, `${path}.inflationDest`, diagnostics)
      : undefined;
  const setFlags =
    setFlagsRaw !== undefined
      ? validateFlagList(setFlagsRaw, `${path}.setFlags`, diagnostics)
      : undefined;
  const clearFlags =
    clearFlagsRaw !== undefined
      ? validateFlagList(clearFlagsRaw, `${path}.clearFlags`, diagnostics)
      : undefined;

  if (setFlags !== undefined && clearFlags !== undefined) {
    const clearSet = new Set(clearFlags);
    for (const flag of setFlags) {
      if (clearSet.has(flag)) {
        addDiag(
          diagnostics,
          "OVERLAPPING_FLAGS",
          `${path}.setFlags`,
          `Account flag "${flag}" cannot appear in both setFlags and clearFlags.`,
        );
      }
    }
  }

  const thresholds =
    thresholdsRaw !== undefined
      ? validateThresholds(thresholdsRaw, `${path}.thresholds`, diagnostics)
      : undefined;

  let homeDomain: string | undefined;
  if (homeDomainRaw !== undefined) {
    if (typeof homeDomainRaw !== "string") {
      addDiag(
        diagnostics,
        "INVALID_TYPE",
        `${path}.homeDomain`,
        "homeDomain must be a string.",
      );
    } else if (utf8ByteLength(homeDomainRaw) > MAX_HOME_DOMAIN_BYTES) {
      addDiag(
        diagnostics,
        "INVALID_HOME_DOMAIN",
        `${path}.homeDomain`,
        `homeDomain must not exceed ${String(MAX_HOME_DOMAIN_BYTES)} UTF-8 bytes.`,
      );
    } else {
      homeDomain = homeDomainRaw;
    }
  }

  let signers: readonly ManifestSigner[] | undefined;
  if (signersRaw !== undefined) {
    const signerItems = asUnknownArray(signersRaw);
    if (signerItems === undefined) {
      addDiag(diagnostics, "INVALID_TYPE", `${path}.signers`, "signers must be an array.");
    } else {
      const parsedSigners: ManifestSigner[] = [];
      for (let i = 0; i < signerItems.length; i++) {
        const s = validateSigner(signerItems[i], `${path}.signers[${String(i)}]`, diagnostics);
        if (s !== undefined) {
          parsedSigners.push(s);
        }
      }
      // ADR-0010 D2: at most 20 active (positive-weight) additional signers
      // may be declared; weight-0 removals do not count and duplicate
      // identities count once (duplicate declarations are rejected at
      // resolution time by DUPLICATE_SIGNER).
      const activeIdentities = new Set<string>();
      for (const signer of parsedSigners) {
        if (signer.weight === 0) {
          continue;
        }
        switch (signer.type) {
          case "account":
            activeIdentities.add(`account:${signer.alias}`);
            break;
          case "ed25519PublicKey":
            activeIdentities.add(`ed25519:${signer.publicKey}`);
            break;
          case "signedPayload":
            activeIdentities.add(`signedPayload:${signer.payloadStrKey}`);
            break;
          default:
            activeIdentities.add(`${signer.type}:${signer.hashHex.toLowerCase()}`);
            break;
        }
      }
      if (activeIdentities.size > MAX_ACTIVE_SIGNERS) {
        addDiag(
          diagnostics,
          "INVALID_SIGNER",
          `${path}.signers`,
          `Account signers must not exceed ${String(MAX_ACTIVE_SIGNERS)} active (positive-weight) signers.`,
        );
      }
      signers = parsedSigners;
    }
  }

  return {
    ...(inflationDest !== undefined ? { inflationDest } : {}),
    ...(setFlags !== undefined ? { setFlags } : {}),
    ...(clearFlags !== undefined ? { clearFlags } : {}),
    ...(thresholds !== undefined ? { thresholds } : {}),
    ...(homeDomain !== undefined ? { homeDomain } : {}),
    ...(signers !== undefined ? { signers } : {}),
  };
}

function validateAccountsArray(
  rawAccounts: unknown,
  diagnostics: ManifestDiagnostic[],
  allowSponsoredZero: boolean,
): readonly ManifestAccount[] {
  if (rawAccounts === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      "accounts",
      "Missing required field accounts.",
    );
    return [];
  }
  const accounts = asUnknownArray(rawAccounts);
  if (accounts === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "accounts", "accounts must be an array.");
    return [];
  }
  if (accounts.length === 0) {
    addDiag(
      diagnostics,
      "INVALID_MANIFEST",
      "accounts",
      "Manifest must declare at least one account.",
    );
    return [];
  }

  const parsed: ManifestAccount[] = [];
  for (let i = 0; i < accounts.length; i++) {
    const rawAcc = accounts[i];
    const path = `accounts[${String(i)}]`;
    if (!isPlainObject(rawAcc)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Account entry must be an object.");
      continue;
    }

    const alias =
      rawAcc["alias"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.alias`, "Missing account.alias."),
          undefined)
        : validateAliasField(rawAcc["alias"], `${path}.alias`, diagnostics);

    const source = rawAcc["source"];
    if (source === undefined) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${path}.source`,
        "Missing account.source.",
      );
      continue;
    }
    if (source !== "derived" && source !== "external") {
      addDiag(
        diagnostics,
        "INVALID_ENUM",
        `${path}.source`,
        'account.source must be "derived" or "external".',
      );
      continue;
    }

    rejectUnknownKeys(
      rawAcc,
      source === "derived" ? DERIVED_ACCOUNT_KEYS : EXTERNAL_ACCOUNT_KEYS,
      path,
      diagnostics,
    );

    const funding =
      rawAcc["funding"] !== undefined
        ? validateFunding(rawAcc["funding"], `${path}.funding`, diagnostics, allowSponsoredZero)
        : undefined;
    const options =
      rawAcc["options"] !== undefined
        ? validateAccountOptions(rawAcc["options"], `${path}.options`, diagnostics)
        : undefined;

    if (source === "derived") {
      if (alias !== undefined) {
        parsed.push({
          alias,
          source: "derived",
          ...(funding !== undefined ? { funding } : {}),
          ...(options !== undefined ? { options } : {}),
        });
      }
    } else {
      const publicKey =
        rawAcc["publicKey"] === undefined
          ? (addDiag(
              diagnostics,
              "MISSING_REQUIRED_FIELD",
              `${path}.publicKey`,
              "Missing account.publicKey for external account.",
            ),
            undefined)
          : validatePublicKeyField(rawAcc["publicKey"], `${path}.publicKey`, diagnostics);
      if (alias !== undefined && publicKey !== undefined) {
        parsed.push({
          alias,
          source: "external",
          publicKey,
          ...(funding !== undefined ? { funding } : {}),
          ...(options !== undefined ? { options } : {}),
        });
      }
    }
  }
  return parsed;
}

function validateAssetsArray(
  rawAssets: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestIssuedAsset[] {
  if (rawAssets === undefined) {
    return [];
  }
  const assets = asUnknownArray(rawAssets);
  if (assets === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "assets", "assets must be an array.");
    return [];
  }

  const parsed: ManifestIssuedAsset[] = [];
  for (let i = 0; i < assets.length; i++) {
    const item = assets[i];
    const path = `assets[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Asset entry must be an object.");
      continue;
    }
    rejectUnknownKeys(item, ASSET_KEYS, path, diagnostics);

    const alias =
      item["alias"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.alias`, "Missing asset.alias."),
          undefined)
        : validateAliasField(item["alias"], `${path}.alias`, diagnostics);
    const code =
      item["code"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.code`, "Missing asset.code."),
          undefined)
        : validateAssetCodeField(item["code"], `${path}.code`, diagnostics);
    const issuer =
      item["issuer"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.issuer`, "Missing asset.issuer."),
          undefined)
        : validateAliasField(item["issuer"], `${path}.issuer`, diagnostics);

    if (alias !== undefined && code !== undefined && issuer !== undefined) {
      parsed.push({ alias, code, issuer });
    }
  }
  return parsed;
}

function validateTrustlinesArray(
  rawTrustlines: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestTrustline[] {
  if (rawTrustlines === undefined) {
    return [];
  }
  const trustlines = asUnknownArray(rawTrustlines);
  if (trustlines === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "trustlines", "trustlines must be an array.");
    return [];
  }

  const parsed: ManifestTrustline[] = [];
  for (let i = 0; i < trustlines.length; i++) {
    const item = trustlines[i];
    const path = `trustlines[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Trustline entry must be an object.");
      continue;
    }
    rejectUnknownKeys(item, TRUSTLINE_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const account =
      item["account"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.account`,
            "Missing trustline.account.",
          ),
          undefined)
        : validateAliasField(item["account"], `${path}.account`, diagnostics);

    let asset: string | undefined;
    if (item["asset"] === undefined) {
      addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.asset`, "Missing trustline.asset.");
    } else if (item["asset"] === "native") {
      addDiag(
        diagnostics,
        "INVALID_ENUM",
        `${path}.asset`,
        'Trustlines cannot target the "native" XLM asset; specify an issued asset alias.',
      );
    } else {
      asset = validateAliasField(item["asset"], `${path}.asset`, diagnostics);
    }

    const limit =
      item["limit"] !== undefined
        ? validateDecimalAmountField(
            item["limit"],
            true,
            "INVALID_LIMIT",
            `${path}.limit`,
            "trustline.limit",
            diagnostics,
          )
        : undefined;

    if (account !== undefined && asset !== undefined) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        account,
        asset,
        ...(limit !== undefined ? { limit } : {}),
      });
    }
  }
  return parsed;
}

function validateAssetRefOrNative(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (value === "native") {
    return "native";
  }
  return validateAliasField(value, path, diagnostics);
}

function validatePaymentsArray(
  rawPayments: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestPayment[] {
  if (rawPayments === undefined) {
    return [];
  }
  const payments = asUnknownArray(rawPayments);
  if (payments === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "payments", "payments must be an array.");
    return [];
  }

  const parsed: ManifestPayment[] = [];
  for (let i = 0; i < payments.length; i++) {
    const item = payments[i];
    const path = `payments[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Payment entry must be an object.");
      continue;
    }
    rejectUnknownKeys(item, PAYMENT_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const from =
      item["from"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.from`, "Missing payment.from."),
          undefined)
        : validateAliasField(item["from"], `${path}.from`, diagnostics);
    const to =
      item["to"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.to`, "Missing payment.to."),
          undefined)
        : validateAliasField(item["to"], `${path}.to`, diagnostics);
    const asset =
      item["asset"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.asset`, "Missing payment.asset."),
          undefined)
        : validateAssetRefOrNative(item["asset"], `${path}.asset`, diagnostics);
    const amount =
      item["amount"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.amount`,
            "Missing payment.amount.",
          ),
          undefined)
        : validateDecimalAmountField(
            item["amount"],
            false,
            "INVALID_AMOUNT",
            `${path}.amount`,
            "payment.amount",
            diagnostics,
          );

    if (
      from !== undefined &&
      to !== undefined &&
      asset !== undefined &&
      amount !== undefined
    ) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        from,
        to,
        asset,
        amount,
      });
    }
  }
  return parsed;
}

function validateSacsArray(
  rawSacs: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestSacDeclaration[] {
  if (rawSacs === undefined) {
    return [];
  }
  const sacs = asUnknownArray(rawSacs);
  if (sacs === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "sacs", "sacs must be an array.");
    return [];
  }

  const parsed: ManifestSacDeclaration[] = [];
  for (let i = 0; i < sacs.length; i++) {
    const item = sacs[i];
    const path = `sacs[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "SAC declaration must be an object.");
      continue;
    }
    rejectUnknownKeys(item, SAC_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const asset =
      item["asset"] === undefined
        ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.asset`, "Missing sac.asset."),
          undefined)
        : validateAssetRefOrNative(item["asset"], `${path}.asset`, diagnostics);
    const source =
      item["source"] !== undefined
        ? validateAliasField(item["source"], `${path}.source`, diagnostics)
        : undefined;

    if (asset !== undefined) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        asset,
        ...(source !== undefined ? { source } : {}),
      });
    }
  }
  return parsed;
}

function validateClaimPredicateUint64Field(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Claim predicate time value must be a decimal string.");
    return undefined;
  }
  if (!/^\d+$/.test(value)) {
    addDiag(
      diagnostics,
      "INVALID_CLAIMABLE_BALANCE",
      path,
      "Claim predicate time value must be a non-negative integer decimal string.",
    );
    return undefined;
  }
  if (BigInt(value) > MAX_UINT64) {
    addDiag(
      diagnostics,
      "INVALID_CLAIMABLE_BALANCE",
      path,
      "Claim predicate time value exceeds the uint64 maximum.",
    );
    return undefined;
  }
  return value;
}

function validateClaimPredicate(
  rawPredicate: unknown,
  path: string,
  depth: number,
  diagnostics: ManifestDiagnostic[],
): ManifestClaimPredicate | undefined {
  if (depth > MAX_CLAIM_PREDICATE_DEPTH) {
    addDiag(
      diagnostics,
      "INVALID_CLAIMABLE_BALANCE",
      path,
      `Claim predicate nesting must not exceed ${String(MAX_CLAIM_PREDICATE_DEPTH)} levels.`,
    );
    return undefined;
  }
  if (!isPlainObject(rawPredicate)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Claim predicate must be an object.");
    return undefined;
  }

  const type = rawPredicate["type"];
  if (type === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.type`, "Missing claim predicate type.");
    return undefined;
  }
  if (typeof type !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", `${path}.type`, "Claim predicate type must be a string.");
    return undefined;
  }

  switch (type) {
    case "unconditional":
      rejectUnknownKeys(rawPredicate, UNCONDITIONAL_PREDICATE_KEYS, path, diagnostics);
      return { type: "unconditional" };
    case "beforeAbsoluteTime": {
      rejectUnknownKeys(rawPredicate, BEFORE_ABSOLUTE_TIME_PREDICATE_KEYS, path, diagnostics);
      const rawTime = rawPredicate["timeSeconds"];
      if (rawTime === undefined) {
        addDiag(
          diagnostics,
          "MISSING_REQUIRED_FIELD",
          `${path}.timeSeconds`,
          "Missing claim predicate timeSeconds.",
        );
        return undefined;
      }
      const timeSeconds = validateClaimPredicateUint64Field(
        rawTime,
        `${path}.timeSeconds`,
        diagnostics,
      );
      return timeSeconds === undefined ? undefined : { type, timeSeconds };
    }
    case "beforeRelativeTime": {
      rejectUnknownKeys(rawPredicate, BEFORE_RELATIVE_TIME_PREDICATE_KEYS, path, diagnostics);
      const rawSeconds = rawPredicate["seconds"];
      if (rawSeconds === undefined) {
        addDiag(
          diagnostics,
          "MISSING_REQUIRED_FIELD",
          `${path}.seconds`,
          "Missing claim predicate seconds.",
        );
        return undefined;
      }
      const seconds = validateClaimPredicateUint64Field(rawSeconds, `${path}.seconds`, diagnostics);
      return seconds === undefined ? undefined : { type, seconds };
    }
    case "and":
    case "or": {
      rejectUnknownKeys(rawPredicate, AND_OR_PREDICATE_KEYS, path, diagnostics);
      const rawPredicates = rawPredicate["predicates"];
      if (rawPredicates === undefined) {
        addDiag(
          diagnostics,
          "MISSING_REQUIRED_FIELD",
          `${path}.predicates`,
          "Missing claim predicate predicates.",
        );
        return undefined;
      }
      const predicates = asUnknownArray(rawPredicates);
      if (predicates === undefined) {
        addDiag(
          diagnostics,
          "INVALID_TYPE",
          `${path}.predicates`,
          "Claim predicate predicates must be an array.",
        );
        return undefined;
      }
      if (predicates.length === 0) {
        addDiag(
          diagnostics,
          "INVALID_CLAIMABLE_BALANCE",
          `${path}.predicates`,
          `Claim predicate "${type}" must contain at least one predicate.`,
        );
        return undefined;
      }
      const parsedPredicates: ManifestClaimPredicate[] = [];
      let valid = true;
      for (let i = 0; i < predicates.length; i++) {
        const nested = validateClaimPredicate(
          predicates[i],
          `${path}.predicates[${String(i)}]`,
          depth + 1,
          diagnostics,
        );
        if (nested === undefined) {
          valid = false;
        } else {
          parsedPredicates.push(nested);
        }
      }
      if (!valid) {
        return undefined;
      }
      return type === "and"
        ? { type: "and", predicates: parsedPredicates }
        : { type: "or", predicates: parsedPredicates };
    }
    case "not": {
      rejectUnknownKeys(rawPredicate, NOT_PREDICATE_KEYS, path, diagnostics);
      if (!Object.prototype.hasOwnProperty.call(rawPredicate, "predicate")) {
        addDiag(
          diagnostics,
          "MISSING_REQUIRED_FIELD",
          `${path}.predicate`,
          "Missing claim predicate predicate.",
        );
        return undefined;
      }
      const inner = validateClaimPredicate(
        rawPredicate["predicate"],
        `${path}.predicate`,
        depth + 1,
        diagnostics,
      );
      return inner === undefined ? undefined : { type: "not", predicate: inner };
    }
    default:
      addDiag(
        diagnostics,
        "INVALID_CLAIMABLE_BALANCE",
        `${path}.type`,
        'Claim predicate type must be one of "unconditional", "beforeAbsoluteTime", "beforeRelativeTime", "and", "or", or "not".',
      );
      return undefined;
  }
}

function validateClaimableBalanceClaimants(
  rawClaimants: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestClaimant[] | undefined {
  if (rawClaimants === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      path,
      "Missing claimable balance claimants.",
    );
    return undefined;
  }
  const claimants = asUnknownArray(rawClaimants);
  if (claimants === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", path, "claimable balance claimants must be an array.");
    return undefined;
  }
  if (claimants.length < 1 || claimants.length > MAX_CLAIMABLE_CLAIMANTS) {
    addDiag(
      diagnostics,
      "INVALID_CLAIMABLE_BALANCE",
      path,
      `Claimable balance claimants must contain between 1 and ${String(MAX_CLAIMABLE_CLAIMANTS)} entries.`,
    );
  }

  const parsed: ManifestClaimant[] = [];
  for (let i = 0; i < claimants.length; i++) {
    const item = claimants[i];
    const claimantPath = `${path}[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", claimantPath, "Claimant entry must be an object.");
      continue;
    }
    rejectUnknownKeys(item, CLAIMANT_KEYS, claimantPath, diagnostics);

    const destination =
      item["destination"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${claimantPath}.destination`,
            "Missing claimant destination.",
          ),
          undefined)
        : validateAliasField(item["destination"], `${claimantPath}.destination`, diagnostics);
    if (!Object.prototype.hasOwnProperty.call(item, "predicate")) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${claimantPath}.predicate`,
        "Missing claimant predicate.",
      );
      continue;
    }
    const predicate = validateClaimPredicate(
      item["predicate"],
      `${claimantPath}.predicate`,
      1,
      diagnostics,
    );
    if (destination !== undefined && predicate !== undefined) {
      parsed.push({ destination, predicate });
    }
  }
  return parsed;
}

function validateClaimableBalancesArray(
  rawClaimableBalances: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestClaimableBalance[] {
  if (rawClaimableBalances === undefined) {
    return [];
  }
  const balances = asUnknownArray(rawClaimableBalances);
  if (balances === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "claimableBalances", "claimableBalances must be an array.");
    return [];
  }

  const parsed: ManifestClaimableBalance[] = [];
  for (let i = 0; i < balances.length; i++) {
    const item = balances[i];
    const path = `claimableBalances[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Claimable balance declaration must be an object.");
      continue;
    }
    rejectUnknownKeys(item, CLAIMABLE_BALANCE_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const asset =
      item["asset"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.asset`,
            "Missing claimable balance asset.",
          ),
          undefined)
        : validateAssetRefOrNative(item["asset"], `${path}.asset`, diagnostics);
    const amount =
      item["amount"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.amount`,
            "Missing claimable balance amount.",
          ),
          undefined)
        : validateDecimalAmountField(
            item["amount"],
            false,
            "INVALID_AMOUNT",
            `${path}.amount`,
            "claimableBalance.amount",
            diagnostics,
          );
    const claimants = validateClaimableBalanceClaimants(
      item["claimants"],
      `${path}.claimants`,
      diagnostics,
    );

    if (asset !== undefined && amount !== undefined && claimants !== undefined) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        asset,
        amount,
        claimants,
      });
    }
  }
  return parsed;
}

function validateClaimableBalanceReference(
  value: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Claim balance must be a string.");
    return undefined;
  }
  if (CLAIMABLE_BALANCE_ID_HEX_PATTERN.test(value)) {
    if (!value.startsWith("00000000")) {
      addDiag(
        diagnostics,
        "INVALID_CLAIMABLE_BALANCE",
        path,
        "Claim balanceID must use the v0 type discriminator (00000000).",
      );
      return undefined;
    }
    return value.toLowerCase();
  }
  if (RESEED_KDF_ALIAS_PATTERN.test(value) && value !== "native") {
    return value;
  }
  addDiag(
    diagnostics,
    "INVALID_CLAIMABLE_BALANCE",
    path,
    "Claim balance must be a declared claimable balance alias or a 72-hex v0 BalanceID.",
  );
  return undefined;
}

function validateClaimableClaimsArray(
  rawClaimableClaims: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestClaimableClaim[] {
  if (rawClaimableClaims === undefined) {
    return [];
  }
  const claims = asUnknownArray(rawClaimableClaims);
  if (claims === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "claimableClaims", "claimableClaims must be an array.");
    return [];
  }

  const parsed: ManifestClaimableClaim[] = [];
  for (let i = 0; i < claims.length; i++) {
    const item = claims[i];
    const path = `claimableClaims[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Claimable balance claim must be an object.");
      continue;
    }
    rejectUnknownKeys(item, CLAIMABLE_CLAIM_KEYS, path, diagnostics);

    const claimant =
      item["claimant"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.claimant`,
            "Missing claimable claim claimant.",
          ),
          undefined)
        : validateAliasField(item["claimant"], `${path}.claimant`, diagnostics);
    const balance =
      item["balance"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.balance`,
            "Missing claimable claim balance.",
          ),
          undefined)
        : validateClaimableBalanceReference(item["balance"], `${path}.balance`, diagnostics);

    if (claimant !== undefined && balance !== undefined) {
      parsed.push({ claimant, balance });
    }
  }
  return parsed;
}

// https://developers.stellar.org/docs/build/guides/transactions/clawbacks
function poolArray(raw: unknown, name: string, diagnostics: ManifestDiagnostic[]): readonly unknown[] {
  if (raw === undefined) return [];
  const items = asUnknownArray(raw);
  if (items === undefined) addDiag(diagnostics, "INVALID_TYPE", name, `${name} must be an array.`);
  return items ?? [];
}

function poolPrice(raw: unknown, path: string, diagnostics: ManifestDiagnostic[]): { numerator: string; denominator: string } | undefined {
  if (!isPlainObject(raw)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Pool price must be an exact ratio.");
    return undefined;
  }
  rejectUnknownKeys(raw, new Set(["numerator", "denominator"]), path, diagnostics);
  const numerator = validateOfferInteger(raw["numerator"], `${path}.numerator`, "price", diagnostics);
  const denominator = validateOfferInteger(raw["denominator"], `${path}.denominator`, "price", diagnostics);
  return numerator === undefined || denominator === undefined ? undefined : { numerator, denominator };
}

function validatePools(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestLiquidityPool[] {
  const parsed: ManifestLiquidityPool[] = [];
  for (const [index, item] of poolArray(raw, "liquidityPools", diagnostics).entries()) {
    const path = `liquidityPools[${String(index)}]`;
    if (!isPlainObject(item)) { addDiag(diagnostics, "INVALID_TYPE", path, "Pool must be an object."); continue; }
    rejectUnknownKeys(item, new Set(["alias", "first", "second"]), path, diagnostics);
    const alias = requiredAlias(item, "alias", "pool alias", path, diagnostics);
    const first = requiredAssetItem(item, "first", "first reserve asset", path, diagnostics);
    const second = requiredAssetItem(item, "second", "second reserve asset", path, diagnostics);
    if (first !== undefined && first === second) addDiag(diagnostics, "INVALID_ENUM", path, "Pool assets must differ.");
    if (alias !== undefined && first !== undefined && second !== undefined) parsed.push({ alias, first, second });
  }
  return parsed;
}

function validatePoolShareTrustlines(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestPoolShareTrustline[] {
  const parsed: ManifestPoolShareTrustline[] = [];
  for (const [index, item] of poolArray(raw, "poolShareTrustlines", diagnostics).entries()) {
    const path = `poolShareTrustlines[${String(index)}]`;
    if (!isPlainObject(item)) { addDiag(diagnostics, "INVALID_TYPE", path, "Pool share trustline must be an object."); continue; }
    rejectUnknownKeys(item, new Set(["account", "pool", "limit"]), path, diagnostics);
    const account = requiredAlias(item, "account", "pool share account", path, diagnostics);
    const pool = requiredAlias(item, "pool", "pool alias", path, diagnostics);
    const limit = item["limit"] === undefined ? undefined : requiredAmount(item, "limit", "pool share limit", path, diagnostics, true);
    if (account !== undefined && pool !== undefined) parsed.push({ account, pool, ...(limit !== undefined ? { limit } : {}) });
  }
  return parsed;
}

function validatePoolOperations(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestPoolOperation[] {
  const parsed: ManifestPoolOperation[] = [];
  for (const [index, item] of poolArray(raw, "poolOperations", diagnostics).entries()) {
    const path = `poolOperations[${String(index)}]`;
    if (!isPlainObject(item)) { addDiag(diagnostics, "INVALID_TYPE", path, "Pool operation must be an object."); continue; }
    const type = item["type"];
    if (type !== "deposit" && type !== "withdraw") { addDiag(diagnostics, "INVALID_ENUM", `${path}.type`, "Expected deposit or withdraw."); continue; }
    rejectUnknownKeys(item, new Set(["alias", "account", "pool", "type", ...(type === "deposit"
      ? ["maxAmountA", "maxAmountB", "minPrice", "maxPrice"] : ["amount", "minAmountA", "minAmountB"])]), path, diagnostics);
    const alias = requiredAlias(item, "alias", "pool operation alias", path, diagnostics);
    const account = requiredAlias(item, "account", "pool operation account", path, diagnostics);
    const pool = requiredAlias(item, "pool", "pool alias", path, diagnostics);
    if (type === "deposit") {
      const maxAmountA = requiredAmount(item, "maxAmountA", "maximum amount A", path, diagnostics);
      const maxAmountB = requiredAmount(item, "maxAmountB", "maximum amount B", path, diagnostics);
      const minPrice = poolPrice(item["minPrice"], `${path}.minPrice`, diagnostics);
      const maxPrice = poolPrice(item["maxPrice"], `${path}.maxPrice`, diagnostics);
      if (minPrice !== undefined && maxPrice !== undefined && BigInt(minPrice.numerator) * BigInt(maxPrice.denominator) >
          BigInt(maxPrice.numerator) * BigInt(minPrice.denominator)) addDiag(diagnostics, "INVALID_AMOUNT", path, "Minimum price exceeds maximum price.");
      if (alias !== undefined && account !== undefined && pool !== undefined && maxAmountA !== undefined && maxAmountB !== undefined && minPrice !== undefined && maxPrice !== undefined)
        parsed.push({ type, alias, account, pool, maxAmountA, maxAmountB, minPrice, maxPrice });
    } else {
      const amount = requiredAmount(item, "amount", "pool shares", path, diagnostics);
      const minAmountA = requiredAmount(item, "minAmountA", "minimum amount A", path, diagnostics, true);
      const minAmountB = requiredAmount(item, "minAmountB", "minimum amount B", path, diagnostics, true);
      if (alias !== undefined && account !== undefined && pool !== undefined && amount !== undefined && minAmountA !== undefined && minAmountB !== undefined)
        parsed.push({ type, alias, account, pool, amount, minAmountA, minAmountB });
    }
  }
  return parsed;
}

function validateClawbacksArray(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestClawback[] {
  if (raw === undefined) return [];
  const items = asUnknownArray(raw);
  if (items === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "clawbacks", "Clawbacks must be an array.");
    return [];
  }
  const parsed: ManifestClawback[] = [];
  for (const [index, item] of items.entries()) {
    const path = `clawbacks[${String(index)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Clawback must be an object.");
      continue;
    }
    const type = item["type"];
    if (type !== "asset" && type !== "claimableBalance") {
      addDiag(diagnostics, "INVALID_ENUM", `${path}.type`, "Expected asset or claimableBalance.");
      continue;
    }
    rejectUnknownKeys(item, new Set(type === "asset"
      ? ["alias", "type", "issuer", "from", "asset", "amount"]
      : ["alias", "type", "issuer", "balance"]), path, diagnostics);
    const alias = requiredAlias(item, "alias", "clawback alias", path, diagnostics);
    const issuer = requiredAlias(item, "issuer", "clawback issuer", path, diagnostics);
    if (alias === undefined || issuer === undefined) continue;
    if (type === "asset") {
      const from = requiredAlias(item, "from", "clawback holder", path, diagnostics);
      const asset = requiredAlias(item, "asset", "issued asset", path, diagnostics);
      const amount = requiredAmount(item, "amount", "clawback amount", path, diagnostics);
      if (from !== undefined && asset !== undefined && amount !== undefined) {
        parsed.push({ alias, issuer, type, from, asset, amount });
      }
    } else {
      const balance = validateClaimableBalanceReference(item["balance"], `${path}.balance`, diagnostics);
      if (balance !== undefined) parsed.push({ alias, issuer, type, balance });
    }
  }
  return parsed;
}

// https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves
function validateSponsorships(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestSponsorship[] {
  if (raw === undefined) return [];
  const items = asUnknownArray(raw);
  if (items === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "sponsorships", "Sponsorships must be an array.");
    return [];
  }
  const result: ManifestSponsorship[] = [];
  const aliases = new Set<string>();
  const targets = new Set<string>();
  for (const [index, item] of items.entries()) {
    const path = `sponsorships[${String(index)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Sponsorship must be an object.");
      continue;
    }
    rejectUnknownKeys(item, new Set(["alias", "sponsor", "targetStep"]), path, diagnostics);
    const alias = requiredAlias(item, "alias", "sponsorship alias", path, diagnostics);
    const sponsor = requiredAlias(item, "sponsor", "sponsor account", path, diagnostics);
    const target = item["targetStep"];
    if (typeof target !== "string" || target.length > 128 || !/^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/.test(target)) {
      addDiag(diagnostics, "INVALID_TYPE", `${path}.targetStep`, "Target must be a planner step identifier.");
      continue;
    }
    if (alias === undefined || sponsor === undefined) continue;
    if (aliases.has(alias) || targets.has(target)) {
      addDiag(diagnostics, "INVALID_MANIFEST", path, "Sponsorship aliases and targets must be unique.");
      continue;
    }
    aliases.add(alias);
    targets.add(target);
    result.push({ alias, sponsor, targetStep: target });
  }
  return result;
}

function validateSponsorshipRevocations(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestSponsorshipRevocation[] {
  if (raw === undefined) return [];
  const items = asUnknownArray(raw);
  if (items === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "sponsorshipRevocations", "Sponsorship revocations must be an array.");
    return [];
  }
  const result: ManifestSponsorshipRevocation[] = [];
  const aliases = new Set<string>();
  const targets = new Set<string>();
  for (const [index, item] of items.entries()) {
    const path = `sponsorshipRevocations[${String(index)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Sponsorship revocation must be an object.");
      continue;
    }
    rejectUnknownKeys(item, new Set(["alias", "sponsorship"]), path, diagnostics);
    const alias = requiredAlias(item, "alias", "revocation alias", path, diagnostics);
    const sponsorship = requiredAlias(item, "sponsorship", "sponsorship alias", path, diagnostics);
    if (alias === undefined || sponsorship === undefined) continue;
    if (aliases.has(alias) || targets.has(sponsorship)) {
      addDiag(diagnostics, "INVALID_MANIFEST", path, "Revocation aliases and sponsorships must be unique.");
      continue;
    }
    aliases.add(alias);
    targets.add(sponsorship);
    result.push({ alias, sponsorship });
  }
  return result;
}

function validateBumpSequencesArray(
  rawBumpSequences: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestBumpSequence[] {
  if (rawBumpSequences === undefined) {
    return [];
  }
  const bumps = asUnknownArray(rawBumpSequences);
  if (bumps === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "bumpSequences", "bumpSequences must be an array.");
    return [];
  }

  const parsed: ManifestBumpSequence[] = [];
  for (let i = 0; i < bumps.length; i++) {
    const item = bumps[i];
    const path = `bumpSequences[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Bump sequence declaration must be an object.");
      continue;
    }
    rejectUnknownKeys(item, BUMP_SEQUENCE_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const account =
      item["account"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.account`,
            "Missing bump sequence account.",
          ),
          undefined)
        : validateAliasField(item["account"], `${path}.account`, diagnostics);

    let bumpTo: string | undefined;
    const rawBumpTo = item["bumpTo"];
    if (rawBumpTo === undefined) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${path}.bumpTo`,
        "Missing bump sequence bumpTo.",
      );
    } else if (typeof rawBumpTo !== "string") {
      addDiag(
        diagnostics,
        "INVALID_TYPE",
        `${path}.bumpTo`,
        "Bump sequence bumpTo must be a decimal string.",
      );
    } else if (!/^\d+$/.test(rawBumpTo) || BigInt(rawBumpTo) > MAX_INT64) {
      addDiag(
        diagnostics,
        "INVALID_BUMP_SEQUENCE",
        `${path}.bumpTo`,
        `Bump sequence bumpTo must be an unsigned integer decimal string between 0 and ${MAX_INT64.toString()}.`,
      );
    } else {
      bumpTo = rawBumpTo;
    }

    if (account !== undefined && bumpTo !== undefined) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        account,
        bumpTo,
      });
    }
  }
  return parsed;
}

function validateTrustLineFlagMap(
  rawFlags: unknown,
  path: string,
  diagnostics: ManifestDiagnostic[],
): ManifestTrustLineFlagMap | undefined {
  if (rawFlags === undefined) {
    addDiag(
      diagnostics,
      "MISSING_REQUIRED_FIELD",
      path,
      "Missing trustline flags.",
    );
    return undefined;
  }
  if (!isPlainObject(rawFlags)) {
    addDiag(diagnostics, "INVALID_TYPE", path, "Trustline flags must be an object.");
    return undefined;
  }
  rejectUnknownKeys(rawFlags, TRUSTLINE_FLAG_KEYS, path, diagnostics);
  if (Object.keys(rawFlags).length === 0) {
    addDiag(
      diagnostics,
      "INVALID_TRUSTLINE_FLAGS",
      path,
      "Trustline flags must specify at least one flag to set or clear.",
    );
    return undefined;
  }

  let valid = true;
  const flags: {
    authorized?: boolean;
    authorizedToMaintainLiabilities?: boolean;
    clawbackEnabled?: boolean;
  } = {};
  for (const key of ["authorized", "authorizedToMaintainLiabilities", "clawbackEnabled"] as const) {
    const value = rawFlags[key];
    if (value === undefined) {
      continue;
    }
    if (typeof value !== "boolean") {
      addDiag(
        diagnostics,
        "INVALID_TYPE",
        `${path}.${key}`,
        "Trustline flag values must be booleans.",
      );
      valid = false;
      continue;
    }
    flags[key] = value;
  }
  if (flags.authorized === true && flags.authorizedToMaintainLiabilities === true) {
    addDiag(
      diagnostics,
      "INVALID_TRUSTLINE_FLAGS",
      path,
      "Trustline flags authorized and authorizedToMaintainLiabilities are mutually exclusive.",
    );
    valid = false;
  }
  return valid ? flags : undefined;
}

const PATH_PAYMENT_BASE_KEYS = ["alias", "type", "from", "to", "sendAsset", "destAsset", "path"];
const PATH_PAYMENT_STRICT_SEND_KEYS = new Set([
  ...PATH_PAYMENT_BASE_KEYS,
  "sendAmount",
  "destMin",
]);
const PATH_PAYMENT_STRICT_RECEIVE_KEYS = new Set([
  ...PATH_PAYMENT_BASE_KEYS,
  "sendMax",
  "destAmount",
]);
const MAX_PATH_ASSETS = 5;

function validatePathPaymentsArray(
  rawPathPayments: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestPathPayment[] {
  if (rawPathPayments === undefined) {
    return [];
  }
  const pathPayments = asUnknownArray(rawPathPayments);
  if (pathPayments === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "pathPayments", "pathPayments must be an array.");
    return [];
  }

  const parsed: ManifestPathPayment[] = [];
  for (let i = 0; i < pathPayments.length; i++) {
    const item = pathPayments[i];
    const path = `pathPayments[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Path payment entry must be an object.");
      continue;
    }

    const type = item["type"];
    if (type === undefined) {
      addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.type`, "Missing path payment type.");
      continue;
    }
    if (type !== "strictSend" && type !== "strictReceive") {
      addDiag(
        diagnostics,
        "INVALID_ENUM",
        `${path}.type`,
        'Path payment type must be "strictSend" or "strictReceive".',
      );
      continue;
    }
    rejectUnknownKeys(
      item,
      type === "strictSend" ? PATH_PAYMENT_STRICT_SEND_KEYS : PATH_PAYMENT_STRICT_RECEIVE_KEYS,
      path,
      diagnostics,
    );

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const from = requiredAlias(item, "from", "path payment sender", path, diagnostics);
    const to = requiredAlias(item, "to", "path payment destination", path, diagnostics);
    const sendAsset = requiredAssetItem(
      item,
      "sendAsset",
      "path payment send asset",
      path,
      diagnostics,
    );
    const destAsset = requiredAssetItem(
      item,
      "destAsset",
      "path payment destination asset",
      path,
      diagnostics,
    );

    let pathAssets: readonly string[] | undefined;
    const rawPath = item["path"];
    if (rawPath !== undefined) {
      const entries = asUnknownArray(rawPath);
      if (entries === undefined) {
        addDiag(diagnostics, "INVALID_TYPE", `${path}.path`, "Path must be an array of asset aliases.");
      } else if (entries.length > MAX_PATH_ASSETS) {
        addDiag(
          diagnostics,
          "INVALID_PATH_PAYMENT",
          `${path}.path`,
          `Path must contain at most ${String(MAX_PATH_ASSETS)} intermediate assets.`,
        );
      } else {
        const resolved: string[] = [];
        let valid = true;
        for (let j = 0; j < entries.length; j++) {
          const assetAlias = validateAssetRefOrNative(
            entries[j],
            `${path}.path[${String(j)}]`,
            diagnostics,
          );
          if (assetAlias === undefined) {
            valid = false;
          } else {
            resolved.push(assetAlias);
          }
        }
        if (valid) {
          pathAssets = resolved;
        }
      }
    }

    let amountField: { readonly key: string; readonly value: string } | undefined;
    if (type === "strictSend") {
      const sendAmount = requiredAmount(
        item,
        "sendAmount",
        "path payment send amount",
        path,
        diagnostics,
      );
      const destMin = requiredAmount(
        item,
        "destMin",
        "path payment destination minimum",
        path,
        diagnostics,
      );
      if (sendAmount !== undefined && destMin !== undefined) {
        amountField = { key: "strictSend", value: `${sendAmount}|${destMin}` };
      }
    } else {
      const sendMax = requiredAmount(
        item,
        "sendMax",
        "path payment send maximum",
        path,
        diagnostics,
      );
      const destAmount = requiredAmount(
        item,
        "destAmount",
        "path payment destination amount",
        path,
        diagnostics,
      );
      if (sendMax !== undefined && destAmount !== undefined) {
        amountField = { key: "strictReceive", value: `${sendMax}|${destAmount}` };
      }
    }

    if (
      from !== undefined &&
      to !== undefined &&
      sendAsset !== undefined &&
      destAsset !== undefined &&
      amountField !== undefined
    ) {
      const [first = "", second = ""] = amountField.value.split("|");
      const common = {
        ...(alias !== undefined ? { alias } : {}),
        from,
        to,
        sendAsset,
        destAsset,
        ...(pathAssets !== undefined ? { path: pathAssets } : {}),
      };
      if (amountField.key === "strictSend") {
        parsed.push({ ...common, type: "strictSend", sendAmount: first, destMin: second });
      } else {
        parsed.push({ ...common, type: "strictReceive", sendMax: first, destAmount: second });
      }
    }
  }
  return parsed;
}

function requiredAlias(
  item: Record<string, unknown>,
  key: string,
  label: string,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  return item[key] === undefined
    ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.${key}`, `Missing ${label}.`),
      undefined)
    : validateAliasField(item[key], `${path}.${key}`, diagnostics);
}

function requiredAssetItem(
  item: Record<string, unknown>,
  key: string,
  label: string,
  path: string,
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  return item[key] === undefined
    ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.${key}`, `Missing ${label}.`),
      undefined)
    : validateAssetRefOrNative(item[key], `${path}.${key}`, diagnostics);
}

function requiredAmount(
  item: Record<string, unknown>,
  key: string,
  label: string,
  path: string,
  diagnostics: ManifestDiagnostic[],
  allowZero = false,
): string | undefined {
  return item[key] === undefined
    ? (addDiag(diagnostics, "MISSING_REQUIRED_FIELD", `${path}.${key}`, `Missing ${label}.`),
      undefined)
    : validateDecimalAmountField(
        item[key],
        allowZero,
        "INVALID_AMOUNT",
        `${path}.${key}`,
        label,
        diagnostics,
      );
}

const OFFER_FIELDS = ["alias", "type", "seller", "selling", "buying", "price"];
const OFFER_KEYS: Record<ManifestOffer["type"], ReadonlySet<string>> = {
  manageBuyOffer: new Set([...OFFER_FIELDS, "offerId", "buyAmount"]),
  manageSellOffer: new Set([...OFFER_FIELDS, "offerId", "amount"]),
  createPassiveSellOffer: new Set([...OFFER_FIELDS, "amount"]),
};
const OFFER_PRICE_KEYS = new Set(["numerator", "denominator"]);

function validateOfferInteger(
  value: unknown,
  path: string,
  field: "offerId" | "price",
  diagnostics: ManifestDiagnostic[],
): string | undefined {
  const isId = field === "offerId";
  if (value === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", path, "Missing required offer field.");
  } else if (typeof value !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", path, "Expected an integer decimal string.");
  } else if (isId && value === "0") {
    return value;
  } else if (/^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= (isId ? MAX_INT64 : 2_147_483_647n)) {
    return value;
  } else {
    addDiag(
      diagnostics,
      "INVALID_OFFER",
      path,
      isId
        ? 'Use "0" for creation or a positive int64 offer ID without leading zeros.'
        : "Expected a positive int32 price component without leading zeros.",
    );
  }
  return undefined;
}

// Buy prices use selling units per unit bought. Sell prices use buying units
// per unit sold. Preserve the submitted ratio, including non-reduced fractions.
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-buy-offer
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-sell-offer
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#create-passive-sell-offer
function validateOffersArray(raw: unknown, diagnostics: ManifestDiagnostic[]): ManifestOffer[] {
  if (raw === undefined) return [];
  const items = asUnknownArray(raw);
  if (items === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "offers", "Offers must be an array.");
    return [];
  }
  const parsed: ManifestOffer[] = [];
  for (const [index, item] of items.entries()) {
    const path = `offers[${String(index)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Offer must be an object.");
      continue;
    }
    const type = item["type"];
    if (type !== "manageBuyOffer" && type !== "manageSellOffer" && type !== "createPassiveSellOffer") {
      addDiag(
        diagnostics,
        type === undefined ? "MISSING_REQUIRED_FIELD" : "INVALID_ENUM",
        `${path}.type`,
        "Expected manageBuyOffer, manageSellOffer or createPassiveSellOffer.",
      );
      continue;
    }
    rejectUnknownKeys(item, OFFER_KEYS[type], path, diagnostics);
    const alias = requiredAlias(item, "alias", "offer alias", path, diagnostics);
    const seller = requiredAlias(item, "seller", "offer seller", path, diagnostics);
    const selling = requiredAssetItem(item, "selling", "selling asset", path, diagnostics);
    const buying = requiredAssetItem(item, "buying", "buying asset", path, diagnostics);
    if (selling !== undefined && selling === buying) {
      addDiag(diagnostics, "INVALID_OFFER", `${path}.buying`, "Buying and selling assets must differ.");
    }
    const key = type === "manageBuyOffer" ? "buyAmount" : "amount";
    const offerId = type === "createPassiveSellOffer"
      ? undefined
      : validateOfferInteger(item["offerId"], `${path}.offerId`, "offerId", diagnostics);
    const allowZero = offerId !== undefined && offerId !== "0";
    const amount = requiredAmount(item, key, "offer amount", path, diagnostics, allowZero);

    const rawPrice = item["price"];
    if (!isPlainObject(rawPrice)) {
      addDiag(
        diagnostics,
        rawPrice === undefined ? "MISSING_REQUIRED_FIELD" : "INVALID_TYPE",
        `${path}.price`,
        "Expected a price object with numerator and denominator.",
      );
      continue;
    }
    rejectUnknownKeys(rawPrice, OFFER_PRICE_KEYS, `${path}.price`, diagnostics);
    const numerator = validateOfferInteger(rawPrice["numerator"], `${path}.price.numerator`, "price", diagnostics);
    const denominator = validateOfferInteger(rawPrice["denominator"], `${path}.price.denominator`, "price", diagnostics);
    if (
      alias === undefined || seller === undefined || selling === undefined || buying === undefined ||
      numerator === undefined || denominator === undefined || amount === undefined
    ) {
      continue;
    }
    const common = { alias, seller, selling, buying, price: { numerator, denominator } };
    if (type === "createPassiveSellOffer") {
      parsed.push({ ...common, type, amount });
    } else if (offerId !== undefined) {
      parsed.push(type === "manageBuyOffer"
        ? { ...common, type, offerId, buyAmount: amount }
        : { ...common, type, offerId, amount });
    }
  }
  return parsed;
}

function validateTrustlineFlagsArray(
  rawTrustlineFlags: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestTrustlineFlagChange[] {
  if (rawTrustlineFlags === undefined) {
    return [];
  }
  const changes = asUnknownArray(rawTrustlineFlags);
  if (changes === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "trustlineFlags", "trustlineFlags must be an array.");
    return [];
  }

  const parsed: ManifestTrustlineFlagChange[] = [];
  for (let i = 0; i < changes.length; i++) {
    const item = changes[i];
    const path = `trustlineFlags[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(
        diagnostics,
        "INVALID_TYPE",
        path,
        "Trustline flag change declaration must be an object.",
      );
      continue;
    }
    rejectUnknownKeys(item, TRUSTLINE_FLAG_CHANGE_KEYS, path, diagnostics);

    const alias =
      item["alias"] !== undefined
        ? validateAliasField(item["alias"], `${path}.alias`, diagnostics)
        : undefined;
    const issuer =
      item["issuer"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.issuer`,
            "Missing trustline flag change issuer.",
          ),
          undefined)
        : validateAliasField(item["issuer"], `${path}.issuer`, diagnostics);
    const trustor =
      item["trustor"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.trustor`,
            "Missing trustline flag change trustor.",
          ),
          undefined)
        : validateAliasField(item["trustor"], `${path}.trustor`, diagnostics);

    let asset: string | undefined;
    if (item["asset"] === undefined) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${path}.asset`,
        "Missing trustline flag change asset.",
      );
    } else if (item["asset"] === "native") {
      addDiag(
        diagnostics,
        "INVALID_ENUM",
        `${path}.asset`,
        'Trustline flags cannot target the "native" XLM asset; specify an issued asset alias.',
      );
    } else {
      asset = validateAliasField(item["asset"], `${path}.asset`, diagnostics);
    }

    const flags = validateTrustLineFlagMap(item["flags"], `${path}.flags`, diagnostics);

    if (issuer !== undefined && trustor !== undefined && asset !== undefined && flags !== undefined) {
      parsed.push({
        ...(alias !== undefined ? { alias } : {}),
        issuer,
        trustor,
        asset,
        flags,
      });
    }
  }
  return parsed;
}

function validateDataEntriesArray(
  rawDataEntries: unknown,
  diagnostics: ManifestDiagnostic[],
): readonly ManifestDataEntry[] {
  if (rawDataEntries === undefined) {
    return [];
  }
  const entries = asUnknownArray(rawDataEntries);
  if (entries === undefined) {
    addDiag(diagnostics, "INVALID_TYPE", "dataEntries", "dataEntries must be an array.");
    return [];
  }

  const parsed: ManifestDataEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const item = entries[i];
    const path = `dataEntries[${String(i)}]`;
    if (!isPlainObject(item)) {
      addDiag(diagnostics, "INVALID_TYPE", path, "Data entry declaration must be an object.");
      continue;
    }
    rejectUnknownKeys(item, DATA_ENTRY_KEYS, path, diagnostics);

    const account =
      item["account"] === undefined
        ? (addDiag(
            diagnostics,
            "MISSING_REQUIRED_FIELD",
            `${path}.account`,
            "Missing data entry account.",
          ),
          undefined)
        : validateAliasField(item["account"], `${path}.account`, diagnostics);

    let name: string | undefined;
    const rawName = item["name"];
    if (rawName === undefined) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${path}.name`,
        "Missing data entry name.",
      );
    } else if (typeof rawName !== "string") {
      addDiag(diagnostics, "INVALID_TYPE", `${path}.name`, "Data entry name must be a string.");
    } else if (rawName.length === 0) {
      addDiag(
        diagnostics,
        "INVALID_DATA_ENTRY",
        `${path}.name`,
        "Data entry name must not be empty.",
      );
    } else if (utf8ByteLength(rawName) > MAX_DATA_NAME_BYTES) {
      addDiag(
        diagnostics,
        "INVALID_DATA_ENTRY",
        `${path}.name`,
        "Data entry name must be at most 64 UTF-8 bytes.",
      );
    } else {
      name = rawName;
    }

    let value: string | null | undefined;
    if (!Object.prototype.hasOwnProperty.call(item, "value")) {
      addDiag(
        diagnostics,
        "MISSING_REQUIRED_FIELD",
        `${path}.value`,
        "Missing data entry value; use null to delete the entry.",
      );
    } else if (item["value"] === null) {
      value = null;
    } else if (typeof item["value"] !== "string") {
      addDiag(
        diagnostics,
        "INVALID_TYPE",
        `${path}.value`,
        "Data entry value must be a string or null.",
      );
    } else if (utf8ByteLength(item["value"]) > MAX_DATA_VALUE_BYTES) {
      addDiag(
        diagnostics,
        "INVALID_DATA_ENTRY",
        `${path}.value`,
        "Data entry value must be at most 64 UTF-8 bytes.",
      );
    } else {
      value = item["value"];
    }

    if (account !== undefined && name !== undefined && value !== undefined) {
      parsed.push({ account, name, value });
    }
  }
  return parsed;
}

/**
 * Validates an unknown manifest payload against the declared manifest version's schema rules.
 * Pure, deterministic, never mutates or coerces invalid inputs, and never reads
 * environment variables or files.
 */
export function validateManifestSchema(raw: unknown): ManifestSchemaValidationResult {
  const diagnostics: ManifestDiagnostic[] = [];

  if (!isPlainObject(raw)) {
    addDiag(
      diagnostics,
      "INVALID_MANIFEST",
      "$",
      "Manifest root must be a non-null plain object.",
    );
    return { ok: false, diagnostics };
  }

  const rawVersion = raw["version"];
  rejectUnknownKeys(raw, rawVersion === 1 ? V1_KEYS : V2_KEYS, "", diagnostics);
  let validVersion: ReseedManifest["version"] | undefined;
  if (rawVersion === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", "version", "Missing required field version.");
  } else if (typeof rawVersion !== "number" || !Number.isInteger(rawVersion)) {
    addDiag(diagnostics, "INVALID_TYPE", "version", "Manifest version must be an integer.");
  } else if (rawVersion !== 1 && rawVersion !== RESEED_MANIFEST_VERSION) {
    addDiag(
      diagnostics,
      "UNSUPPORTED_VERSION",
      "version",
      `Unsupported manifest version ${String(rawVersion)}; expected 1 or ${String(RESEED_MANIFEST_VERSION)}.`,
    );
  } else {
    validVersion = rawVersion;
  }

  const rawNetwork = raw["network"];
  let validNetwork: SupportedNetwork | undefined;
  if (rawNetwork === undefined) {
    addDiag(diagnostics, "MISSING_REQUIRED_FIELD", "network", "Missing required field network.");
  } else if (typeof rawNetwork !== "string") {
    addDiag(diagnostics, "INVALID_TYPE", "network", "network must be a string.");
  } else {
    try {
      assertSupportedNetworkName(rawNetwork);
      validNetwork = rawNetwork;
    } catch (error) {
      if (error instanceof MainnetRefusedError) {
        addDiag(diagnostics, "MAINNET_REFUSED", "network", error.message);
      } else {
        addDiag(
          diagnostics,
          "UNSUPPORTED_NETWORK",
          "network",
          'Unsupported network. Only "quickstart", "testnet", and "futurenet" are allowed.',
        );
      }
    }
  }

  const seed =
    raw["seed"] !== undefined ? validateSeedSection(raw["seed"], diagnostics) : undefined;
  const accounts = validateAccountsArray(raw["accounts"], diagnostics, validVersion === 2);
  const assets = validateAssetsArray(raw["assets"], diagnostics);
  const trustlines = validateTrustlinesArray(raw["trustlines"], diagnostics);
  const payments = validatePaymentsArray(raw["payments"], diagnostics);
  const sacs = validateSacsArray(raw["sacs"], diagnostics);
  const dataEntries = validateDataEntriesArray(raw["dataEntries"], diagnostics);
  const claimableBalances = validateClaimableBalancesArray(raw["claimableBalances"], diagnostics);
  const claimableClaims = validateClaimableClaimsArray(raw["claimableClaims"], diagnostics);
  const bumpSequences = validateBumpSequencesArray(raw["bumpSequences"], diagnostics);
  const trustlineFlags = validateTrustlineFlagsArray(raw["trustlineFlags"], diagnostics);
  const pathPayments = validatePathPaymentsArray(raw["pathPayments"], diagnostics);
  const offers = validVersion === 2 ? validateOffersArray(raw["offers"], diagnostics) : [];
  const clawbacks = validVersion === 2 ? validateClawbacksArray(raw["clawbacks"], diagnostics) : [];
  const sponsorships = validVersion === 2 ? validateSponsorships(raw["sponsorships"], diagnostics) : [];
  const sponsorshipRevocations = validVersion === 2 ? validateSponsorshipRevocations(raw["sponsorshipRevocations"], diagnostics) : [];
  for (const [index, account] of accounts.entries()) {
    const funding = account.funding;
    if (funding?.method !== "createAccount" || !/^0+(?:\.0+)?$/.test(funding.startingBalance)) continue;
    if (!sponsorships.some((entry) => entry.targetStep === `account:${account.alias}` && entry.sponsor === funding.from)) {
      addDiag(diagnostics, "INVALID_AMOUNT", `accounts[${String(index)}].funding.startingBalance`,
        "Zero starting balance requires sponsorship by the funding account.");
    }
  }
  const liquidityPools = validVersion === 2 ? validatePools(raw["liquidityPools"], diagnostics) : [];
  const poolShareTrustlines = validVersion === 2 ? validatePoolShareTrustlines(raw["poolShareTrustlines"], diagnostics) : [];
  const poolOperations = validVersion === 2 ? validatePoolOperations(raw["poolOperations"], diagnostics) : [];

  if (diagnostics.length > 0 || validVersion === undefined || validNetwork === undefined) {
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    manifest: {
      ...(validVersion === 2 ? { version: validVersion, offers, ...(raw["clawbacks"] !== undefined ? { clawbacks } : {}), ...(raw["sponsorships"] !== undefined ? { sponsorships } : {}), ...(raw["sponsorshipRevocations"] !== undefined ? { sponsorshipRevocations } : {}),
        ...(raw["liquidityPools"] !== undefined ? { liquidityPools } : {}),
        ...(raw["poolShareTrustlines"] !== undefined ? { poolShareTrustlines } : {}),
        ...(raw["poolOperations"] !== undefined ? { poolOperations } : {}) } : { version: validVersion }),
      network: validNetwork,
      ...(seed !== undefined ? { seed } : {}),
      accounts,
      assets,
      trustlines,
      payments,
      sacs,
      dataEntries,
      claimableBalances,
      claimableClaims,
      bumpSequences,
      trustlineFlags,
      pathPayments,
    },
    diagnostics: [],
  };
}

/**
 * Parses and strictly validates an unknown manifest payload, throwing
 * {@link ManifestValidationError} if schema validation fails.
 */
export function parseManifestSchema(raw: unknown): ReseedManifest {
  const result = validateManifestSchema(raw);
  if (!result.ok) {
    throw new ManifestValidationError(result.diagnostics);
  }
  return result.manifest;
}
