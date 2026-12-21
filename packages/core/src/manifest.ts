import type { SupportedNetwork } from "@reseed-labs/stellar";

/** Latest schema version. Existing v1 inputs retain their declared version. */
export const RESEED_MANIFEST_VERSION = 2 as const;

/** Stellar account authorization flag names permitted in manifests. */
export const MANIFEST_ACCOUNT_FLAG_NAMES = [
  "required",
  "revocable",
  "immutable",
  "clawbackEnabled",
] as const;

export type ManifestAccountFlagName = (typeof MANIFEST_ACCOUNT_FLAG_NAMES)[number];

/**
 * Explicitly tagged test-only root entropy configuration (`reseed-kdf-v1`).
 * Never read from environment variables or disk inside the schema layer.
 */
export type ManifestTestSeedConfig =
  | {
      readonly mode: "env";
      readonly envVar: string;
      readonly testOnly: true;
    }
  | {
      readonly mode: "inlineTestSeed";
      readonly value: string;
      readonly testOnly: true;
    };

export type ManifestAccountFunding =
  | {
      readonly method: "friendbot";
    }
  | {
      readonly method: "createAccount";
      readonly from: string;
      readonly startingBalance: string;
    };

export interface ManifestAccountThresholds {
  readonly masterWeight?: number;
  readonly low?: number;
  readonly medium?: number;
  readonly high?: number;
}

export type ManifestSigner =
  | {
      readonly type: "account";
      readonly alias: string;
      readonly weight: number;
    }
  | {
      readonly type: "ed25519PublicKey";
      readonly publicKey: string;
      readonly weight: number;
    }
  | {
      readonly type: "sha256Hash";
      readonly hashHex: string;
      readonly weight: number;
    }
  | {
      readonly type: "preAuthTx";
      readonly hashHex: string;
      readonly weight: number;
    }
  | {
      readonly type: "signedPayload";
      readonly payloadStrKey: string;
      readonly weight: number;
    };

export interface ManifestAccountOptions {
  readonly inflationDest?: string;
  readonly setFlags?: readonly ManifestAccountFlagName[];
  readonly clearFlags?: readonly ManifestAccountFlagName[];
  readonly thresholds?: ManifestAccountThresholds;
  readonly homeDomain?: string;
  readonly signers?: readonly ManifestSigner[];
}

export type ManifestAccount =
  | {
      readonly alias: string;
      readonly source: "derived";
      readonly funding?: ManifestAccountFunding;
      readonly options?: ManifestAccountOptions;
    }
  | {
      readonly alias: string;
      readonly source: "external";
      readonly publicKey: string;
      readonly funding?: ManifestAccountFunding;
      readonly options?: ManifestAccountOptions;
    };

export interface ManifestIssuedAsset {
  readonly alias: string;
  readonly code: string;
  readonly issuer: string;
}

export interface ManifestTrustline {
  readonly alias?: string;
  readonly account: string;
  readonly asset: string;
  readonly limit?: string;
}

export interface ManifestPayment {
  readonly alias?: string;
  readonly from: string;
  readonly to: string;
  readonly asset: string;
  readonly amount: string;
}

export interface ManifestSacDeclaration {
  readonly alias?: string;
  readonly asset: string;
  readonly source?: string;
}

/**
 * Declarative account data entry (ADR-0008 D4). `value: null` deletes the
 * entry; a string sets it (UTF-8, at most 64 bytes — enforced by schema.ts).
 */
export interface ManifestDataEntry {
  readonly account: string;
  readonly name: string;
  readonly value: string | null;
}

export type ManifestClaimPredicate =
  | { readonly type: "unconditional" }
  | { readonly type: "beforeAbsoluteTime"; readonly timeSeconds: string }
  | { readonly type: "beforeRelativeTime"; readonly seconds: string }
  | { readonly type: "and"; readonly predicates: readonly ManifestClaimPredicate[] }
  | { readonly type: "or"; readonly predicates: readonly ManifestClaimPredicate[] }
  | { readonly type: "not"; readonly predicate: ManifestClaimPredicate };

export interface ManifestClaimant {
  /** Declared account alias that can claim when the predicate holds. */
  readonly destination: string;
  readonly predicate: ManifestClaimPredicate;
}

export interface ManifestClaimableBalance {
  readonly alias?: string;
  /** `"native"` or a declared issued asset alias. */
  readonly asset: string;
  /** Positive decimal amount string. */
  readonly amount: string;
  readonly claimants: readonly ManifestClaimant[];
}

export interface ManifestClaimableClaim {
  /** Declared claimant account alias. */
  readonly claimant: string;
  /**
   * Balance to claim: a `claimableBalances[].alias` declared in this
   * manifest, or a 72-hex v0 BalanceID for a pre-existing entry
   * (normalized lowercase by schema validation).
   */
  readonly balance: string;
}

export interface ManifestBumpSequence {
  readonly alias?: string;
  /** Declared account alias whose sequence number is bumped. */
  readonly account: string;
  /** Absolute target sequence (unsigned decimal string, `0..9223372036854775807`). */
  readonly bumpTo: string;
}

export interface ManifestTrustLineFlagMap {
  /** Authorize trustor to transact with the asset (flag 1). */
  readonly authorized?: boolean;
  /** Authorize trustor to maintain liabilities only (flag 2; mutually exclusive with `authorized`). */
  readonly authorizedToMaintainLiabilities?: boolean;
  /** Enable clawback on this trustline (flag 4). */
  readonly clawbackEnabled?: boolean;
}

