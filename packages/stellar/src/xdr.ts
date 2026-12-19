import { Address, Asset, getLiquidityPoolId, Keypair, LiquidityPoolFeeV18, LiquidityPoolId, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  InvalidInputError,
  StellarBoundaryError,
  UnsupportedLedgerEntryError,
} from "./errors.js";

/**
 * Classic issued Stellar asset reference (`CODE:ISSUER`).
 *
 * @see https://developers.stellar.org/docs/glossary/assets
 */
export interface IssuedAssetRef {
  readonly type: "issued";
  readonly code: string;
  readonly issuer: string;
}

export type ClassicAssetRef = { readonly type: "native" } | IssuedAssetRef;

/**
 * Soroban contract data durability tier.
 *
 * @see https://developers.stellar.org/docs/learn/smart-contract-internals/state-archival
 */
export type ContractDataDurability = "persistent" | "temporary";

/**
 * Typed key specification for building `LedgerKey.contractData` XDR keys.
 */
export type ContractDataKeyInput =
  | { readonly kind: "instance" }
  | {
      readonly kind: "symbol";
      readonly symbol: string;
      readonly durability: ContractDataDurability;
    }
  | {
      readonly kind: "rawKeyXdr";
      readonly keyScValBase64: string;
      readonly durability: ContractDataDurability;
    };

export interface DecodedAccountThresholds {
  readonly masterWeight: number;
  readonly low: number;
  readonly medium: number;
  readonly high: number;
}

export type DecodedSignerType = "ed25519" | "preAuthTx" | "sha256Hash" | "signedPayload";

export interface DecodedAccountSigner {
  readonly type: DecodedSignerType;
  readonly key: string;
  readonly weight: number;
}

export interface DecodedAccountEntry {
  readonly type: "account";
  readonly accountId: string;
  readonly balanceStroops: string;
  readonly sequence: string;
  readonly numSubEntries: number;
  /** Optional `G...` Ed25519 inflation destination (`null` when unset in XDR; deprecated since CAP-0026). */
  readonly inflationDest: string | null;
  readonly flags: number;
  readonly homeDomain: string;
  readonly thresholds: DecodedAccountThresholds;
  readonly signers: readonly DecodedAccountSigner[];
}

export interface DecodedTrustlineEntry {
  readonly type: "trustline";
  readonly accountId: string;
  readonly asset: ClassicAssetRef;
  readonly balanceStroops: string;
  readonly limitStroops: string;
  readonly flags: number;
}

/** Pool shares are identified by a pool ID and cannot be transferred as classic assets. */
export interface DecodedPoolShareTrustlineEntry {
  readonly type: "poolShareTrustline";
  readonly accountId: string;
  readonly poolId: string;
  readonly balanceStroops: string;
  readonly limitStroops: string;
  readonly flags: number;
}

export interface DecodedLiquidityPoolEntry {
  readonly type: "liquidityPool";
  readonly poolId: string;
  readonly assetA: ClassicAssetRef;
  readonly assetB: ClassicAssetRef;
  readonly fee: number;
  readonly reserveAStroops: string;
  readonly reserveBStroops: string;
  readonly totalSharesStroops: string;
  readonly trustlineCount: string;
}

export type DecodedContractExecutable =
  | { readonly type: "stellarAsset" }
  | { readonly type: "wasm"; readonly wasmHashHex: string }
  | { readonly type: "externalRef"; readonly ownerContractId: string };

export interface DecodedContractInstance {
  readonly executable: DecodedContractExecutable;
}

export interface DecodedContractDataEntry {
  readonly type: "contractData";
  readonly contractId: string;
  readonly durability: ContractDataDurability;
  readonly keyType: string;
  readonly keyXdr: string;
  readonly valType: string;
  readonly valXdr: string;
  readonly instance?: DecodedContractInstance;
}

export interface DecodedDataEntry {
  readonly type: "data";
  readonly accountId: string;
  readonly name: string;
  /** Canonical base64 of the raw entry value bytes (always present; may be empty). */
  readonly valueBase64: string;
  /** Present only when the raw bytes are valid UTF-8 and round-trip losslessly. */
  readonly valueUtf8?: string;
}

export type DecodedClaimPredicate =
  | { readonly type: "unconditional" }
  | { readonly type: "beforeAbsoluteTime"; readonly timeSeconds: string }
  | { readonly type: "beforeRelativeTime"; readonly seconds: string }
  | { readonly type: "and"; readonly predicates: readonly DecodedClaimPredicate[] }
  | { readonly type: "or"; readonly predicates: readonly DecodedClaimPredicate[] }
  | { readonly type: "not"; readonly predicate: DecodedClaimPredicate };

export interface DecodedClaimant {
  readonly destination: string;
  readonly predicate: DecodedClaimPredicate;
}

export interface DecodedClaimableBalanceEntry {
  readonly type: "claimableBalance";
  readonly balanceIdHex: string;
  readonly asset: ClassicAssetRef;
  readonly amountStroops: string;
  readonly flags?: number;
  readonly claimants: readonly DecodedClaimant[];
}

