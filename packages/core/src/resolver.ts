import { deriveAccountPublicKey } from "@reseed-labs/stellar";
import {
  ManifestValidationError,
  createDiagnostic,
  type ManifestDiagnostic,
  type ManifestResolverDiagnosticCode,
} from "./errors.js";
import type {
  ManifestAccount,
  ManifestBumpSequence,
  ManifestClaimableBalance,
  ManifestClaimableClaim,
  ManifestClawback,
  ManifestLiquidityPool,
  ManifestPoolShareTrustline,
  ManifestPoolOperation,
  ManifestDataEntry,
  ManifestIssuedAsset,
  ManifestOffer,
  ManifestPathPayment,
  ManifestPayment,
  ManifestSacDeclaration,
  ManifestTrustline,
  ManifestTrustlineFlagChange,
  ReseedManifest,
} from "./manifest.js";
import { validateManifestSchema } from "./schema.js";

export type ManifestResourceKind =
  | "account"
  | "asset"
  | "trustline"
  | "payment"
  | "sac"
  | "claimableBalance"
  | "bumpSequence"
  | "trustlineFlags"
  | "pathPayment"
  | "clawback"
  | "offer"
  | "liquidityPool"
  | "poolOperation";

export interface DeclaredSymbol {
  readonly kind: ManifestResourceKind;
  readonly alias: string;
  readonly index: number;
  readonly path: string;
}

export interface ResolvedIssuedAsset extends ManifestIssuedAsset {
  readonly index: number;
  readonly canonicalIdentity: string;
}

export interface ResolvedTrustline extends ManifestTrustline {
  readonly index: number;
  readonly resolvedAsset: ResolvedIssuedAsset;
}

export interface ResolvedPayment extends ManifestPayment {
  readonly index: number;
  readonly resolvedAsset:
    | { readonly kind: "native" }
    | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset };
}

export interface ResolvedSacDeclaration extends ManifestSacDeclaration {
  readonly index: number;
  readonly resolvedAsset:
    | { readonly kind: "native" }
    | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset };
}

export interface ResolvedClaimableBalance extends ManifestClaimableBalance {
  readonly index: number;
  readonly resolvedAsset:
    | { readonly kind: "native" }
    | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset };
}

export type ResolvedClaimBalanceRef =
  | { readonly kind: "claimableBalance"; readonly alias: string; readonly index: number }
  | { readonly kind: "balanceId"; readonly balanceIdHex: string };

export interface ResolvedBumpSequence extends ManifestBumpSequence {
  readonly index: number;
}

export interface ResolvedTrustlineFlagChange extends ManifestTrustlineFlagChange {
  readonly index: number;
  readonly resolvedAsset: ResolvedIssuedAsset;
}

export type ResolvedPathAssetRef =
  | { readonly kind: "native" }
  | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset };

// ManifestPathPayment is a discriminated union, so resolve as an intersection.
export type ResolvedPathPayment = ManifestPathPayment & {
  readonly index: number;
  readonly resolvedSendAsset: ResolvedPathAssetRef;
  readonly resolvedDestAsset: ResolvedPathAssetRef;
  readonly resolvedPath: readonly ResolvedPathAssetRef[];
};

export type ResolvedOffer = ManifestOffer & {
  readonly index: number;
  readonly resolvedSelling: ResolvedPathAssetRef;
  readonly resolvedBuying: ResolvedPathAssetRef;
};

export type ResolvedClawback = ManifestClawback & {
  readonly index: number;
  readonly resolvedAsset?: ResolvedIssuedAsset;
  readonly resolvedBalance?: ResolvedClaimBalanceRef;
};

export interface ResolvedLiquidityPool extends ManifestLiquidityPool {
  readonly index: number;
  readonly firstAsset: ResolvedPathAssetRef;
  readonly secondAsset: ResolvedPathAssetRef;
  readonly canonicalIdentity: string;
}
export interface ResolvedPoolShareTrustline extends ManifestPoolShareTrustline {
  readonly index: number;
  readonly resolvedPool: ResolvedLiquidityPool;
}
export type ResolvedPoolOperation = ManifestPoolOperation & {
  readonly index: number;
  readonly resolvedPool: ResolvedLiquidityPool;
};

export interface ResolvedClaimableClaim extends ManifestClaimableClaim {
  readonly index: number;
  readonly resolvedBalance: ResolvedClaimBalanceRef;
}

/**
 * Validated and cross-reference-resolved manifest preserving original declaration order.
 * Does NOT build a dependency DAG or compute execution ordering (deferred to Task 9).
 */
export interface ResolvedManifest {
  readonly manifest: ReseedManifest;
  readonly accounts: readonly (ManifestAccount & { readonly index: number })[];
  readonly assets: readonly ResolvedIssuedAsset[];
  readonly trustlines: readonly ResolvedTrustline[];
  readonly payments: readonly ResolvedPayment[];
  readonly sacs: readonly ResolvedSacDeclaration[];
  readonly dataEntries: readonly (ManifestDataEntry & { readonly index: number })[];
  readonly claimableBalances: readonly ResolvedClaimableBalance[];
  readonly claimableClaims: readonly ResolvedClaimableClaim[];
  readonly bumpSequences: readonly ResolvedBumpSequence[];
  readonly trustlineFlags: readonly ResolvedTrustlineFlagChange[];
  readonly pathPayments: readonly ResolvedPathPayment[];
  readonly offers: readonly ResolvedOffer[];
  readonly clawbacks: readonly ResolvedClawback[];
  readonly liquidityPools: readonly ResolvedLiquidityPool[];
  readonly poolShareTrustlines: readonly ResolvedPoolShareTrustline[];
  readonly poolOperations: readonly ResolvedPoolOperation[];
}

