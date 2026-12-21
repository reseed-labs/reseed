import {
  assessSetOptionsSafety,
  computeDifferentialSetOptionsOperations,
  downstreamAuthorizationRequirements,
} from "@reseed-labs/core";
import type {
  DifferentialSetOptionsOperation,
  ExecutionPlan,
  ExecutionPlanStep,
  LedgerStateReader,
  ManifestAccountOptions,
  ManifestDiagnostic,
  PlanDiagnostic,
  ReconciliationReport,
  ResetDetectionResult,
} from "@reseed-labs/core";
import {
  InvalidInputError,
  MainnetRefusedError,
  NetworkMismatchError,
  RpcRequestError,
  STELLAR_ACCOUNT_FLAGS,
  SourceAccountNotFoundError,
  UnsupportedNetworkError,
  buildBumpSequenceTransaction,
  buildChangeTrustTransaction,
  buildClaimClaimableBalanceTransaction,
  buildCreateAccountTransaction,
  buildCreateClaimableBalanceTransaction,
  buildDeploySacTransaction,
  buildClassicOperationsTransaction,
  buildManageDataTransaction,
  buildOfferTransaction,
  buildPathPaymentStrictReceiveTransaction,
  buildPathPaymentStrictSendTransaction,
  buildSetTrustlineFlagsTransaction,
  deriveAccountPublicKey,
  type ClassicAssetRef,
  type ClassicOperationInput,
  type DecodedAccountEntry,
  type MultiOperationTransactionResult,
  type IssuedAssetRef,
  type RpcSourceAccountProvider,
  type SetOptionsSignerInput,
  type UnsignedTransactionResult,
} from "@reseed-labs/stellar";

export type UnsignedBuildErrorCode = "VALIDATION_ERROR" | "RPC_ERROR" | "BUILDER_ERROR";

export interface BuiltUnsignedStepOutput {
  readonly stepId: string;
  readonly path: string;
  readonly actionKind:
    | "create"
    | "update"
    | "establishTrustline"
    | "deploySac"
    | "delete"
    | "createClaimableBalance"
    | "claimClaimableBalance"
    | "bumpSequence"
    | "setTrustlineFlags"
    | "offer"
    | "pathPayment";
  readonly status: "built" | "deferred" | "failed";
  readonly errorCode?: UnsignedBuildErrorCode;
  readonly reason?: string;
  readonly transactions: readonly UnsignedTransactionResult[];
  /**
   * Resolved path-payment intent for dry-run inspection (ADR-0011 D3):
   * exactly the parameters handed to the stellar builder. Never claims
   * settlement, exchange rates, or slippage.
   */
  readonly pathPaymentPreview?: {
    readonly type: "strictSend" | "strictReceive";
    readonly from: string;
    readonly to: string;
    readonly sendAsset: string;
    readonly destAsset: string;
    readonly path: readonly string[];
    readonly sendAmount?: string;
    readonly destMin?: string;
    readonly sendMax?: string;
    readonly destAmount?: string;
  };
}

/**
 * Resolves an `env`-mode root seed from caller-supplied environment variables
 * or returns `inlineTestSeed` in memory, without ever mutating or exposing it.
 */
export function resolveRootSeedFromEnv(
  manifest: ExecutionPlan["manifest"],
  env: Readonly<Record<string, string | undefined>>,
): {
  readonly rootSeed?: string;
  readonly missingEnvVar?: string;
} {
  if (manifest.seed === undefined) {
    return {};
  }
  if (manifest.seed.mode === "inlineTestSeed") {
    return { rootSeed: manifest.seed.value };
  }
  const envVal = env[manifest.seed.envVar];
  if (envVal === undefined || envVal.trim().length === 0) {
    return { missingEnvVar: manifest.seed.envVar };
  }
  return { rootSeed: envVal };
}

/**
 * Builds deterministic `G...` address map for external and derived manifest accounts.
 */
export function deriveKnownAddressMap(
  manifest: ExecutionPlan["manifest"],
  rootSeed?: string,
): Map<string, string> {
  const map = new Map<string, string>();
  const effectiveSeed =
    manifest.seed?.mode === "inlineTestSeed" ? manifest.seed.value : rootSeed;

  for (const account of manifest.accounts) {
    if (account.source === "external") {
      map.set(account.alias, account.publicKey);
    } else if (effectiveSeed !== undefined) {
      const derived = deriveAccountPublicKey({
        rootSeed: effectiveSeed,
        network: manifest.network,
        alias: account.alias,
      });
      map.set(account.alias, derived.publicKey);
    }
  }
  return map;
}