/** A standing offer. The price is buying units per unit of selling. */
export interface DecodedOfferEntry {
  readonly type: "offer";
  readonly sellerId: string;
  readonly offerId: string;
  readonly selling: ClassicAssetRef;
  readonly buying: ClassicAssetRef;
  readonly amountStroops: string;
  readonly price: { readonly n: number; readonly d: number };
  readonly flags: number;
}

export type DecodedOfferResult = {
  readonly operationType: "manageBuyOffer" | "manageSellOffer" | "createPassiveSellOffer";
} & (
  | { readonly effect: "created" | "updated"; readonly offer: DecodedOfferEntry }
  | { readonly effect: "deleted" }
);

export type DecodedLedgerEntryData =
  | DecodedOfferEntry
  | DecodedAccountEntry
  | DecodedTrustlineEntry
  | DecodedPoolShareTrustlineEntry
  | DecodedLiquidityPoolEntry
  | DecodedDataEntry
  | DecodedClaimableBalanceEntry
  | DecodedContractDataEntry;

export type DecodedLedgerKey =
  | { readonly type: "offer"; readonly sellerId: string; readonly offerId: string }
  | { readonly type: "account"; readonly accountId: string }
  | { readonly type: "trustline"; readonly accountId: string; readonly asset: ClassicAssetRef }
  | { readonly type: "poolShareTrustline"; readonly accountId: string; readonly poolId: string }
  | { readonly type: "liquidityPool"; readonly poolId: string }
  | { readonly type: "data"; readonly accountId: string; readonly name: string }
  | { readonly type: "claimableBalance"; readonly balanceIdHex: string }
  | {
      readonly type: "contractData";
      readonly contractId: string;
      readonly durability: ContractDataDurability;
      readonly keyType: string;
      readonly keyXdr: string;
    };

/** Maximum UTF-8 byte length of a data entry name (ADR-0008 D2; official ManageData bound). */
const MAX_DATA_NAME_BYTES = 64;

/** Maximum nesting depth accepted when decoding claim predicates (ADR-0009 D2). */
const MAX_CLAIM_PREDICATE_DEPTH = 32;

const CLAIMABLE_BALANCE_ID_HEX_PATTERN = /^[0-9a-fA-F]{72}$/;

const UTF8_ENCODER = new TextEncoder();

function assertDataName(name: string): void {
  if (typeof name !== "string") {
    throw new InvalidInputError("Data entry name must be a string.");
  }
  if (UTF8_ENCODER.encode(name).length > MAX_DATA_NAME_BYTES) {
    throw new InvalidInputError("Data entry name must be at most 64 UTF-8 bytes.");
  }
}

/**
 * Parses and validates a v0 claimable balance ID from its 72-character hex
 * XDR form (ADR-0009 D2). Returns the SDK-typed ID; throws sanitized
 * `InvalidInputError` for malformed, non-v0, or non-canonical input.
 */
export function parseClaimableBalanceIdHex(balanceIdHex: string): xdr.ClaimableBalanceId {
  if (typeof balanceIdHex !== "string" || !CLAIMABLE_BALANCE_ID_HEX_PATTERN.test(balanceIdHex)) {
    throw new InvalidInputError(
      "Claimable balance ID must be 72 hexadecimal characters (v0 type plus 32-byte hash).",
    );
  }
  const normalized = balanceIdHex.toLowerCase();
  let parsed: xdr.ClaimableBalanceId;
  try {
    parsed = xdr.ClaimableBalanceId.fromXdr(normalized, "hex");
  } catch {
    throw new InvalidInputError("Invalid claimable balance ID XDR.");
  }
  if (parsed.toXdr("hex") !== normalized) {
    throw new InvalidInputError("Claimable balance ID is not canonical v0 hex.");
  }
  return parsed;
}

// RFC 4648 canonical standard Base64: no whitespace, standard alphabet, exact
// "=" / "==" padding, and zero-valued unused trailing padding bits.
const CANONICAL_BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{4}|[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)$/;

function wrapDecodeError(label: string, error: unknown): StellarBoundaryError {
  if (error instanceof StellarBoundaryError) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new InvalidInputError(`Invalid ${label} XDR: ${detail}`);
}

export function assertValidPublicKey(accountId: string, label = "Account identifier"): void {
  if (typeof accountId !== "string" || !StrKey.isValidEd25519PublicKey(accountId)) {
    throw new InvalidInputError(
      `${label} must be a valid Stellar Ed25519 public key (G...).`,
    );
  }
}

function assertValidContractId(contractId: string): void {
  if (typeof contractId !== "string" || !StrKey.isValidContract(contractId)) {
    throw new InvalidInputError("Contract identifier must be a valid Stellar contract ID (C...).");
  }
}

export function assertCanonicalBase64(rawBase64: string, label: string): string {
  if (
    typeof rawBase64 !== "string" ||
    rawBase64.length === 0 ||
    rawBase64.length % 4 !== 0 ||
    !CANONICAL_BASE64_PATTERN.test(rawBase64)
  ) {
    throw new InvalidInputError(`Non-canonical or malformed base64 string for ${label}.`);
  }
  const decoded = Buffer.from(rawBase64, "base64");
  if (decoded.toString("base64") !== rawBase64) {
    throw new InvalidInputError(`Non-canonical or malformed base64 string for ${label}.`);
  }
  return rawBase64;
}