export interface ManifestTrustlineFlagChange {
  readonly alias?: string;
  /** Declared issuer account alias (must be the asset's issuer at execution). */
  readonly issuer: string;
  /** Declared trustor account alias holding the trustline. */
  readonly trustor: string;
  /** Declared issued asset alias (native assets are rejected). */
  readonly asset: string;
  /** Non-empty flag map; each present flag sets (true) or clears (false) its bit. */
  readonly flags: ManifestTrustLineFlagMap;
}

interface ManifestPathPaymentBase {
  readonly alias?: string;
  /** Declared sender account alias. */
  readonly from: string;
  /** Declared destination account alias. */
  readonly to: string;
  /** Native or declared issued asset sent. */
  readonly sendAsset: string;
  /** Native or declared issued asset received. */
  readonly destAsset: string;
  /** Explicit intermediate assets (at most 5); no pathfinding is performed. */
  readonly path?: readonly string[];
}

export type ManifestPathPayment =
  | (ManifestPathPaymentBase & {
      readonly type: "strictSend";
      /** Positive decimal amount of sendAsset to deduct. */
      readonly sendAmount: string;
      /** Positive decimal minimum of destAsset the destination receives. */
      readonly destMin: string;
    })
  | (ManifestPathPaymentBase & {
      readonly type: "strictReceive";
      /** Positive decimal maximum of sendAsset to deduct. */
      readonly sendMax: string;
      /** Positive decimal amount of destAsset the destination receives. */
      readonly destAmount: string;
    });

/** Manifest prices preserve the exact decimal integer strings (ADR-0011 D4). */
export type ManifestOffer = {
  readonly alias: string;
  readonly seller: string;
  readonly selling: string;
  readonly buying: string;
  readonly price: { readonly numerator: string; readonly denominator: string };
} & (
  | { readonly type: "manageBuyOffer"; readonly offerId: string; readonly buyAmount: string }
  | { readonly type: "manageSellOffer"; readonly offerId: string; readonly amount: string }
  | { readonly type: "createPassiveSellOffer"; readonly amount: string }
);

/** An explicitly authorized issuer burn. Execution requires durable attempt evidence. */
export type ManifestClawback = {
  readonly alias: string;
  readonly issuer: string;
} & (
  | { readonly type: "asset"; readonly from: string; readonly asset: string; readonly amount: string }
  | { readonly type: "claimableBalance"; readonly balance: string }
);

/** An atomic sponsorship window around one declared planner step. */
export interface ManifestSponsorship {
  readonly alias: string;
  readonly sponsor: string;
  readonly targetStep: string;
}

/** Remove the reserve sponsorship created by a named window. */
export interface ManifestSponsorshipRevocation {
  readonly alias: string;
  readonly sponsorship: string;
}

/** A constant-product pool identified by two declared reserve assets. */
export interface ManifestLiquidityPool {
  readonly alias: string;
  readonly first: string;
  readonly second: string;
}

export interface ManifestPoolShareTrustline {
  readonly account: string;
  readonly pool: string;
  readonly limit?: string;
}

export type ManifestPoolOperation = {
  readonly alias: string;
  readonly account: string;
  readonly pool: string;
} & (
  | { readonly type: "deposit"; readonly maxAmountA: string; readonly maxAmountB: string;
      readonly minPrice: { readonly numerator: string; readonly denominator: string };
      readonly maxPrice: { readonly numerator: string; readonly denominator: string } }
  | { readonly type: "withdraw"; readonly amount: string; readonly minAmountA: string; readonly minAmountB: string }
);

/** Shared v1 resources. The v1 parser never emits a v2-only field. */
interface ManifestResources {
  readonly network: SupportedNetwork;
  readonly seed?: ManifestTestSeedConfig;
  readonly accounts: readonly ManifestAccount[];
  readonly assets: readonly ManifestIssuedAsset[];
  readonly trustlines: readonly ManifestTrustline[];
  readonly payments: readonly ManifestPayment[];
  readonly sacs: readonly ManifestSacDeclaration[];
  readonly dataEntries: readonly ManifestDataEntry[];
  readonly claimableBalances: readonly ManifestClaimableBalance[];
  readonly claimableClaims: readonly ManifestClaimableClaim[];
  readonly bumpSequences: readonly ManifestBumpSequence[];
  readonly trustlineFlags: readonly ManifestTrustlineFlagChange[];
  readonly pathPayments: readonly ManifestPathPayment[];
}

export type ReseedManifest = ManifestResources & (
  | { readonly version: 1; readonly offers?: never; readonly clawbacks?: never; readonly sponsorships?: never; readonly sponsorshipRevocations?: never; readonly liquidityPools?: never; readonly poolShareTrustlines?: never; readonly poolOperations?: never }
  | { readonly version: typeof RESEED_MANIFEST_VERSION; readonly offers: readonly ManifestOffer[]; readonly clawbacks?: readonly ManifestClawback[];
      readonly sponsorships?: readonly ManifestSponsorship[]; readonly sponsorshipRevocations?: readonly ManifestSponsorshipRevocation[];
      readonly liquidityPools?: readonly ManifestLiquidityPool[]; readonly poolShareTrustlines?: readonly ManifestPoolShareTrustline[];
      readonly poolOperations?: readonly ManifestPoolOperation[] }
);