export function mapFlagListToMask(
  flags: readonly (keyof typeof STELLAR_ACCOUNT_FLAGS)[],
): number {
  let mask = 0;
  for (const flag of flags) {
    // Runtime validation: unknown flag names must fail closed instead of
    // silently contributing a zero mask via `undefined` coercion.
    if (!Object.hasOwn(STELLAR_ACCOUNT_FLAGS, flag)) {
      throw new InvalidInputError("Unknown Stellar account authorization flag name.");
    }
    mask |= STELLAR_ACCOUNT_FLAGS[flag];
  }
  return mask;
}

export function toSetOptionsSignerInput(
  signer: NonNullable<
    Extract<ExecutionPlan["steps"][number], { kind: "accountOptions" }>["options"]["signers"]
  >[number],
  addresses: ReadonlyMap<string, string>,
): SetOptionsSignerInput | undefined {
  switch (signer.type) {
    case "account": {
      const pk = addresses.get(signer.alias);
      return pk !== undefined
        ? { type: "ed25519PublicKey", publicKey: pk, weight: signer.weight }
        : undefined;
    }
    case "ed25519PublicKey":
      return {
        type: "ed25519PublicKey",
        publicKey: signer.publicKey,
        weight: signer.weight,
      };
    case "sha256Hash":
      return { type: "sha256Hash", hashHex: signer.hashHex, weight: signer.weight };
    case "preAuthTx":
      return { type: "preAuthTx", hashHex: signer.hashHex, weight: signer.weight };
    case "signedPayload":
      return {
        type: "signedPayload",
        payloadStrKey: signer.payloadStrKey,
        weight: signer.weight,
      };
  }
}

/** Preview and live preparation must assess the same complete set of changes. */
export function checkedSetOptionsDifferential(
  entry: DecodedAccountEntry,
  options: ManifestAccountOptions,
  addresses: ReadonlyMap<string, string>,
  plan: ExecutionPlan,
  reconciled: ReconciliationReport["steps"],
  optionsStepId: string,
): { readonly operations: readonly DifferentialSetOptionsOperation[] } | { readonly reason: string } {
  if (options.inflationDest !== undefined && addresses.get(options.inflationDest) === undefined) {
    return { reason: `Inflation destination account "${options.inflationDest}" address unavailable.` };
  }
  // The low-level differential skips unresolved aliases, including removals.
  for (const signer of options.signers ?? []) {
    if (signer.type === "account" && addresses.get(signer.alias) === undefined) {
      return { reason: `Signer account "${signer.alias}" address unavailable.` };
    }
  }
  const operations = computeDifferentialSetOptionsOperations(entry, options, addresses);
  const safety = assessSetOptionsSafety(entry, operations);
  if (!safety.safe) return { reason: `${safety.code}: ${safety.reason}` };
  if (operations.length === 0) {
    return { reason: "Account options already converged. Refresh the reconciliation report." };
  }
  // Only SetOptions currently selects co-signers. A protocol-valid change
  // can still prevent this adapter from signing a subsequent transaction.
  const satisfied = new Set(reconciled.filter((s) => s.status === "present").map((s) => s.step.id));
  for (const requirement of downstreamAuthorizationRequirements(plan)) {
    const { options: source, step, category } = requirement;
    if (source.id !== optionsStepId || satisfied.has(step.id)) continue;
    const thresholds = options.thresholds;
    const required = Math.max(
      1,
      thresholds?.low ?? entry.thresholds.low,
      thresholds?.[category] ?? entry.thresholds[category],
    );
    const master = thresholds?.masterWeight ?? entry.thresholds.masterWeight;
    if (source.account.source !== "derived" || master < required) {
      return {
        reason: `Step "${step.id}" requires a derived source master with weight ${String(required)} after SetOptions. Co-signers are only selected for SetOptions.`,
      };
    }
  }
  return { operations };
}

/**
 * Maps core differential `setOptions` operations (ADR-0010 D3) to stellar
 * classic multi-operation inputs, preserving stage order. Shared by the
 * dry-run preview and the execution adapter so both build identical
 * transactions from the same differential sequence.
 */