export function assertRuntimeObject(value: unknown, message: string): void {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new InvalidInputError(message);
  }
}

export function toSdkAsset(asset: IssuedAssetRef): Asset {
  assertRuntimeObject(asset, "Issued asset must specify type, asset code, and issuer.");
  const runtimeType: unknown = asset.type;
  if (
    runtimeType !== "issued" ||
    typeof asset.code !== "string" ||
    typeof asset.issuer !== "string"
  ) {
    throw new InvalidInputError("Issued asset must specify type, asset code, and issuer.");
  }
  assertValidPublicKey(asset.issuer, "Asset issuer");
  try {
    return new Asset(asset.code, asset.issuer);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new InvalidInputError(`Invalid issued asset: ${detail}`);
  }
}

function toPoolReserveAsset(asset: ClassicAssetRef): Asset {
  assertRuntimeObject(asset, "Pool reserve asset is required.");
  if (asset.type === "native") return Asset.native();
  return toSdkAsset(asset);
}

function poolIdHex(value: string): string {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new InvalidInputError("Pool ID must be 32 hexadecimal bytes.");
  }
  return value.toLowerCase();
}

/** Resolve protocol ordering and the constant-product pool ID using the SDK.
 * @see https://developers.stellar.org/docs/learn/fundamentals/liquidity-on-stellar-sdex-liquidity-pools
 */
export function deriveLiquidityPoolIdentity(first: ClassicAssetRef, second: ClassicAssetRef): {
  readonly poolId: string; readonly assetA: ClassicAssetRef; readonly assetB: ClassicAssetRef; readonly fee: number;
} {
  const firstAsset = toPoolReserveAsset(first);
  const secondAsset = toPoolReserveAsset(second);
  const order = Asset.compare(firstAsset, secondAsset);
  if (order === 0) throw new InvalidInputError("Pool reserve assets must differ.");
  const [assetA, assetB] = order < 0 ? [firstAsset, secondAsset] : [secondAsset, firstAsset];
  const [refA, refB] = order < 0 ? [first, second] : [second, first];
  const fee = LiquidityPoolFeeV18;
  const poolId = Buffer.from(getLiquidityPoolId("constant_product", { assetA, assetB, fee })).toString("hex");
  return { poolId, assetA: refA, assetB: refB, fee };
}

export function buildPoolShareTrustlineLedgerKeyXdr(accountId: string, poolId: string): xdr.LedgerKey {
  assertValidPublicKey(accountId);
  return xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({
    accountId: Keypair.fromPublicKey(accountId).xdrPublicKey(),
    asset: new LiquidityPoolId(poolIdHex(poolId)).toXdrObject(),
  }));
}

/** Build an exact RPC ledger key for a pool share trustline. */
export function buildPoolShareTrustlineLedgerKeyBase64(accountId: string, poolId: string): string {
  return buildPoolShareTrustlineLedgerKeyXdr(accountId, poolId).toXdr("base64");
}

export function buildLiquidityPoolLedgerKeyXdr(poolId: string): xdr.LedgerKey {
  return xdr.LedgerKey.liquidityPool(new xdr.LedgerKeyLiquidityPool({
    liquidityPoolId: xdr.PoolId.fromXdrObject(Buffer.from(poolIdHex(poolId), "hex")),
  }));
}

/** Build an exact RPC ledger key for a liquidity pool. */
export function buildLiquidityPoolLedgerKeyBase64(poolId: string): string {
  return buildLiquidityPoolLedgerKeyXdr(poolId).toXdr("base64");
}

function toDurabilityXdr(durability: ContractDataDurability): xdr.ContractDataDurability {
  switch (durability) {
    case "persistent":
      return xdr.ContractDataDurability.persistent;
    case "temporary":
      return xdr.ContractDataDurability.temporary;
    default:
      throw new InvalidInputError(
        'Contract data durability must be "persistent" or "temporary".',
      );
  }
}

function decodeDurabilityXdr(durability: xdr.ContractDataDurability): ContractDataDurability {
  switch (durability.name) {
    case "persistent":
      return "persistent";
    case "temporary":
      return "temporary";
    default:
      throw new InvalidInputError("Invalid ContractDataDurability XDR value.");
  }
}

function encodePublicKeyXdr(publicKey: xdr.PublicKey): string {
  return StrKey.encodeEd25519PublicKey(publicKey.value.toBytes());
}