export type ManifestResolutionResult =
  | { readonly ok: true; readonly resolved: ResolvedManifest; readonly diagnostics: readonly [] }
  | { readonly ok: false; readonly diagnostics: readonly ManifestDiagnostic[] };

function addDiag(
  diagnostics: ManifestDiagnostic[],
  code: ManifestResolverDiagnosticCode,
  path: string,
  message: string,
): void {
  diagnostics.push(createDiagnostic("resolver", code, path, message));
}

function resolveTypedAlias(
  symbolsByAlias: ReadonlyMap<string, readonly DeclaredSymbol[]>,
  alias: string,
  expectedKind: ManifestResourceKind,
  path: string,
  diagnostics: ManifestDiagnostic[],
): DeclaredSymbol | undefined {
  const matches = symbolsByAlias.get(alias);
  if (matches === undefined || matches.length === 0) {
    addDiag(
      diagnostics,
      "MISSING_REFERENCE",
      path,
      `Referenced ${expectedKind} "${alias}" does not exist in manifest.`,
    );
    return undefined;
  }
  if (matches.length > 1) {
    const kinds = matches.map((m) => m.kind).join(", ");
    const paths = matches.map((m) => m.path).join(", ");
    addDiag(
      diagnostics,
      "AMBIGUOUS_REFERENCE",
      path,
      `Reference "${alias}" is ambiguous: alias "${alias}" is declared ${String(matches.length)} times (${kinds} at ${paths}). Make aliases globally unique across manifest sections so each reference resolves to exactly one resource.`,
    );
    return undefined;
  }
  const match = matches[0];
  if (match === undefined) {
    return undefined;
  }
  if (match.kind !== expectedKind) {
    addDiag(
      diagnostics,
      "WRONG_RESOURCE_TYPE",
      path,
      `Reference "${alias}" resolves to declared kind "${match.kind}", but this field expects kind "${expectedKind}".`,
    );
    return undefined;
  }
  return match;
}