export function differentialSetOptionsToClassicInputs(
  operations: readonly DifferentialSetOptionsOperation[],
): ClassicOperationInput[] {
  return operations.map((op) => ({
    kind: "setOptions",
    ...(op.signer !== undefined
      ? {
          signer:
            op.signer.type === "ed25519"
              ? { type: "ed25519PublicKey" as const, publicKey: op.signer.key, weight: op.signer.weight }
              : op.signer.type === "signedPayload"
                ? { type: "signedPayload" as const, payloadStrKey: op.signer.key, weight: op.signer.weight }
                : {
                    type: op.signer.type,
                    hashHex: op.signer.key,
                    weight: op.signer.weight,
                  },
        }
      : {}),
    ...(op.masterWeight !== undefined ? { masterWeight: op.masterWeight } : {}),
    ...(op.lowThreshold !== undefined ? { lowThreshold: op.lowThreshold } : {}),
    ...(op.medThreshold !== undefined ? { medThreshold: op.medThreshold } : {}),
    ...(op.highThreshold !== undefined ? { highThreshold: op.highThreshold } : {}),
    ...(op.setFlags !== undefined && op.setFlags.length > 0
      ? { setFlags: mapFlagListToMask(op.setFlags) }
      : {}),
    ...(op.clearFlags !== undefined && op.clearFlags.length > 0
      ? { clearFlags: mapFlagListToMask(op.clearFlags) }
      : {}),
    ...(op.homeDomain !== undefined ? { homeDomain: op.homeDomain } : {}),
    ...(op.inflationDest !== undefined ? { inflationDest: op.inflationDest } : {}),
  }));
}

/**
 * Adapts a stellar multi-operation result to the single-transaction DTO
 * shape used by previews and the adapter (operationType/feeStroops views).
 */
export function adaptMultiOperationResult(
  multi: MultiOperationTransactionResult,
): UnsignedTransactionResult {
  return {
    ...multi,
    operationType: "setOptions",
    feeStroops: multi.totalFeeStroops,
  };
}

/**
 * Attempts to construct unsigned Phase 1 transactions via `@reseed-labs/stellar`
 * for pending non-Friendbot actions in the reconciliation report. Never signs
 * or submits transactions (`signed: false`, `submitted: false`).
 */