function decodeTrustlineAssetXdr(asset: xdr.TrustLineAsset): ClassicAssetRef {
  switch (asset.type) {
    case "assetTypeNative":
      return { type: "native" };
    case "assetTypeCreditAlphanum4": {
      const sdkAsset = Asset.fromOperation(xdr.Asset.assetTypeCreditAlphanum4(asset.value));
      return {
        type: "issued",
        code: sdkAsset.getCode(),
        issuer: encodePublicKeyXdr(asset.value.issuer),
      };
    }
    case "assetTypeCreditAlphanum12": {
      const sdkAsset = Asset.fromOperation(xdr.Asset.assetTypeCreditAlphanum12(asset.value));
      return {
        type: "issued",
        code: sdkAsset.getCode(),
        issuer: encodePublicKeyXdr(asset.value.issuer),
      };
    }
    case "assetTypePoolShare":
      throw new UnsupportedLedgerEntryError("trustline:assetTypePoolShare");
  }
}

export function decodeClassicAssetXdr(asset: xdr.Asset): ClassicAssetRef {
  switch (asset.type) {
    case "assetTypeNative":
      return { type: "native" };
    case "assetTypeCreditAlphanum4":
    case "assetTypeCreditAlphanum12": {
      const sdkAsset = Asset.fromOperation(asset);
      return {
        type: "issued",
        code: sdkAsset.getCode(),
        issuer: encodePublicKeyXdr(asset.value.issuer),
      };
    }
    default:
      throw new InvalidInputError("Invalid asset XDR value.");
  }
}

function decodeSignerXdr(signer: xdr.Signer): DecodedAccountSigner {
  const key = signer.key;
  switch (key.type) {
    case "signerKeyTypeEd25519":
      return {
        type: "ed25519",
        key: StrKey.encodeEd25519PublicKey(key.value.toBytes()),
        weight: signer.weight,
      };
    case "signerKeyTypePreAuthTx":
      return {
        type: "preAuthTx",
        key: StrKey.encodePreAuthTx(key.value.toBytes()),
        weight: signer.weight,
      };
    case "signerKeyTypeHashX":
      return {
        type: "sha256Hash",
        key: StrKey.encodeSha256Hash(key.value.toBytes()),
        weight: signer.weight,
      };
    case "signerKeyTypeEd25519SignedPayload":
      return {
        type: "signedPayload",
        key: StrKey.encodeSignedPayload(key.value.toXdr()),
        weight: signer.weight,
      };
  }
}

function decodeContractExecutableXdr(executable: xdr.ContractExecutable): DecodedContractExecutable {
  switch (executable.type) {
    case "contractExecutableStellarAsset":
      return { type: "stellarAsset" };
    case "contractExecutableWasm":
      return {
        type: "wasm",
        wasmHashHex: Buffer.from(executable.value.toBytes()).toString("hex"),
      };
    case "contractExecutableExternalRef":
      return {
        type: "externalRef",
        ownerContractId: Address.fromScAddress(executable.value.executableOwner).toString(),
      };
  }
}

/**
 * Builds a base64-encoded `LedgerKey.account` XDR string.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildAccountLedgerKeyBase64(accountId: string): string {
  return buildAccountLedgerKeyXdr(accountId).toXdr("base64");
}

/**
 * Builds a base64-encoded `LedgerKey.trustline` XDR string for an issued asset.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildTrustlineLedgerKeyBase64(accountId: string, asset: IssuedAssetRef): string {
  return buildTrustlineLedgerKeyXdr(accountId, asset).toXdr("base64");
}

/**
 * Builds a base64-encoded `LedgerKey.contractData` XDR string.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildContractDataLedgerKeyBase64(
  contractId: string,
  key: ContractDataKeyInput,
): string {
  return buildContractDataLedgerKeyXdr(contractId, key).toXdr("base64");
}

/**
 * Builds a base64-encoded persistent `LedgerKey.contractData` XDR string for a
 * contract's instance entry (`SCV_LEDGER_KEY_CONTRACT_INSTANCE`).
 */
export function buildContractInstanceLedgerKeyBase64(contractId: string): string {
  return buildContractDataLedgerKeyBase64(contractId, { kind: "instance" });
}

/**
 * Builds a base64-encoded `LedgerKey.data` XDR string (ADR-0008 D2).
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildDataLedgerKeyBase64(accountId: string, name: string): string {
  return buildDataLedgerKeyXdr(accountId, name).toXdr("base64");
}

/**
 * Builds a base64-encoded `LedgerKey.claimableBalance` XDR string (ADR-0009 D2).
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildClaimableBalanceLedgerKeyBase64(balanceIdHex: string): string {
  return buildClaimableBalanceLedgerKeyXdr(balanceIdHex).toXdr("base64");
}

// Zero is a create instruction, never an existing ledger identity.
// https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations#manage-sell-offer
export function standingOfferId(value: string): bigint {
  if (typeof value !== "string" || !/^[1-9][0-9]{0,18}$/.test(value)) {
    throw new InvalidInputError("An existing offer ID must be a canonical positive decimal string.");
  }
  const id = BigInt(value);
  if (id > 9_223_372_036_854_775_807n) throw new InvalidInputError("Offer ID exceeds int64.");
  return id;
}

/** Exact seller and offer ID key for Stellar RPC.
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries
 */