function resolveValidatedManifestReferences(manifest: ReseedManifest): ManifestResolutionResult {
  const diagnostics: ManifestDiagnostic[] = [];
  const symbolsByAlias = new Map<string, DeclaredSymbol[]>();

  const registerSymbol = (symbol: DeclaredSymbol): void => {
    const existing = symbolsByAlias.get(symbol.alias);
    if (existing !== undefined && existing.length > 0) {
      addDiag(
        diagnostics,
        "DUPLICATE_ALIAS",
        symbol.path,
        `Duplicate resource alias "${symbol.alias}" (previously declared at ${existing[0]?.path ?? "earlier"}).`,
      );
      existing.push(symbol);
    } else {
      symbolsByAlias.set(symbol.alias, [symbol]);
    }
  };

  // 1. Register all declared aliases in deterministic declaration order across all namespaces.
  manifest.accounts.forEach((account, index) => {
    registerSymbol({
      kind: "account",
      alias: account.alias,
      index,
      path: `accounts[${String(index)}].alias`,
    });
  });
  manifest.assets.forEach((asset, index) => {
    registerSymbol({
      kind: "asset",
      alias: asset.alias,
      index,
      path: `assets[${String(index)}].alias`,
    });
  });
  manifest.trustlines.forEach((trustline, index) => {
    if (trustline.alias !== undefined) {
      registerSymbol({
        kind: "trustline",
        alias: trustline.alias,
        index,
        path: `trustlines[${String(index)}].alias`,
      });
    }
  });
  manifest.payments.forEach((payment, index) => {
    if (payment.alias !== undefined) {
      registerSymbol({
        kind: "payment",
        alias: payment.alias,
        index,
        path: `payments[${String(index)}].alias`,
      });
    }
  });
  manifest.sacs.forEach((sac, index) => {
    if (sac.alias !== undefined) {
      registerSymbol({
        kind: "sac",
        alias: sac.alias,
        index,
        path: `sacs[${String(index)}].alias`,
      });
    }
  });
  manifest.claimableBalances.forEach((balance, index) => {
    if (balance.alias !== undefined) {
      registerSymbol({
        kind: "claimableBalance",
        alias: balance.alias,
        index,
        path: `claimableBalances[${String(index)}].alias`,
      });
    }
  });
  manifest.bumpSequences.forEach((bump, index) => {
    if (bump.alias !== undefined) {
      registerSymbol({
        kind: "bumpSequence",
        alias: bump.alias,
        index,
        path: `bumpSequences[${String(index)}].alias`,
      });
    }
  });
  manifest.trustlineFlags.forEach((change, index) => {
    if (change.alias !== undefined) {
      registerSymbol({
        kind: "trustlineFlags",
        alias: change.alias,
        index,
        path: `trustlineFlags[${String(index)}].alias`,
      });
    }
  });
  manifest.pathPayments.forEach((pathPayment, index) => {
    if (pathPayment.alias !== undefined) {
      registerSymbol({
        kind: "pathPayment",
        alias: pathPayment.alias,
        index,
        path: `pathPayments[${String(index)}].alias`,
      });
    }
  });

  manifest.offers?.forEach((offer, index) => {
    registerSymbol({
      kind: "offer",
      alias: offer.alias,
      index,
      path: `offers[${String(index)}].alias`,
    });
  });
  manifest.clawbacks?.forEach((clawback, index) => {
    registerSymbol({ kind: "clawback", alias: clawback.alias, index, path: `clawbacks[${String(index)}].alias` });
  });
  manifest.liquidityPools?.forEach((pool, index) => {
    registerSymbol({ kind: "liquidityPool", alias: pool.alias, index, path: `liquidityPools[${String(index)}].alias` });
  });
  manifest.poolOperations?.forEach((operation, index) => {
    registerSymbol({ kind: "poolOperation", alias: operation.alias, index, path: `poolOperations[${String(index)}].alias` });
  });

  // 2. Derived accounts require an explicit test-only root seed configuration.
  const hasDerivedAccount = manifest.accounts.some((account) => account.source === "derived");
  if (hasDerivedAccount && manifest.seed === undefined) {
    addDiag(
      diagnostics,
      "MISSING_SEED_CONFIG",
      "seed",
      "Manifest declares derived account(s) but omits required test-only seed configuration.",
    );
  }

  // Precompute known public keys & canonical ledger account identities (external + inlineTestSeed derived).
  const knownPublicKeyByAlias = new Map<string, string>();
  const canonicalAccountIdentityByAlias = new Map<string, string>();

  manifest.accounts.forEach((account) => {
    if (account.source === "external") {
      if (!knownPublicKeyByAlias.has(account.alias)) {
        knownPublicKeyByAlias.set(account.alias, account.publicKey);
      }
      if (!canonicalAccountIdentityByAlias.has(account.alias)) {
        canonicalAccountIdentityByAlias.set(account.alias, `account:${account.publicKey}`);
      }
      return;
    }

    if (manifest.seed?.mode === "inlineTestSeed") {
      const derived = deriveAccountPublicKey({
        rootSeed: manifest.seed.value,
        network: manifest.network,
        alias: account.alias,
      });
      if (!knownPublicKeyByAlias.has(account.alias)) {
        knownPublicKeyByAlias.set(account.alias, derived.publicKey);
      }
      if (!canonicalAccountIdentityByAlias.has(account.alias)) {
        canonicalAccountIdentityByAlias.set(account.alias, `account:${derived.publicKey}`);
      }
      return;
    }

    if (!canonicalAccountIdentityByAlias.has(account.alias)) {
      // When root entropy is referenced by env var (unloaded at schema/resolver time),
      // `reseed-kdf-v1` guarantees unique ledger public keys per (network, alias).
      canonicalAccountIdentityByAlias.set(
        account.alias,
        `derived:${manifest.network}:${account.alias}`,
      );
    }
  });

  // 3. Validate account-to-account references, duplicate known public keys, and signers.
  const seenKnownPublicKeys = new Map<string, string>();
  const resolvedAccounts = manifest.accounts.map((account, index) => {
    const accountPath = `accounts[${String(index)}]`;
    const knownPk =
      account.source === "external"
        ? account.publicKey
        : manifest.seed?.mode === "inlineTestSeed"
          ? knownPublicKeyByAlias.get(account.alias)
          : undefined;

    if (knownPk !== undefined) {
      const priorPath = seenKnownPublicKeys.get(knownPk);
      if (priorPath !== undefined) {
        addDiag(
          diagnostics,
          "DUPLICATE_PUBLIC_KEY",
          account.source === "external" ? `${accountPath}.publicKey` : `${accountPath}.alias`,
          `Duplicate Stellar public key across accounts (already declared at ${priorPath}).`,
        );
      } else {
        seenKnownPublicKeys.set(
          knownPk,
          account.source === "external" ? `${accountPath}.publicKey` : `${accountPath}.alias`,
        );
      }
    }

    if (account.funding?.method === "createAccount") {
      const funder = resolveTypedAlias(
        symbolsByAlias,
        account.funding.from,
        "account",
        `${accountPath}.funding.from`,
        diagnostics,
      );
      if (funder !== undefined && funder.alias === account.alias) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${accountPath}.funding.from`,
          `Alias self-reference: account "${account.alias}" cannot fund itself via createAccount.`,
        );
      }
    }

    if (account.options?.inflationDest !== undefined) {
      const dest = resolveTypedAlias(
        symbolsByAlias,
        account.options.inflationDest,
        "account",
        `${accountPath}.options.inflationDest`,
        diagnostics,
      );
      if (dest !== undefined && dest.alias === account.alias) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${accountPath}.options.inflationDest`,
          `Alias self-reference: account "${account.alias}" cannot set itself as inflationDest.`,
        );
      }
    }

    if (account.options?.signers !== undefined) {
      const seenSigners = new Set<string>();
      account.options.signers.forEach((signer, signerIndex) => {
        const signerPath = `${accountPath}.options.signers[${String(signerIndex)}]`;
        let signerIdentity: string;
        if (signer.type === "account") {
          const target = resolveTypedAlias(
            symbolsByAlias,
            signer.alias,
            "account",
            `${signerPath}.alias`,
            diagnostics,
          );
          if (target !== undefined && target.alias === account.alias) {
            addDiag(
              diagnostics,
              "SELF_REFERENCE",
              `${signerPath}.alias`,
              `Alias self-reference: account "${account.alias}" cannot reference itself as a secondary signer.`,
            );
          }
          const targetPk = target !== undefined ? knownPublicKeyByAlias.get(target.alias) : undefined;
          if (targetPk !== undefined && knownPk !== undefined && targetPk === knownPk) {
            addDiag(
              diagnostics,
              "SELF_REFERENCE",
              `${signerPath}.alias`,
              `Canonical-identity self-reference: signer alias "${signer.alias}" resolves to the same master public key as account "${account.alias}".`,
            );
          }
          signerIdentity =
            targetPk !== undefined ? `ed25519:${targetPk}` : `account:${signer.alias}`;
        } else if (signer.type === "ed25519PublicKey") {
          if (knownPk !== undefined && signer.publicKey === knownPk) {
            addDiag(
              diagnostics,
              "SELF_REFERENCE",
              `${signerPath}.publicKey`,
              `Canonical-identity self-reference: account "${account.alias}" cannot specify its own master public key as a secondary signer.`,
            );
          }
          signerIdentity = `ed25519:${signer.publicKey}`;
        } else if (signer.type === "signedPayload") {
          signerIdentity = `signedPayload:${signer.payloadStrKey}`;
        } else {
          signerIdentity = `${signer.type}:${signer.hashHex}`;
        }

        if (seenSigners.has(signerIdentity)) {
          addDiag(
            diagnostics,
            "DUPLICATE_SIGNER",
            signerPath,
            `Duplicate signer configuration on account "${account.alias}".`,
          );
        } else {
          seenSigners.add(signerIdentity);
        }
      });
    }

    return { ...account, index };
  });

  // 4. Resolve issued assets & detect duplicate canonical asset identities.
  const seenAssetIdentities = new Map<string, string>();
  const resolvedAssetsByAlias = new Map<string, ResolvedIssuedAsset>();
  const resolvedAssets: ResolvedIssuedAsset[] = [];

  manifest.assets.forEach((asset, index) => {
    const assetPath = `assets[${String(index)}]`;
    const issuerSym = resolveTypedAlias(
      symbolsByAlias,
      asset.issuer,
      "account",
      `${assetPath}.issuer`,
      diagnostics,
    );

    const issuerIdentity =
      issuerSym !== undefined
        ? (canonicalAccountIdentityByAlias.get(issuerSym.alias) ?? `unresolved:${asset.issuer}`)
        : `unresolved:${asset.issuer}`;

    const canonicalIdentity = `${asset.code}@${issuerIdentity}`;
    const priorAssetPath = seenAssetIdentities.get(canonicalIdentity);
    if (priorAssetPath !== undefined) {
      addDiag(
        diagnostics,
        "DUPLICATE_ASSET_IDENTITY",
        assetPath,
        `Duplicate asset definition for code "${asset.code}" with issuer "${asset.issuer}" (previously declared at ${priorAssetPath}).`,
      );
    } else {
      seenAssetIdentities.set(canonicalIdentity, assetPath);
    }

    const resolvedAsset: ResolvedIssuedAsset = { ...asset, index, canonicalIdentity };
    resolvedAssets.push(resolvedAsset);
    const aliasMatches = symbolsByAlias.get(asset.alias);
    if (
      aliasMatches !== undefined &&
      aliasMatches.length === 1 &&
      aliasMatches[0]?.kind === "asset"
    ) {
      resolvedAssetsByAlias.set(asset.alias, resolvedAsset);
    }
  });

  // 5. Resolve trustlines using resolved account & canonical asset identities.
  const seenTrustlines = new Map<string, string>();
  const resolvedTrustlines: ResolvedTrustline[] = [];

  manifest.trustlines.forEach((trustline, index) => {
    const tlPath = `trustlines[${String(index)}]`;
    const holderSym = resolveTypedAlias(
      symbolsByAlias,
      trustline.account,
      "account",
      `${tlPath}.account`,
      diagnostics,
    );
    const assetSym = resolveTypedAlias(
      symbolsByAlias,
      trustline.asset,
      "asset",
      `${tlPath}.asset`,
      diagnostics,
    );

    const holderIdentity =
      holderSym !== undefined
        ? (canonicalAccountIdentityByAlias.get(holderSym.alias) ?? `unresolved:${trustline.account}`)
        : `unresolved:${trustline.account}`;
    const resolvedAsset =
      assetSym !== undefined ? resolvedAssetsByAlias.get(assetSym.alias) : undefined;
    const assetIdentity =
      resolvedAsset !== undefined ? resolvedAsset.canonicalIdentity : `unresolved:${trustline.asset}`;

    const pairKey = `${holderIdentity}->${assetIdentity}`;
    const priorTl = seenTrustlines.get(pairKey);
    if (priorTl !== undefined) {
      addDiag(
        diagnostics,
        "DUPLICATE_TRUSTLINE",
        tlPath,
        `Duplicate trustline for account "${trustline.account}" and asset "${trustline.asset}" (previously declared at ${priorTl}).`,
      );
    } else {
      seenTrustlines.set(pairKey, tlPath);
    }

    if (holderSym !== undefined && resolvedAsset !== undefined) {
      const issuerIdentity = canonicalAccountIdentityByAlias.get(resolvedAsset.issuer);
      if (holderSym.alias === resolvedAsset.issuer) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${tlPath}.account`,
          `Alias self-reference: issuer account "${holderSym.alias}" cannot create a trustline to its own issued asset "${resolvedAsset.alias}".`,
        );
      } else if (issuerIdentity !== undefined && holderIdentity === issuerIdentity) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${tlPath}.account`,
          `Canonical-identity self-reference: account "${holderSym.alias}" cannot create a trustline to its own issued asset "${resolvedAsset.alias}" because "${holderSym.alias}" and issuer "${resolvedAsset.issuer}" resolve to the same canonical account identity.`,
        );
      }
    }

    if (resolvedAsset !== undefined) {
      resolvedTrustlines.push({ ...trustline, index, resolvedAsset });
    }
  });

  // 6. Resolve payments & enforce distinct source/destination + valid assets.
  const resolvedPayments: ResolvedPayment[] = [];
  manifest.payments.forEach((payment, index) => {
    const paymentPath = `payments[${String(index)}]`;
    const fromSym = resolveTypedAlias(
      symbolsByAlias,
      payment.from,
      "account",
      `${paymentPath}.from`,
      diagnostics,
    );
    const toSym = resolveTypedAlias(
      symbolsByAlias,
      payment.to,
      "account",
      `${paymentPath}.to`,
      diagnostics,
    );

    if (fromSym !== undefined && toSym !== undefined) {
      const fromId = canonicalAccountIdentityByAlias.get(fromSym.alias);
      const toId = canonicalAccountIdentityByAlias.get(toSym.alias);
      if (fromSym.alias === toSym.alias) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${paymentPath}.to`,
          `Alias self-reference: payment source and destination both reference account alias "${fromSym.alias}".`,
        );
      } else if (fromId !== undefined && fromId === toId) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${paymentPath}.to`,
          `Canonical-identity self-reference: payment source alias "${fromSym.alias}" and destination alias "${toSym.alias}" resolve to the same canonical account identity.`,
        );
      }
    }

    let resolvedAssetRef:
      | { readonly kind: "native" }
      | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset }
      | undefined;

    if (payment.asset === "native") {
      resolvedAssetRef = { kind: "native" };
    } else {
      const assetSym = resolveTypedAlias(
        symbolsByAlias,
        payment.asset,
        "asset",
        `${paymentPath}.asset`,
        diagnostics,
      );
      if (assetSym !== undefined) {
        const found = resolvedAssetsByAlias.get(assetSym.alias);
        if (found !== undefined) {
          resolvedAssetRef = { kind: "issued", asset: found };
        }
      }
    }

    if (resolvedAssetRef !== undefined) {
      resolvedPayments.push({ ...payment, index, resolvedAsset: resolvedAssetRef });
    }
  });

  // 7. Resolve SAC declarations & enforce unique canonical SAC asset deployment targets.
  const seenSacTargets = new Map<string, string>();
  const resolvedSacs: ResolvedSacDeclaration[] = [];

  manifest.sacs.forEach((sac, index) => {
    const sacPath = `sacs[${String(index)}]`;
    if (sac.source !== undefined) {
      resolveTypedAlias(
        symbolsByAlias,
        sac.source,
        "account",
        `${sacPath}.source`,
        diagnostics,
      );
    }

    let resolvedAssetRef:
      | { readonly kind: "native" }
      | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset }
      | undefined;
    let targetKey = `asset:${sac.asset}`;

    if (sac.asset === "native") {
      resolvedAssetRef = { kind: "native" };
      targetKey = "native";
    } else {
      const assetSym = resolveTypedAlias(
        symbolsByAlias,
        sac.asset,
        "asset",
        `${sacPath}.asset`,
        diagnostics,
      );
      if (assetSym !== undefined) {
        const found = resolvedAssetsByAlias.get(assetSym.alias);
        if (found !== undefined) {
          resolvedAssetRef = { kind: "issued", asset: found };
          targetKey = `issued:${found.canonicalIdentity}`;
        }
      }
    }

    const priorSac = seenSacTargets.get(targetKey);
    if (priorSac !== undefined) {
      addDiag(
        diagnostics,
        "DUPLICATE_SAC_ASSET",
        `${sacPath}.asset`,
        `Duplicate SAC declaration targeting the same asset (previously declared at ${priorSac}).`,
      );
    } else {
      seenSacTargets.set(targetKey, sacPath);
    }

    if (resolvedAssetRef !== undefined) {
      resolvedSacs.push({ ...sac, index, resolvedAsset: resolvedAssetRef });
    }
  });

  // 8. Resolve data entries & detect duplicate (canonical account identity, name) declarations.
  const seenDataEntries = new Map<string, string>();
  const resolvedDataEntries: (ManifestDataEntry & { readonly index: number })[] = [];

  manifest.dataEntries.forEach((entry, index) => {
    const entryPath = `dataEntries[${String(index)}]`;
    const accountSym = resolveTypedAlias(
      symbolsByAlias,
      entry.account,
      "account",
      `${entryPath}.account`,
      diagnostics,
    );

    if (accountSym !== undefined) {
      const identity =
        canonicalAccountIdentityByAlias.get(accountSym.alias) ?? `unresolved:${entry.account}`;
      const key = `${identity}\0${entry.name}`;
      const priorPath = seenDataEntries.get(key);
      if (priorPath !== undefined) {
        addDiag(
          diagnostics,
          "DUPLICATE_DATA_ENTRY",
          `${entryPath}.name`,
          `Duplicate data entry for account "${entry.account}" and name "${entry.name}" (previously declared at ${priorPath}).`,
        );
      } else {
        seenDataEntries.set(key, `${entryPath}.name`);
        resolvedDataEntries.push({ ...entry, index });
      }
    }
  });

  // 9. Resolve claimable balance creates & claims (ADR-0009 D4).
  const resolvedClaimableBalances: ResolvedClaimableBalance[] = [];

  manifest.claimableBalances.forEach((balance, index) => {
    const balancePath = `claimableBalances[${String(index)}]`;

    let resolvedAssetRef:
      | { readonly kind: "native" }
      | { readonly kind: "issued"; readonly asset: ResolvedIssuedAsset }
      | undefined;

    if (balance.asset === "native") {
      resolvedAssetRef = { kind: "native" };
    } else {
      const assetSym = resolveTypedAlias(
        symbolsByAlias,
        balance.asset,
        "asset",
        `${balancePath}.asset`,
        diagnostics,
      );
      if (assetSym !== undefined) {
        const found = resolvedAssetsByAlias.get(assetSym.alias);
        if (found !== undefined) {
          resolvedAssetRef = { kind: "issued", asset: found };
        }
      }
    }

    const claimantsResolved = balance.claimants.every((claimant, claimantIndex) => {
      const resolved = resolveTypedAlias(
        symbolsByAlias,
        claimant.destination,
        "account",
        `${balancePath}.claimants[${String(claimantIndex)}].destination`,
        diagnostics,
      );
      return resolved !== undefined;
    });

    if (resolvedAssetRef !== undefined && claimantsResolved) {
      resolvedClaimableBalances.push({ ...balance, index, resolvedAsset: resolvedAssetRef });
    }
  });

  const seenClaimableClaims = new Map<string, string>();
  const resolvedClaimableClaims: ResolvedClaimableClaim[] = [];

  manifest.claimableClaims.forEach((claim, index) => {
    const claimPath = `claimableClaims[${String(index)}]`;
    const claimantSym = resolveTypedAlias(
      symbolsByAlias,
      claim.claimant,
      "account",
      `${claimPath}.claimant`,
      diagnostics,
    );

    let resolvedBalance: ResolvedClaimBalanceRef | undefined;
    let balanceIdentity: string | undefined;

    if (/^[0-9a-f]{72}$/.test(claim.balance)) {
      resolvedBalance = { kind: "balanceId", balanceIdHex: claim.balance };
      balanceIdentity = `balanceId:${claim.balance}`;
    } else {
      const balanceSym = resolveTypedAlias(
        symbolsByAlias,
        claim.balance,
        "claimableBalance",
        `${claimPath}.balance`,
        diagnostics,
      );
      if (balanceSym !== undefined) {
        resolvedBalance = {
          kind: "claimableBalance",
          alias: balanceSym.alias,
          index: balanceSym.index,
        };
        balanceIdentity = `claimableBalance:${String(balanceSym.index)}`;
      }
    }

    if (
      claimantSym !== undefined &&
      resolvedBalance !== undefined &&
      balanceIdentity !== undefined
    ) {
      const claimantIdentity =
        canonicalAccountIdentityByAlias.get(claimantSym.alias) ?? `account:${claim.claimant}`;
      const key = `${balanceIdentity}|${claimantIdentity}`;
      const priorPath = seenClaimableClaims.get(key);
      if (priorPath !== undefined) {
        addDiag(
          diagnostics,
          "DUPLICATE_CLAIMABLE_CLAIM",
          `${claimPath}.claimant`,
          `Duplicate claimable balance claim for claimant "${claim.claimant}" and balance "${claim.balance}" (previously declared at ${priorPath}).`,
        );
      } else {
        seenClaimableClaims.set(key, `${claimPath}.claimant`);
        resolvedClaimableClaims.push({ ...claim, index, resolvedBalance });
      }
    }
  });

  // 10. Resolve bump sequences & trustline flag changes (ADR-0011 T1).
  const resolvedBumpSequences: ResolvedBumpSequence[] = [];
  manifest.bumpSequences.forEach((bump, index) => {
    const bumpPath = `bumpSequences[${String(index)}]`;
    const accountSym = resolveTypedAlias(
      symbolsByAlias,
      bump.account,
      "account",
      `${bumpPath}.account`,
      diagnostics,
    );
    if (accountSym !== undefined) {
      resolvedBumpSequences.push({ ...bump, index });
    }
  });

  const seenTrustlineFlagChanges = new Map<string, string>();
  const resolvedTrustlineFlags: ResolvedTrustlineFlagChange[] = [];
  manifest.trustlineFlags.forEach((change, index) => {
    const changePath = `trustlineFlags[${String(index)}]`;
    const issuerSym = resolveTypedAlias(
      symbolsByAlias,
      change.issuer,
      "account",
      `${changePath}.issuer`,
      diagnostics,
    );
    const trustorSym = resolveTypedAlias(
      symbolsByAlias,
      change.trustor,
      "account",
      `${changePath}.trustor`,
      diagnostics,
    );
    const assetSym = resolveTypedAlias(
      symbolsByAlias,
      change.asset,
      "asset",
      `${changePath}.asset`,
      diagnostics,
    );
    const resolvedAsset =
      assetSym !== undefined ? resolvedAssetsByAlias.get(assetSym.alias) : undefined;

    if (issuerSym !== undefined && trustorSym !== undefined) {
      const issuerIdentity =
        canonicalAccountIdentityByAlias.get(issuerSym.alias) ?? `unresolved:${change.issuer}`;
      const trustorIdentity =
        canonicalAccountIdentityByAlias.get(trustorSym.alias) ?? `unresolved:${change.trustor}`;
      if (issuerSym.alias === trustorSym.alias) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${changePath}.trustor`,
          `Alias self-reference: trustline flag change issuer and trustor both reference account alias "${issuerSym.alias}".`,
        );
      } else if (issuerIdentity === trustorIdentity) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${changePath}.trustor`,
          `Canonical-identity self-reference: trustline flag change issuer alias "${change.issuer}" and trustor alias "${change.trustor}" resolve to the same canonical account identity.`,
        );
      }
    }

    if (issuerSym !== undefined && trustorSym !== undefined && resolvedAsset !== undefined) {
      const issuerIdentity =
        canonicalAccountIdentityByAlias.get(issuerSym.alias) ?? `unresolved:${change.issuer}`;
      const trustorIdentity =
        canonicalAccountIdentityByAlias.get(trustorSym.alias) ?? `unresolved:${change.trustor}`;
      const key = `${issuerIdentity}|${trustorIdentity}|${resolvedAsset.canonicalIdentity}`;
      const priorPath = seenTrustlineFlagChanges.get(key);
      if (priorPath !== undefined) {
        addDiag(
          diagnostics,
          "DUPLICATE_TRUSTLINE_FLAGS",
          `${changePath}.asset`,
          `Duplicate trustline flag change for issuer "${change.issuer}", trustor "${change.trustor}", and asset "${change.asset}" (previously declared at ${priorPath}).`,
        );
      } else {
        seenTrustlineFlagChanges.set(key, `${changePath}.asset`);
        resolvedTrustlineFlags.push({ ...change, index, resolvedAsset });
      }
    }
  });

  const resolveAssetRef = (alias: string, path: string): ResolvedPathAssetRef | undefined => {
    if (alias === "native") {
      return { kind: "native" };
    }
    const assetSym = resolveTypedAlias(symbolsByAlias, alias, "asset", path, diagnostics);
    if (assetSym === undefined) {
      return undefined;
    }
    const resolvedAsset = resolvedAssetsByAlias.get(alias);
    return resolvedAsset !== undefined
      ? { kind: "issued", asset: resolvedAsset }
      : undefined;
  };

  // 11. Resolve path payments & enforce distinct source/destination (ADR-0011 T2).
  const resolvedPathPayments: ResolvedPathPayment[] = [];

  manifest.pathPayments.forEach((pathPayment, index) => {
    const pathPaymentPath = `pathPayments[${String(index)}]`;
    const fromSym = resolveTypedAlias(
      symbolsByAlias,
      pathPayment.from,
      "account",
      `${pathPaymentPath}.from`,
      diagnostics,
    );
    const toSym = resolveTypedAlias(
      symbolsByAlias,
      pathPayment.to,
      "account",
      `${pathPaymentPath}.to`,
      diagnostics,
    );

    if (fromSym !== undefined && toSym !== undefined) {
      const fromIdentity = canonicalAccountIdentityByAlias.get(fromSym.alias);
      const toIdentity = canonicalAccountIdentityByAlias.get(toSym.alias);
      if (fromSym.alias === toSym.alias) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${pathPaymentPath}.to`,
          `Alias self-reference: path payment source and destination both reference account alias "${fromSym.alias}".`,
        );
      } else if (fromIdentity !== undefined && fromIdentity === toIdentity) {
        addDiag(
          diagnostics,
          "SELF_REFERENCE",
          `${pathPaymentPath}.to`,
          `Canonical-identity self-reference: path payment source alias "${fromSym.alias}" and destination alias "${toSym.alias}" resolve to the same canonical account identity.`,
        );
      }
    }

    const sendAssetRef = resolveAssetRef(pathPayment.sendAsset, `${pathPaymentPath}.sendAsset`);
    const destAssetRef = resolveAssetRef(pathPayment.destAsset, `${pathPaymentPath}.destAsset`);

    const pathAssets = pathPayment.path ?? [];
    const pathRefs = pathAssets.map((pathAsset, pathIndex) =>
      resolveAssetRef(pathAsset, `${pathPaymentPath}.path[${String(pathIndex)}]`),
    );
    const resolvedPath = pathRefs.filter(
      (ref): ref is ResolvedPathAssetRef => ref !== undefined,
    );

    if (
      sendAssetRef !== undefined &&
      destAssetRef !== undefined &&
      resolvedPath.length === pathAssets.length
    ) {
      resolvedPathPayments.push({
        ...pathPayment,
        index,
        resolvedSendAsset: sendAssetRef,
        resolvedDestAsset: destAssetRef,
        resolvedPath,
      });
    }
  });

  // 12. Only positive IDs address standing offers. Independent creates may share terms.
  const seenOfferTargets = new Map<string, string>();
  const resolvedOffers: ResolvedOffer[] = [];
  manifest.offers?.forEach((offer, index) => {
    const path = `offers[${String(index)}]`;
    const seller = resolveTypedAlias(symbolsByAlias, offer.seller, "account", `${path}.seller`, diagnostics);
    const resolvedSelling = resolveAssetRef(offer.selling, `${path}.selling`);
    const resolvedBuying = resolveAssetRef(offer.buying, `${path}.buying`);
    if (seller === undefined || resolvedSelling === undefined || resolvedBuying === undefined) {
      return;
    }

    if (offer.type !== "createPassiveSellOffer" && offer.offerId !== "0") {
      const identity = canonicalAccountIdentityByAlias.get(seller.alias) ?? seller.alias;
      const target = `${identity}|${offer.offerId}`;
      const priorPath = seenOfferTargets.get(target);
      if (priorPath !== undefined) {
        addDiag(
          diagnostics,
          "DUPLICATE_OFFER_TARGET",
          `${path}.offerId`,
          `The same seller and offer ID were already targeted at ${priorPath}.`,
        );
        return;
      }
      seenOfferTargets.set(target, `${path}.offerId`);
    }
    resolvedOffers.push({ ...offer, index, resolvedSelling, resolvedBuying });
  });

  const resolvedClawbacks: ResolvedClawback[] = [];
  manifest.clawbacks?.forEach((clawback, index) => {
    const path = `clawbacks[${String(index)}]`;
    const issuer = resolveTypedAlias(symbolsByAlias, clawback.issuer, "account", `${path}.issuer`, diagnostics);
    let asset: ResolvedIssuedAsset | undefined;
    let balance: ResolvedClaimBalanceRef | undefined;
    if (clawback.type === "asset") {
      const holder = resolveTypedAlias(symbolsByAlias, clawback.from, "account", `${path}.from`, diagnostics);
      if (issuer !== undefined && holder !== undefined &&
          canonicalAccountIdentityByAlias.get(issuer.alias) === canonicalAccountIdentityByAlias.get(holder.alias)) {
        addDiag(diagnostics, "SELF_REFERENCE", `${path}.from`, "An issuer cannot claw back its own asset balance.");
      }
      const ref = resolveTypedAlias(symbolsByAlias, clawback.asset, "asset", `${path}.asset`, diagnostics);
      asset = ref === undefined ? undefined : resolvedAssetsByAlias.get(ref.alias);
    } else if (/^00000000[0-9a-f]{64}$/.test(clawback.balance)) {
      balance = { kind: "balanceId", balanceIdHex: clawback.balance };
    } else {
      const ref = resolveTypedAlias(symbolsByAlias, clawback.balance, "claimableBalance", `${path}.balance`, diagnostics);
      if (ref !== undefined) {
        balance = { kind: "claimableBalance", alias: ref.alias, index: ref.index };
        const declared = manifest.claimableBalances[ref.index];
        asset = declared === undefined ? undefined : resolvedAssetsByAlias.get(declared.asset);
        if (declared?.asset === "native") {
          addDiag(diagnostics, "INVALID_CLAWBACK_ISSUER", `${path}.balance`, "Native balances cannot be clawed back.");
        }
      }
    }
    if (issuer !== undefined && asset !== undefined &&
        canonicalAccountIdentityByAlias.get(issuer.alias) !== canonicalAccountIdentityByAlias.get(asset.issuer)) {
      addDiag(diagnostics, "INVALID_CLAWBACK_ISSUER", `${path}.issuer`, "Clawback source must be the asset issuer.");
    }
    if (issuer !== undefined && (clawback.type === "asset" ? asset !== undefined : balance !== undefined)) {
      resolvedClawbacks.push({ ...clawback, index, ...(asset !== undefined ? { resolvedAsset: asset } : {}),
        ...(balance !== undefined ? { resolvedBalance: balance } : {}) });
    }
  });

  const liquidityPools: ResolvedLiquidityPool[] = [];
  const poolsByAlias = new Map<string, ResolvedLiquidityPool>();
  const poolIdentities = new Set<string>();
  const assetIdentity = (asset: ResolvedPathAssetRef): string => asset.kind === "native" ? "native" : asset.asset.canonicalIdentity;
  manifest.liquidityPools?.forEach((pool, index) => {
    const path = `liquidityPools[${String(index)}]`;
    const firstAsset = resolveAssetRef(pool.first, `${path}.first`);
    const secondAsset = resolveAssetRef(pool.second, `${path}.second`);
    if (firstAsset === undefined || secondAsset === undefined) return;
    const first = assetIdentity(firstAsset), second = assetIdentity(secondAsset);
    if (first === second) { addDiag(diagnostics, "SELF_REFERENCE", path, "Pool reserve assets must differ."); return; }
    const canonicalIdentity = JSON.stringify([first, second].sort());
    if (poolIdentities.has(canonicalIdentity)) { addDiag(diagnostics, "DUPLICATE_ASSET_IDENTITY", path, "Pool reserve pair is already declared."); return; }
    poolIdentities.add(canonicalIdentity);
    const resolved = { ...pool, index, firstAsset, secondAsset, canonicalIdentity };
    liquidityPools.push(resolved);
    poolsByAlias.set(pool.alias, resolved);
  });
  const poolShareTrustlines: ResolvedPoolShareTrustline[] = [];
  const shareTargets = new Set<string>();
  manifest.poolShareTrustlines?.forEach((line, index) => {
    const path = `poolShareTrustlines[${String(index)}]`;
    const account = resolveTypedAlias(symbolsByAlias, line.account, "account", `${path}.account`, diagnostics);
    const pool = resolveTypedAlias(symbolsByAlias, line.pool, "liquidityPool", `${path}.pool`, diagnostics);
    const resolvedPool = pool === undefined ? undefined : poolsByAlias.get(pool.alias);
    if (account === undefined || resolvedPool === undefined) return;
    const target = JSON.stringify([canonicalAccountIdentityByAlias.get(account.alias), resolvedPool.canonicalIdentity]);
    if (shareTargets.has(target)) { addDiag(diagnostics, "DUPLICATE_TRUSTLINE", path, "Pool share trustline is already declared."); return; }
    shareTargets.add(target);
    poolShareTrustlines.push({ ...line, index, resolvedPool });
  });
  const poolOperations: ResolvedPoolOperation[] = [];
  manifest.poolOperations?.forEach((operation, index) => {
    const path = `poolOperations[${String(index)}]`;
    const account = resolveTypedAlias(symbolsByAlias, operation.account, "account", `${path}.account`, diagnostics);
    const pool = resolveTypedAlias(symbolsByAlias, operation.pool, "liquidityPool", `${path}.pool`, diagnostics);
    const resolvedPool = pool === undefined ? undefined : poolsByAlias.get(pool.alias);
    if (account !== undefined && resolvedPool !== undefined) poolOperations.push({ ...operation, index, resolvedPool });
  });

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  return {
    ok: true,
    resolved: {
      manifest,
      accounts: resolvedAccounts,
      assets: resolvedAssets,
      trustlines: resolvedTrustlines,
      payments: resolvedPayments,
      sacs: resolvedSacs,
      dataEntries: resolvedDataEntries,
      claimableBalances: resolvedClaimableBalances,
      claimableClaims: resolvedClaimableClaims,
      bumpSequences: resolvedBumpSequences,
      trustlineFlags: resolvedTrustlineFlags,
      pathPayments: resolvedPathPayments,
      offers: resolvedOffers,
      clawbacks: resolvedClawbacks,
      liquidityPools,
      poolShareTrustlines,
      poolOperations,
    },
    diagnostics: [],
  };
}

/**
 * Performs cross-resource reference resolution on a {@link ReseedManifest}.
 * Defensively validates runtime shape via {@link validateManifestSchema} before
 * resolving references so invalid runtime inputs cleanly return diagnostics
 * rather than throwing unhandled TypeErrors.
 */
export function resolveManifestReferences(manifest: ReseedManifest): ManifestResolutionResult {
  const schemaCheck = validateManifestSchema(manifest);
  if (!schemaCheck.ok) {
    return { ok: false, diagnostics: schemaCheck.diagnostics };
  }
  return resolveValidatedManifestReferences(schemaCheck.manifest);
}

/**
 * Runs strict schema validation followed by cross-resource reference resolution,
 * throwing {@link ManifestValidationError} if either stage produces diagnostics.
 */
export function validateAndResolveManifest(raw: unknown): ResolvedManifest {
  const schemaResult = validateManifestSchema(raw);
  if (!schemaResult.ok) {
    throw new ManifestValidationError(schemaResult.diagnostics);
  }
  const resolutionResult = resolveValidatedManifestReferences(schemaResult.manifest);
  if (!resolutionResult.ok) {
    throw new ManifestValidationError(resolutionResult.diagnostics);
  }
  return resolutionResult.resolved;
}