export async function buildPendingUnsignedTransactions(
  plan: ExecutionPlan,
  report: ReconciliationReport,
  rpcProvider: RpcSourceAccountProvider & Pick<LedgerStateReader, "getAccountEntry">,
  addresses: ReadonlyMap<string, string>,
): Promise<readonly BuiltUnsignedStepOutput[]> {
  const results: BuiltUnsignedStepOutput[] = [];
  const stepById = new Map(report.steps.map((s) => [s.step.id, s]));

  const hasPendingPrecursorAccount = (alias: string): boolean => {
    const acctStep = stepById.get(`account:${alias}`);
    return (
      acctStep !== undefined &&
      acctStep.status === "missing" &&
      (acctStep.action.kind === "fund" || acctStep.action.kind === "create")
    );
  };

  const buildClaimableCreatePreview = async (
    balance: Extract<ExecutionPlanStep, { readonly kind: "claimableBalance" }>["balance"],
  ) => {
    const sourceAlias = plan.manifest.accounts[0]?.alias;
    const sourceId = sourceAlias !== undefined ? addresses.get(sourceAlias) : undefined;
    let assetRef: ClassicAssetRef | undefined;
    if (balance.resolvedAsset.kind === "native") {
      assetRef = { type: "native" };
    } else {
      const issuerId = addresses.get(balance.resolvedAsset.asset.issuer);
      if (issuerId !== undefined) {
        assetRef = {
          type: "issued",
          code: balance.resolvedAsset.asset.code,
          issuer: issuerId,
        };
      }
    }
    const claimants: { destination: string; predicate: typeof balance.claimants[number]["predicate"] }[] = [];
    let claimantsResolved = sourceId !== undefined && assetRef !== undefined;
    for (const claimant of balance.claimants) {
      const destination = addresses.get(claimant.destination);
      if (destination === undefined) {
        claimantsResolved = false;
        break;
      }
      claimants.push({ destination, predicate: claimant.predicate });
    }
    if (!claimantsResolved || sourceId === undefined || assetRef === undefined) {
      return undefined;
    }
    return buildCreateClaimableBalanceTransaction({
      network: plan.network,
      sourceAccount: { kind: "rpc", accountId: sourceId, rpcClient: rpcProvider },
      asset: assetRef,
      amount: balance.amount,
      claimants,
    });
  };

  for (const reconciled of report.steps) {
    const { step, action } = reconciled;
    if (
      action.kind !== "create" &&
      action.kind !== "update" &&
      action.kind !== "establishTrustline" &&
      action.kind !== "deploySac" &&
      action.kind !== "delete" &&
      action.kind !== "createClaimableBalance" &&
      action.kind !== "claimClaimableBalance" &&
      action.kind !== "bumpSequence" &&
      action.kind !== "setTrustlineFlags" &&
      action.kind !== "offer" &&
      // Path payments are payment-family: reconciliation is unknown+none by
      // design, but the intended operation is still previewable.
      step.kind !== "pathPayment"
    ) {
      continue;
    }

    // Path payments carry action none (unknown+none by design); their preview
    // entry is labelled pathPayment instead.
    // The filter above admits only this action whitelist (plus pathPayment
    // at none), so the narrowing cast is sound.
    const previewActionKind: BuiltUnsignedStepOutput["actionKind"] =
      action.kind === "none"
        ? "pathPayment"
        : (action.kind as BuiltUnsignedStepOutput["actionKind"]);
    let precursorAlias: string | undefined;

    try {
      if (step.kind === "offer") {
        const offer = step.offer;
        const seller = addresses.get(offer.seller);
        const selling = resolvePathPreviewAsset(offer.resolvedSelling, addresses);
        const buying = resolvePathPreviewAsset(offer.resolvedBuying, addresses);
        if (seller === undefined || selling === undefined || buying === undefined) {
          throw new InvalidInputError("Offer seller or asset address unavailable.");
        }
        const common = {
          network: plan.network,
          sourceAccount: { kind: "rpc" as const, accountId: seller, rpcClient: rpcProvider },
          selling, buying, price: { n: Number(offer.price.numerator), d: Number(offer.price.denominator) },
        };
        const tx = offer.type === "manageBuyOffer"
          ? await buildOfferTransaction({ ...common, kind: offer.type, offerId: offer.offerId, buyAmount: offer.buyAmount })
          : offer.type === "manageSellOffer"
            ? await buildOfferTransaction({ ...common, kind: offer.type, offerId: offer.offerId, amount: offer.amount })
            : await buildOfferTransaction({ ...common, kind: offer.type, amount: offer.amount });
        results.push({ stepId: step.id, path: step.path, actionKind: "offer", status: "built", transactions: [tx] });
        continue;
      }
      if (step.kind === "account" && step.account.funding?.method === "createAccount") {
        precursorAlias = step.account.funding.from;
        const sourceId = addresses.get(step.account.funding.from);
        const destId = addresses.get(step.account.alias);
        if (sourceId === undefined || destId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "create",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Funder or destination account address unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildCreateAccountTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId: sourceId, rpcClient: rpcProvider },
          destination: destId,
          startingBalance: step.account.funding.startingBalance,
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "create",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "accountOptions") {
        precursorAlias = step.accountAlias;
        const accountId = addresses.get(step.accountAlias);
        if (accountId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "update",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Account address unavailable.",
            transactions: [],
          });
          continue;
        }
        // The snapshot builder uses the sequence from this same read. Check
        // provider and source identity before loading a preview (ADR-0010 D5).
        if (rpcProvider.config !== undefined && rpcProvider.config.name !== plan.network) {
          throw new InvalidInputError("RPC client network does not match the transaction network.");
        }
        if (reconciled.resolvedTargetAddress !== undefined && reconciled.resolvedTargetAddress !== accountId) {
          throw new InvalidInputError("SetOptions source does not match the reconciled account.");
        }
        const observedEntry = await rpcProvider.getAccountEntry(accountId);
        if (observedEntry === null || observedEntry.accountId !== accountId) {
          if (observedEntry === null && hasPendingPrecursorAccount(step.accountAlias)) {
            results.push({
              stepId: step.id,
              path: step.path,
              actionKind: "update",
              status: "deferred",
              reason: `Deferred until precursor account "${step.accountAlias}" is created/funded on ledger.`,
              transactions: [],
            });
            continue;
          }
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "update",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Observed account entry unavailable for differential preview.",
            transactions: [],
          });
          continue;
        }
        const checked = checkedSetOptionsDifferential(
          observedEntry, step.options, addresses, plan, report.steps, step.id,
        );
        if ("reason" in checked) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "update",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: checked.reason,
            transactions: [],
          });
          continue;
        }
        const built = await buildClassicOperationsTransaction({
          network: plan.network,
          sourceAccount: { kind: "snapshot", accountId, sequence: observedEntry.sequence },
          operations: differentialSetOptionsToClassicInputs(checked.operations),
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "update",
          status: "built",
          transactions: [adaptMultiOperationResult(built)],
        });
        continue;
      }

      if (step.kind === "trustline") {
        precursorAlias = step.trustline.account;
        const holderId = addresses.get(step.trustline.account);
        const issuerId = addresses.get(step.trustline.resolvedAsset.issuer);
        if (holderId === undefined || issuerId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "establishTrustline",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Holder or issuer address unavailable.",
            transactions: [],
          });
          continue;
        }
        const assetRef: IssuedAssetRef = {
          type: "issued",
          code: step.trustline.resolvedAsset.code,
          issuer: issuerId,
        };
        const tx = await buildChangeTrustTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId: holderId, rpcClient: rpcProvider },
          asset: assetRef,
          ...(step.trustline.limit !== undefined ? { limit: step.trustline.limit } : {}),
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "establishTrustline",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "sac") {
        const sourceAlias = step.sac.source ?? plan.manifest.accounts[0]?.alias;
        precursorAlias = sourceAlias;
        const sourceId = sourceAlias !== undefined ? addresses.get(sourceAlias) : undefined;
        let assetRef: ClassicAssetRef | undefined;
        if (step.sac.resolvedAsset.kind === "native") {
          assetRef = { type: "native" };
        } else {
          const issuerId = addresses.get(step.sac.resolvedAsset.asset.issuer);
          if (issuerId !== undefined) {
            assetRef = {
              type: "issued",
              code: step.sac.resolvedAsset.asset.code,
              issuer: issuerId,
            };
          }
        }
        if (sourceId === undefined || assetRef === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "deploySac",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "SAC deployer source account or asset issuer address unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildDeploySacTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId: sourceId, rpcClient: rpcProvider },
          asset: assetRef,
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "deploySac",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "dataEntry") {
        precursorAlias = step.entry.account;
        const accountId = addresses.get(step.entry.account);
        if (accountId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: previewActionKind,
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Data entry account address unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildManageDataTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId, rpcClient: rpcProvider },
          name: step.entry.name,
          valueBase64:
            step.entry.value === null
              ? null
              : Buffer.from(new TextEncoder().encode(step.entry.value)).toString("base64"),
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: previewActionKind,
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "claimableBalance") {
        precursorAlias = plan.manifest.accounts[0]?.alias;
        const tx = await buildClaimableCreatePreview(step.balance);
        if (tx === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "createClaimableBalance",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Claimable balance source, asset issuer, or claimant address unavailable.",
            transactions: [],
          });
          continue;
        }
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "createClaimableBalance",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "claimableClaim") {
        precursorAlias = step.claim.claimant;
        const claimantId = addresses.get(step.claim.claimant);
        let balanceIdHex: string | undefined;
        if (step.claim.resolvedBalance.kind === "balanceId") {
          balanceIdHex = step.claim.resolvedBalance.balanceIdHex;
        } else {
          const createStep = plan.stepById[`claimable:${String(step.claim.resolvedBalance.index)}`];
          if (createStep?.kind === "claimableBalance") {
            const createTx = await buildClaimableCreatePreview(createStep.balance);
            balanceIdHex = createTx?.predictedBalanceIdHex;
          }
        }
        if (claimantId === undefined || balanceIdHex === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "claimClaimableBalance",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Claimant address or claimable balance ID unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildClaimClaimableBalanceTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId: claimantId, rpcClient: rpcProvider },
          balanceIdHex,
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "claimClaimableBalance",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "pathPayment") {
        precursorAlias = step.pathPayment.from;
        const fromId = addresses.get(step.pathPayment.from);
        const toId = addresses.get(step.pathPayment.to);
        const sendAssetRef = resolvePathPreviewAsset(step.pathPayment.resolvedSendAsset, addresses);
        const destAssetRef = resolvePathPreviewAsset(step.pathPayment.resolvedDestAsset, addresses);
        const pathRefs = step.pathPayment.resolvedPath.map((assetRef) =>
          resolvePathPreviewAsset(assetRef, addresses),
        );
        const renderAsset = (
          ref:
            | { readonly type: "native" }
            | { readonly type: "issued"; readonly code: string; readonly issuer: string },
        ): string => (ref.type === "native" ? "native" : `${ref.code}:${ref.issuer}`);
        if (
          fromId === undefined ||
          toId === undefined ||
          sendAssetRef === undefined ||
          destAssetRef === undefined ||
          pathRefs.some((ref) => ref === undefined)
        ) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "pathPayment",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Path payment account or asset address unavailable.",
            transactions: [],
          });
          continue;
        }
        const resolvedPath = pathRefs as Exclude<(typeof pathRefs)[number], undefined>[];
        const commonPreview = {
          from: step.pathPayment.from,
          to: step.pathPayment.to,
          sendAsset: renderAsset(sendAssetRef),
          destAsset: renderAsset(destAssetRef),
          path: resolvedPath.map(renderAsset),
        };
        if (step.pathPayment.type === "strictSend") {
          const tx = await buildPathPaymentStrictSendTransaction({
            network: plan.network,
            sourceAccount: { kind: "rpc", accountId: fromId, rpcClient: rpcProvider },
            sendAsset: sendAssetRef,
            sendAmount: step.pathPayment.sendAmount,
            destination: toId,
            destAsset: destAssetRef,
            destMin: step.pathPayment.destMin,
            ...(resolvedPath.length > 0 ? { path: resolvedPath } : {}),
          });
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "pathPayment",
            status: "built",
            transactions: [tx],
            pathPaymentPreview: {
              type: "strictSend",
              ...commonPreview,
              sendAmount: step.pathPayment.sendAmount,
              destMin: step.pathPayment.destMin,
            },
          });
        } else {
          const tx = await buildPathPaymentStrictReceiveTransaction({
            network: plan.network,
            sourceAccount: { kind: "rpc", accountId: fromId, rpcClient: rpcProvider },
            sendAsset: sendAssetRef,
            sendMax: step.pathPayment.sendMax,
            destination: toId,
            destAsset: destAssetRef,
            destAmount: step.pathPayment.destAmount,
            ...(resolvedPath.length > 0 ? { path: resolvedPath } : {}),
          });
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "pathPayment",
            status: "built",
            transactions: [tx],
            pathPaymentPreview: {
              type: "strictReceive",
              ...commonPreview,
              sendMax: step.pathPayment.sendMax,
              destAmount: step.pathPayment.destAmount,
            },
          });
        }
        continue;
      }

      if (step.kind === "bumpSequence") {
        precursorAlias = step.bump.account;
        const accountId = addresses.get(step.bump.account);
        if (accountId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "bumpSequence",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Bump sequence account address unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildBumpSequenceTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId, rpcClient: rpcProvider },
          bumpTo: step.bump.bumpTo,
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "bumpSequence",
          status: "built",
          transactions: [tx],
        });
        continue;
      }

      if (step.kind === "trustlineFlags") {
        precursorAlias = step.change.issuer;
        const issuerId = addresses.get(step.change.issuer);
        const trustorId = addresses.get(step.change.trustor);
        const assetIssuerId = addresses.get(step.change.resolvedAsset.issuer);
        if (issuerId === undefined || trustorId === undefined || assetIssuerId === undefined) {
          results.push({
            stepId: step.id,
            path: step.path,
            actionKind: "setTrustlineFlags",
            status: "failed",
            errorCode: "BUILDER_ERROR",
            reason: "Trustline flag issuer, trustor, or asset issuer address unavailable.",
            transactions: [],
          });
          continue;
        }
        const tx = await buildSetTrustlineFlagsTransaction({
          network: plan.network,
          sourceAccount: { kind: "rpc", accountId: issuerId, rpcClient: rpcProvider },
          trustor: trustorId,
          asset: {
            type: "issued",
            code: step.change.resolvedAsset.code,
            issuer: assetIssuerId,
          },
          flags: step.change.flags,
        });
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: "setTrustlineFlags",
          status: "built",
          transactions: [tx],
        });
        continue;
      }
    } catch (err) {
      if (err instanceof MainnetRefusedError) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : "Unable to build unsigned transaction.";
      if (
        err instanceof SourceAccountNotFoundError &&
        precursorAlias !== undefined &&
        hasPendingPrecursorAccount(precursorAlias)
      ) {
        results.push({
          stepId: step.id,
          path: step.path,
          actionKind: previewActionKind,
          status: "deferred",
          reason: `Deferred until precursor account "${precursorAlias}" is created/funded on ledger.`,
          transactions: [],
        });
        continue;
      }

      const errorCode: UnsignedBuildErrorCode =
        err instanceof InvalidInputError || err instanceof UnsupportedNetworkError
          ? "VALIDATION_ERROR"
          : err instanceof RpcRequestError ||
              err instanceof NetworkMismatchError ||
              err instanceof SourceAccountNotFoundError
            ? "RPC_ERROR"
            : "BUILDER_ERROR";

      results.push({
        stepId: step.id,
        path: step.path,
        actionKind: previewActionKind,
        status: "failed",
        errorCode,
        reason: detail,
        transactions: [],
      });
    }
  }

  return results;
}