export function buildOfferLedgerKeyBase64(sellerId: string, offerId: string): string {
  assertValidPublicKey(sellerId, "Offer seller");
  return xdr.LedgerKey.offer(new xdr.LedgerKeyOffer({
    sellerId: Keypair.fromPublicKey(sellerId).xdrPublicKey(),
    offerId: standingOfferId(offerId),
  })).toXdr("base64");
}

/**
 * Internal SDK-typed builder for `xdr.LedgerKey.account`.
 */
export function buildAccountLedgerKeyXdr(accountId: string): xdr.LedgerKey {
  assertValidPublicKey(accountId);
  return xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({
      accountId: Keypair.fromPublicKey(accountId).xdrPublicKey(),
    }),
  );
}

/**
 * Internal SDK-typed builder for `xdr.LedgerKey.trustline`.
 */
export function buildTrustlineLedgerKeyXdr(accountId: string, asset: IssuedAssetRef): xdr.LedgerKey {
  assertValidPublicKey(accountId);
  const sdkAsset = toSdkAsset(asset);
  return xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({
      accountId: Keypair.fromPublicKey(accountId).xdrPublicKey(),
      asset: sdkAsset.toTrustLineXdrObject(),
    }),
  );
}

/**
 * Internal SDK-typed builder for `xdr.LedgerKey.data` (ADR-0008 D2).
 */
export function buildDataLedgerKeyXdr(accountId: string, name: string): xdr.LedgerKey {
  assertValidPublicKey(accountId);
  assertDataName(name);
  return xdr.LedgerKey.data(
    new xdr.LedgerKeyData({
      accountId: Keypair.fromPublicKey(accountId).xdrPublicKey(),
      dataName: name,
    }),
  );
}

/**
 * Internal SDK-typed builder for `xdr.LedgerKey.claimableBalance` (ADR-0009 D2).
 */
export function buildClaimableBalanceLedgerKeyXdr(
  balanceIdHex: string,
): xdr.LedgerKey {
  return xdr.LedgerKey.claimableBalance(
    new xdr.LedgerKeyClaimableBalance({
      balanceId: parseClaimableBalanceIdHex(balanceIdHex),
    }),
  );
}

/**
 * Internal SDK-typed builder for `xdr.LedgerKey.contractData`.
 */
export function buildContractDataLedgerKeyXdr(
  contractId: string,
  key: ContractDataKeyInput,
): xdr.LedgerKey {
  assertValidContractId(contractId);
  assertRuntimeObject(key, "Contract data key input must be a non-null object.");

  const contractAddress = Address.fromString(contractId).toScAddress();

  let scKey: xdr.ScVal;
  let durability: xdr.ContractDataDurability;

  switch (key.kind) {
    case "instance":
      scKey = xdr.ScVal.scvLedgerKeyContractInstance();
      durability = xdr.ContractDataDurability.persistent;
      break;
    case "symbol":
      durability = toDurabilityXdr(key.durability);
      if (typeof key.symbol !== "string" || key.symbol.length === 0 || key.symbol.length > 32) {
        throw new InvalidInputError("Soroban symbol key must be 1 to 32 characters.");
      }
      scKey = xdr.ScVal.scvSymbol(key.symbol);
      break;
    case "rawKeyXdr": {
      durability = toDurabilityXdr(key.durability);
      const canonical = assertCanonicalBase64(key.keyScValBase64, "ScVal key");
      try {
        scKey = xdr.ScVal.fromXdr(canonical, "base64");
      } catch (error) {
        throw wrapDecodeError("ScVal key", error);
      }
      break;
    }
    default:
      throw new InvalidInputError(
        'Contract data key kind must be "instance", "symbol", or "rawKeyXdr".',
      );
  }

  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: contractAddress,
      key: scKey,
      durability,
    }),
  );
}

/**
 * Internal SDK-typed parser enforcing canonical base64 and `LedgerKey` XDR
 * decoding for both {@link decodeLedgerKeyBase64} and batch RPC queries.
 */
export function parseLedgerKeyBase64(keyBase64: string, label = "LedgerKey"): xdr.LedgerKey {
  const canonical = assertCanonicalBase64(keyBase64, label);
  try {
    return xdr.LedgerKey.fromXdr(canonical, "base64");
  } catch (error) {
    throw wrapDecodeError(label, error);
  }
}

/**
 * Decodes a base64-encoded `LedgerKey` XDR string into a clean domain DTO.
 * Rejects non-canonical base64 or invalid XDR with {@link InvalidInputError}
 * and unsupported MVP variants with {@link UnsupportedLedgerEntryError}.
 */
export function decodeLedgerKeyBase64(keyBase64: string): DecodedLedgerKey {
  const key = parseLedgerKeyBase64(keyBase64, "LedgerKey");

  try {
    switch (key.type) {
      case "account":
        return {
          type: "account",
          accountId: encodePublicKeyXdr(key.value.accountId),
        };
      case "trustline":
        if (key.value.asset.type === "assetTypePoolShare") {
          return { type: "poolShareTrustline", accountId: encodePublicKeyXdr(key.value.accountId),
            poolId: key.value.asset.value.toXdr("hex") };
        }
        return {
          type: "trustline",
          accountId: encodePublicKeyXdr(key.value.accountId),
          asset: decodeTrustlineAssetXdr(key.value.asset),
        };
      case "data":
        return {
          type: "data",
          accountId: encodePublicKeyXdr(key.value.accountId),
          name: key.value.dataName.toString(),
        };
      case "offer":
        return decodeOfferIdentity(key.value);
      case "claimableBalance":
        return {
          type: "claimableBalance",
          balanceIdHex: key.value.balanceId.toXdr("hex"),
        };
      case "liquidityPool":
        return { type: "liquidityPool", poolId: key.value.liquidityPoolId.toXdr("hex") };
      case "contractData":
        return {
          type: "contractData",
          contractId: Address.fromScAddress(key.value.contract).toString(),
          durability: decodeDurabilityXdr(key.value.durability),
          keyType: key.value.key.type,
          keyXdr: key.value.key.toXdr("base64"),
        };
      default:
        throw new UnsupportedLedgerEntryError(key.type);
    }
  } catch (error) {
    throw wrapDecodeError("LedgerKey", error);
  }
}

/**
 * Internal SDK-typed decoder converting `xdr.AccountEntry` to {@link DecodedAccountEntry}.
 */
export function decodeAccountEntryXdr(entry: xdr.AccountEntry): DecodedAccountEntry {
  try {
    const thresholdBytes = entry.thresholds.toBytes();
    const [masterWeight = 0, low = 0, medium = 0, high = 0] = thresholdBytes;

    return {
      type: "account",
      accountId: encodePublicKeyXdr(entry.accountId),
      balanceStroops: entry.balance.toString(),
      sequence: entry.seqNum.toString(),
      numSubEntries: entry.numSubEntries,
      inflationDest:
        entry.inflationDest === null ? null : encodePublicKeyXdr(entry.inflationDest),
      flags: entry.flags,
      homeDomain: entry.homeDomain.toString(),
      thresholds: { masterWeight, low, medium, high },
      signers: entry.signers.map(decodeSignerXdr),
    };
  } catch (error) {
    throw wrapDecodeError("AccountEntry", error);
  }
}

/**
 * Internal SDK-typed decoder converting `xdr.TrustLineEntry` to {@link DecodedTrustlineEntry}.
 */
export function decodeTrustlineEntryXdr(entry: xdr.TrustLineEntry): DecodedTrustlineEntry {
  try {
    return {
      type: "trustline",
      accountId: encodePublicKeyXdr(entry.accountId),
      asset: decodeTrustlineAssetXdr(entry.asset),
      balanceStroops: entry.balance.toString(),
      limitStroops: entry.limit.toString(),
      flags: entry.flags,
    };
  } catch (error) {
    throw wrapDecodeError("TrustLineEntry", error);
  }
}

export function decodePoolShareTrustlineEntryXdr(entry: xdr.TrustLineEntry): DecodedPoolShareTrustlineEntry {
  if (entry.asset.type !== "assetTypePoolShare") throw new InvalidInputError("Expected a pool share trustline.");
  return { type: "poolShareTrustline", accountId: encodePublicKeyXdr(entry.accountId),
    poolId: entry.asset.value.toXdr("hex"), balanceStroops: entry.balance.toString(),
    limitStroops: entry.limit.toString(), flags: entry.flags };
}

export function decodeLiquidityPoolEntryXdr(entry: xdr.LiquidityPoolEntry): DecodedLiquidityPoolEntry {
  const body = entry.body.value;
  const assetA = decodeClassicAssetXdr(body.params.assetA);
  const assetB = decodeClassicAssetXdr(body.params.assetB);
  const identity = deriveLiquidityPoolIdentity(assetA, assetB);
  const poolId = entry.liquidityPoolId.toXdr("hex");
  if (identity.poolId !== poolId || identity.fee !== body.params.fee ||
      JSON.stringify(identity.assetA) !== JSON.stringify(assetA)) {
    throw new InvalidInputError("Liquidity pool identity does not match its parameters.");
  }
  return { type: "liquidityPool", poolId, assetA, assetB, fee: body.params.fee,
    reserveAStroops: body.reserveA.toString(), reserveBStroops: body.reserveB.toString(),
    totalSharesStroops: body.totalPoolShares.toString(), trustlineCount: body.poolSharesTrustLineCount.toString() };
}

/**
 * Internal SDK-typed decoder converting `xdr.ContractDataEntry` to {@link DecodedContractDataEntry}.
 */
export function decodeContractDataEntryXdr(
  entry: xdr.ContractDataEntry,
): DecodedContractDataEntry {
  try {
    const contractId = Address.fromScAddress(entry.contract).toString();
    const base: DecodedContractDataEntry = {
      type: "contractData",
      contractId,
      durability: decodeDurabilityXdr(entry.durability),
      keyType: entry.key.type,
      keyXdr: entry.key.toXdr("base64"),
      valType: entry.val.type,
      valXdr: entry.val.toXdr("base64"),
      ...(entry.val.type === "scvContractInstance"
        ? {
            instance: {
              executable: decodeContractExecutableXdr(entry.val.value.executable),
            },
          }
        : {}),
    };
    return base;
  } catch (error) {
    throw wrapDecodeError("ContractDataEntry", error);
  }
}