/**
 * Derives builder-predicted BalanceIDs for every claimable-balance create
 * step in the plan (ADR-0009 D3/D5), keyed by create step id
 * (`claimable:<index>`). Predictions come from unsigned builds at the
 * source account's current sequence; steps whose source/asset/claimant
 * addresses cannot be resolved are omitted (reconciliation then reports
 * them `unknown`). A predicted ID is only valid for the exact unsigned
 * transaction it was derived from — execution re-derives and cross-checks
 * at prepare/observe time.
 */
export async function derivePredictedClaimableBalanceIds(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
  rpcProvider: RpcSourceAccountProvider,
): Promise<ReadonlyMap<string, string>> {
  const predicted = new Map<string, string>();
  const sourceAlias = plan.manifest.accounts[0]?.alias;
  const sourceId = sourceAlias !== undefined ? addresses.get(sourceAlias) : undefined;
  if (sourceId === undefined) {
    return predicted;
  }
  for (const step of plan.steps) {
    if (step.kind !== "claimableBalance") {
      continue;
    }
    const balance = step.balance;
    let assetRef: ClassicAssetRef | undefined;
    if (balance.resolvedAsset.kind === "native") {
      assetRef = { type: "native" };
    } else {
      const issuerId = addresses.get(balance.resolvedAsset.asset.issuer);
      if (issuerId !== undefined) {
        assetRef = {
          type: "issued",
          code: balance.resolvedAsset.asset.code,
          issuer: issuerId,
        };
      }
    }
    if (assetRef === undefined) {
      continue;
    }
    const claimants: {
      destination: string;
      predicate: (typeof balance.claimants)[number]["predicate"];
    }[] = [];
    let resolved = true;
    for (const claimant of balance.claimants) {
      const destination = addresses.get(claimant.destination);
      if (destination === undefined) {
        resolved = false;
        break;
      }
      claimants.push({ destination, predicate: claimant.predicate });
    }
    if (!resolved) {
      continue;
    }
    const built = await buildCreateClaimableBalanceTransaction({
      network: plan.network,
      sourceAccount: { kind: "rpc", accountId: sourceId, rpcClient: rpcProvider },
      asset: assetRef,
      amount: balance.amount,
      claimants,
    });
    predicted.set(step.id, built.predictedBalanceIdHex);
  }
  return predicted;
}