/**
 * Internal SDK-typed decoder converting `xdr.DataEntry` to {@link DecodedDataEntry} (ADR-0008 D2).
 */
export function decodeDataEntryXdr(entry: xdr.DataEntry): DecodedDataEntry {
  try {
    const valueBytes = Uint8Array.from(entry.dataValue.value);
    const valueBase64 = Buffer.from(valueBytes).toString("base64");
    let valueUtf8: string | undefined;
    try {
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(valueBytes);
      if (
        Buffer.compare(
          Buffer.from(valueBytes),
          Buffer.from(UTF8_ENCODER.encode(decoded)),
        ) === 0
      ) {
        valueUtf8 = decoded;
      }
    } catch {
      valueUtf8 = undefined;
    }
    return {
      type: "data",
      accountId: encodePublicKeyXdr(entry.accountId),
      name: entry.dataName.toString(),
      valueBase64,
      ...(valueUtf8 !== undefined ? { valueUtf8 } : {}),
    };
  } catch (error) {
    throw wrapDecodeError("DataEntry", error);
  }
}

function decodeClaimPredicateXdr(
  predicate: xdr.ClaimPredicate,
  depth: number,
): DecodedClaimPredicate {
  if (depth > MAX_CLAIM_PREDICATE_DEPTH) {
    throw new InvalidInputError(
      "Claimable balance predicate nesting exceeds the maximum supported depth.",
    );
  }
  switch (predicate.type) {
    case "claimPredicateUnconditional":
      return { type: "unconditional" };
    case "claimPredicateBeforeAbsoluteTime":
      return { type: "beforeAbsoluteTime", timeSeconds: predicate.value.toString() };
    case "claimPredicateBeforeRelativeTime":
      return { type: "beforeRelativeTime", seconds: predicate.value.toString() };
    case "claimPredicateAnd":
      return {
        type: "and",
        predicates: predicate.value.map((nested) =>
          decodeClaimPredicateXdr(nested, depth + 1),
        ),
      };
    case "claimPredicateOr":
      return {
        type: "or",
        predicates: predicate.value.map((nested) =>
          decodeClaimPredicateXdr(nested, depth + 1),
        ),
      };
    case "claimPredicateNot": {
      const inner = predicate.value;
      if (inner === null) {
        throw new InvalidInputError("Invalid claim predicate XDR value.");
      }
      return { type: "not", predicate: decodeClaimPredicateXdr(inner, depth + 1) };
    }
    default:
      throw new InvalidInputError("Invalid claim predicate XDR value.");
  }
}

function decodeClaimantXdr(claimant: xdr.Claimant): DecodedClaimant {
  const v0 = claimant.value;
  return {
    destination: encodePublicKeyXdr(v0.destination),
    predicate: decodeClaimPredicateXdr(v0.predicate, 0),
  };
}

/**
 * Internal SDK-typed decoder converting `xdr.ClaimableBalanceEntry` to
 * {@link DecodedClaimableBalanceEntry} (ADR-0009 D2).
 */
export function decodeClaimableBalanceEntryXdr(
  entry: xdr.ClaimableBalanceEntry,
): DecodedClaimableBalanceEntry {
  try {
    return {
      type: "claimableBalance",
      balanceIdHex: entry.balanceId.toXdr("hex"),
      asset: decodeClassicAssetXdr(entry.asset),
      amountStroops: entry.amount.toString(),
      flags: entry.ext.type === "v1" ? entry.ext.v1.flags : 0,
      claimants: entry.claimants.map(decodeClaimantXdr),
    };
  } catch (error) {
    throw wrapDecodeError("ClaimableBalanceEntry", error);
  }
}

function decodeOfferIdentity(value: xdr.LedgerKeyOffer | xdr.OfferEntry) {
  const offerId = value.offerId.toString();
  standingOfferId(offerId);
  return { type: "offer" as const, sellerId: encodePublicKeyXdr(value.sellerId), offerId };
}

function decodeOfferEntryXdr(entry: xdr.OfferEntry): DecodedOfferEntry {
  if (entry.amount <= 0n || entry.price.n <= 0 || entry.price.d <= 0) {
    throw new InvalidInputError("A standing offer requires a positive amount and price.");
  }
  return {
    ...decodeOfferIdentity(entry),
    selling: decodeClassicAssetXdr(entry.selling),
    buying: decodeClassicAssetXdr(entry.buying),
    amountStroops: entry.amount.toString(),
    price: { n: entry.price.n, d: entry.price.d },
    flags: entry.flags,
  };
}

/**
 * Decode one explicit operation position in a successful classic transaction.
 * A deleted effect carries no standing entry, including on a full fill.
 * A successful inner operation in a failed transaction is never evidence.
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction
 * @see https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations
 */