function resolvePathPreviewAsset(
  assetRef:
    | { readonly kind: "native" }
    | { readonly kind: "issued"; readonly asset: { readonly code: string; readonly issuer: string } },
  addresses: ReadonlyMap<string, string>,
):
  | { readonly type: "native" }
  | { readonly type: "issued"; readonly code: string; readonly issuer: string }
  | undefined {
  if (assetRef.kind === "native") {
    return { type: "native" };
  }
  const issuerId = addresses.get(assetRef.asset.issuer);
  return issuerId !== undefined
    ? { type: "issued", code: assetRef.asset.code, issuer: issuerId }
    : undefined;
}

export function formatManifestDiagnosticsHuman(
  diagnostics: readonly (ManifestDiagnostic | PlanDiagnostic)[],
): string[] {
  return diagnostics.map(
    (d) => `- [${d.phase}:${d.code}] ${d.path || "<root>"}: ${d.message}`,
  );
}

export function formatResetSectionHuman(reset: ResetDetectionResult): string[] {
  const lines = [
    `Reset check: ${reset.status} (${reset.reasonCode}) — ${reset.summary}`,
  ];
  for (const diag of reset.diagnostics) {
    lines.push(`  [${diag.severity}:${diag.code}] ${diag.message}`);
  }
  return lines;
}