export function decodeOfferResultBase64(
  resultXdrBase64: string,
  operationIndex: number,
): DecodedOfferResult {
  if (!Number.isSafeInteger(operationIndex) || operationIndex < 0) {
    throw new InvalidInputError("Expected a non-negative offer operation index.");
  }
  const canonical = assertCanonicalBase64(resultXdrBase64, "TransactionResult");
  let transaction: xdr.TransactionResult;
  try {
    transaction = xdr.TransactionResult.fromXdr(canonical, "base64");
  } catch {
    throw new InvalidInputError("Invalid TransactionResult XDR.");
  }
  const { result } = transaction;
  const op = result.type === "txSuccess" ? result.results[operationIndex] : undefined;
  if (op?.type !== "opInner") {
    throw new InvalidInputError("No committed operation at the requested result index.");
  }
  const inner = op.value;
  if (inner.type !== "manageBuyOffer" && inner.type !== "manageSellOffer" && inner.type !== "createPassiveSellOffer") {
    throw new InvalidInputError("Expected an offer operation at the requested result index.");
  }
  const outcome = inner.value;
  if (outcome.type !== "manageBuyOfferSuccess" && outcome.type !== "manageSellOfferSuccess") {
    throw new InvalidInputError("Expected a successful offer result.");
  }
  const effect = outcome.success.offer;
  if (effect.type === "manageOfferDeleted") {
    return { operationType: inner.type, effect: "deleted" };
  }
  try {
    return {
      operationType: inner.type,
      effect: effect.type === "manageOfferCreated" ? "created" : "updated",
      offer: decodeOfferEntryXdr(effect.offer),
    };
  } catch {
    throw new InvalidInputError("Invalid standing offer in transaction result.");
  }
}

/**
 * Internal SDK-typed decoder converting `xdr.LedgerEntryData` to {@link DecodedLedgerEntryData}.
 * Throws {@link UnsupportedLedgerEntryError} for non-MVP entry types.
 */
export function decodeLedgerEntryDataXdr(data: xdr.LedgerEntryData): DecodedLedgerEntryData {
  try {
    switch (data.type) {
      case "account":
        return decodeAccountEntryXdr(data.value);
      case "trustline":
        return data.value.asset.type === "assetTypePoolShare"
          ? decodePoolShareTrustlineEntryXdr(data.value) : decodeTrustlineEntryXdr(data.value);
      case "liquidityPool":
        return decodeLiquidityPoolEntryXdr(data.value);
      case "data":
        return decodeDataEntryXdr(data.value);
      case "offer":
        return decodeOfferEntryXdr(data.value);
      case "claimableBalance":
        return decodeClaimableBalanceEntryXdr(data.value);
      case "contractData":
        return decodeContractDataEntryXdr(data.value);
      default:
        throw new UnsupportedLedgerEntryError(data.type);
    }
  } catch (error) {
    throw wrapDecodeError("LedgerEntryData", error);
  }
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string into a typed MVP domain DTO.
 * Rejects non-canonical base64 or invalid XDR with {@link InvalidInputError} and
 * unsupported variants with {@link UnsupportedLedgerEntryError}.
 */
export function decodeLedgerEntryDataBase64(entryBase64: string): DecodedLedgerEntryData {
  const canonical = assertCanonicalBase64(entryBase64, "LedgerEntryData");
  let data: xdr.LedgerEntryData;
  try {
    data = xdr.LedgerEntryData.fromXdr(canonical, "base64");
  } catch (error) {
    throw wrapDecodeError("LedgerEntryData", error);
  }
  return decodeLedgerEntryDataXdr(data);
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string asserting it is an `account` entry.
 */
export function decodeAccountEntryBase64(entryBase64: string): DecodedAccountEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "account") {
    throw new UnsupportedLedgerEntryError(decoded.type);
  }
  return decoded;
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string asserting it is a `trustline` entry.
 */
export function decodeTrustlineEntryBase64(entryBase64: string): DecodedTrustlineEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "trustline") {
    throw new UnsupportedLedgerEntryError(decoded.type);
  }
  return decoded;
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string asserting it is a `contractData` entry.
 */
export function decodeContractDataEntryBase64(entryBase64: string): DecodedContractDataEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "contractData") {
    throw new UnsupportedLedgerEntryError(decoded.type);
  }
  return decoded;
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string asserting it is a `data` entry (ADR-0008 D2).
 */
export function decodeDataEntryBase64(entryBase64: string): DecodedDataEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "data") {
    throw new UnsupportedLedgerEntryError(decoded.type);
  }
  return decoded;
}

/** Decode only a standing offer, never a different ledger entry type. */
export function decodeOfferEntryBase64(entryBase64: string): DecodedOfferEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "offer") throw new UnsupportedLedgerEntryError(decoded.type);
  return decoded;
}

/**
 * Decodes a base64-encoded `LedgerEntryData` XDR string asserting it is a
 * `claimableBalance` entry (ADR-0009 D2).
 */
export function decodeClaimableBalanceEntryBase64(
  entryBase64: string,
): DecodedClaimableBalanceEntry {
  const decoded = decodeLedgerEntryDataBase64(entryBase64);
  if (decoded.type !== "claimableBalance") {
    throw new UnsupportedLedgerEntryError(decoded.type);
  }
  return decoded;
}
