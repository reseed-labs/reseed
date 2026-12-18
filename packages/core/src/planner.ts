import {
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
} from "@reseed/stellar";
import {
  PlanBuildError,
  createPlanDiagnostic,
  type PlanDiagnostic,
} from "./errors.js";
import type {
  ManifestAccount,
  ManifestAccountOptions,
  ManifestDataEntry,
  ReseedManifest,
} from "./manifest.js";
import {
  resolveManifestReferences,
  validateAndResolveManifest,
  type ResolvedBumpSequence,
  type ResolvedClaimableBalance,
  type ResolvedClaimableClaim,
  type ResolvedIssuedAsset,
  type ResolvedManifest,
  type ResolvedOffer,
  type ResolvedPathPayment,
  type ResolvedPayment,
  type ResolvedSacDeclaration,
  type ResolvedTrustline,
  type ResolvedTrustlineFlagChange,
} from "./resolver.js";

export type ExecutionPlanStepKind =
  | "account"
  | "accountOptions"
  | "bumpSequence"
  | "asset"
  | "trustline"
  | "trustlineFlags"
  | "dataEntry"
  | "sac"
  | "payment"
  | "pathPayment"
  | "offer"
  | "claimableBalance"
  | "claimableClaim";

const STAGE_ORDER: Record<ExecutionPlanStepKind, number> = {
  account: 0,
  accountOptions: 1,
  bumpSequence: 2,
  asset: 3,
  trustline: 4,
  trustlineFlags: 5,
  dataEntry: 6,
  sac: 7,
  payment: 8,
  pathPayment: 9,
  offer: 12,
  claimableBalance: 10,
  claimableClaim: 11,
};

export interface AccountPlanStep {
  readonly id: string;
  readonly kind: "account";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly account: ManifestAccount & { readonly index: number };
}

export interface AccountOptionsPlanStep {
  readonly id: string;
  readonly kind: "accountOptions";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly accountAlias: string;
  readonly account: ManifestAccount & { readonly index: number };
  readonly options: ManifestAccountOptions;
}

export interface AssetPlanStep {
  readonly id: string;
  readonly kind: "asset";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly asset: ResolvedIssuedAsset;
}

export interface TrustlinePlanStep {
  readonly id: string;
  readonly kind: "trustline";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly trustline: ResolvedTrustline;
}

export interface SacPlanStep {
  readonly id: string;
  readonly kind: "sac";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly sac: ResolvedSacDeclaration;
}

export interface PaymentPlanStep {
  readonly id: string;
  readonly kind: "payment";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly payment: ResolvedPayment;
}

export interface DataEntryPlanStep {
  readonly id: string;
  readonly kind: "dataEntry";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly entry: ManifestDataEntry & { readonly index: number };
}

export interface PathPaymentPlanStep {
  readonly id: string;
  readonly kind: "pathPayment";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly pathPayment: ResolvedPathPayment;
}

export interface OfferPlanStep {
  readonly id: string;
  readonly kind: "offer";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly offer: ResolvedOffer;
}

export interface ClaimableBalancePlanStep {
  readonly id: string;
  readonly kind: "claimableBalance";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly balance: ResolvedClaimableBalance;
}

export interface ClaimableClaimPlanStep {
  readonly id: string;
  readonly kind: "claimableClaim";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly claim: ResolvedClaimableClaim;
}

export interface BumpSequencePlanStep {
  readonly id: string;
  readonly kind: "bumpSequence";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly bump: ResolvedBumpSequence;
}

export interface TrustlineFlagsPlanStep {
  readonly id: string;
  readonly kind: "trustlineFlags";
  readonly path: string;
  readonly declarationIndex: number;
  readonly wave: number;
  readonly dependsOn: readonly string[];
  readonly change: ResolvedTrustlineFlagChange;
}

export type ExecutionPlanStep =
  | AccountPlanStep
  | AccountOptionsPlanStep
  | AssetPlanStep
  | TrustlinePlanStep
  | DataEntryPlanStep
  | SacPlanStep
  | PaymentPlanStep
  | PathPaymentPlanStep
  | OfferPlanStep
  | ClaimableBalancePlanStep
  | ClaimableClaimPlanStep
  | BumpSequencePlanStep
  | TrustlineFlagsPlanStep;

/**
 * Deterministic, side-effect-free execution plan produced by the DAG planner.
 * Does NOT contain signed XDR, secret keys, or execution side effects.
 */
export interface ExecutionPlan {
  readonly manifest: ReseedManifest;
  readonly network: ReseedManifest["network"];
  readonly steps: readonly ExecutionPlanStep[];
  readonly stepById: Readonly<Record<string, ExecutionPlanStep>>;
  readonly waveCount: number;
}

export type PlanBuildResult =
  | {
      readonly ok: true;
      readonly plan: ExecutionPlan;
      readonly diagnostics: readonly [];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly PlanDiagnostic[];
    };

type DraftStep = (
  | Omit<AccountPlanStep, "wave" | "dependsOn">
  | Omit<AccountOptionsPlanStep, "wave" | "dependsOn">
  | Omit<AssetPlanStep, "wave" | "dependsOn">
  | Omit<TrustlinePlanStep, "wave" | "dependsOn">
  | Omit<DataEntryPlanStep, "wave" | "dependsOn">
  | Omit<ClaimableBalancePlanStep, "wave" | "dependsOn">
  | Omit<ClaimableClaimPlanStep, "wave" | "dependsOn">
  | Omit<BumpSequencePlanStep, "wave" | "dependsOn">
  | Omit<TrustlineFlagsPlanStep, "wave" | "dependsOn">
  | Omit<SacPlanStep, "wave" | "dependsOn">
  | Omit<PaymentPlanStep, "wave" | "dependsOn">
  | Omit<PathPaymentPlanStep, "wave" | "dependsOn">
  | Omit<OfferPlanStep, "wave" | "dependsOn">
) & {
  readonly rawDeps: readonly string[];
};

function finalizePlanStep(
  draft: DraftStep,
  dependsOn: readonly string[],
  wave: number,
): ExecutionPlanStep {
  switch (draft.kind) {
    case "offer":
      return {
        id: draft.id, kind: draft.kind, path: draft.path,
        declarationIndex: draft.declarationIndex, dependsOn, wave, offer: draft.offer,
      };
    case "account":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        account: draft.account,
      };
    case "accountOptions":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        accountAlias: draft.accountAlias,
        account: draft.account,
        options: draft.options,
      };
    case "asset":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        asset: draft.asset,
      };
    case "trustline":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        trustline: draft.trustline,
      };
    case "sac":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        sac: draft.sac,
      };
    case "payment":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        payment: draft.payment,
      };
    case "dataEntry":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        entry: draft.entry,
      };
    case "pathPayment":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        pathPayment: draft.pathPayment,
      };
    case "claimableBalance":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        balance: draft.balance,
      };
    case "claimableClaim":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        claim: draft.claim,
      };
    case "bumpSequence":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        bump: draft.bump,
      };
    case "trustlineFlags":
      return {
        id: draft.id,
        kind: draft.kind,
        path: draft.path,
        declarationIndex: draft.declarationIndex,
        dependsOn,
        wave,
        change: draft.change,
      };
  }
}

export function accountNodeId(alias: string): string {
  return `account:${alias}`;
}

export function accountOptionsNodeId(alias: string): string {
  return `account-options:${alias}`;
}

export function assetNodeId(alias: string): string {
  return `asset:${alias}`;
}

export function trustlineNodeId(index: number): string {
  return `trustline:${String(index)}`;
}

export function sacNodeId(index: number): string {
  return `sac:${String(index)}`;
}

export function paymentNodeId(index: number): string {
  return `payment:${String(index)}`;
}

export function pathPaymentNodeId(index: number): string {
  return `path-payment:${String(index)}`;
}

export function offerNodeId(index: number): string {
  return `offer:${String(index)}`;
}

export function dataEntryNodeId(index: number): string {
  return `data:${String(index)}`;
}

export function claimableBalanceNodeId(index: number): string {
  return `claimable:${String(index)}`;
}

export function bumpSequenceNodeId(index: number): string {
  return `bump:${String(index)}`;
}

export function trustlineFlagsNodeId(index: number): string {
  return `trustline-flags:${String(index)}`;
}

export function claimableClaimNodeId(index: number): string {
  return `claim:${String(index)}`;
}

function compareDraftSteps(a: DraftStep, b: DraftStep): number {
  const stageDiff = STAGE_ORDER[a.kind] - STAGE_ORDER[b.kind];
  if (stageDiff !== 0) {
    return stageDiff;
  }
  const idxDiff = a.declarationIndex - b.declarationIndex;
  if (idxDiff !== 0) {
    return idxDiff;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function dedupeSorted(items: readonly string[]): string[] {
  return [...new Set(items)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function findDeterministicCycle(
  remainingNodes: readonly DraftStep[],
  depsById: ReadonlyMap<string, readonly string[]>,
): string[] {
  const remainingSet = new Set(remainingNodes.map((n) => n.id));
  // Traversal follows directed edge `dependency -> dependent` (or `node -> dependency`; either yields exact cycle).
  const state = new Map<string, "visiting" | "visited">();
  const stack: string[] = [];

  const dfs = (nodeId: string): string[] | undefined => {
    state.set(nodeId, "visiting");
    stack.push(nodeId);

    const deps = (depsById.get(nodeId) ?? []).filter((d) => remainingSet.has(d));
    for (const depId of deps) {
      const depState = state.get(depId);
      if (depState === "visiting") {
        const startIdx = stack.indexOf(depId);
        // Reverse so cycle reads in execution prerequisite order: dep -> ... -> dep.
        return [...stack.slice(startIdx), depId].reverse();
      }
      if (depState === undefined) {
        const found = dfs(depId);
        if (found !== undefined) {
          return found;
        }
      }
    }

    stack.pop();
    state.set(nodeId, "visited");
    return undefined;
  };

  for (const node of remainingNodes) {
    if (!state.has(node.id)) {
      const found = dfs(node.id);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return [];
}

function isRecordLike(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a deterministic dependency DAG and stable topological order from a
 * {@link ResolvedManifest}. Validates runtime manifest references, detects missing
 * dependencies, and reports cyclic dependency graphs without silently skipping
 * unresolved resources.
 */
export function buildExecutionPlan(resolved: ResolvedManifest): PlanBuildResult {
  if (!isRecordLike(resolved) || !isRecordLike(resolved.manifest)) {
    return {
      ok: false,
      diagnostics: [
        createPlanDiagnostic(
          "PLAN_INVALID_INPUT",
          "",
          "Execution planner requires a valid ResolvedManifest object.",
        ),
      ],
    };
  }

  try {
    assertSupportedNetworkName(resolved.manifest.network);
    assertNotMainnetPassphrase(getExpectedPassphrase(resolved.manifest.network));
  } catch {
    return {
      ok: false,
      diagnostics: [
        createPlanDiagnostic(
          "PLAN_INVALID_INPUT",
          "network",
          "Execution plan network must be quickstart, testnet, or futurenet.",
        ),
      ],
    };
  }

  const refCheck = resolveManifestReferences(resolved.manifest);
  if (!refCheck.ok) {
    return {
      ok: false,
      diagnostics: refCheck.diagnostics.map((d) =>
        createPlanDiagnostic(
          d.code === "MISSING_REFERENCE" ? "PLAN_MISSING_DEPENDENCY" : "PLAN_INVALID_INPUT",
          d.path,
          d.message,
        ),
      ),
    };
  }

  const canonical = refCheck.resolved;
  const draftSteps: DraftStep[] = [];

  // Index declared active trustlines by `(accountAlias, canonicalAssetIdentity)` and collect missing payment prerequisite errors.
  const activeTrustlineIdByHolderAsset = new Map<string, string>();
  canonical.trustlines.forEach((trustline) => {
    if (trustline.limit !== undefined && /^0(?:\.0+)?$/.test(trustline.limit)) {
      return;
    }
    activeTrustlineIdByHolderAsset.set(
      `${trustline.account}->${trustline.resolvedAsset.canonicalIdentity}`,
      trustlineNodeId(trustline.index),
    );
  });

  const prerequisiteDiagnostics: PlanDiagnostic[] = [];

  // 1. Account creation/funding nodes + optional setOptions nodes.
  for (const account of canonical.accounts) {
    const acctId = accountNodeId(account.alias);
    const accountDeps: string[] = [];
    if (account.funding?.method === "createAccount") {
      accountDeps.push(accountNodeId(account.funding.from));
    }

    draftSteps.push({
      id: acctId,
      kind: "account",
      path: `accounts[${String(account.index)}]`,
      declarationIndex: account.index,
      rawDeps: accountDeps,
      account,
    });

    if (account.options !== undefined) {
      const optionDeps: string[] = [acctId];
      if (account.options.inflationDest !== undefined) {
        optionDeps.push(accountNodeId(account.options.inflationDest));
      }
      for (const signer of account.options.signers ?? []) {
        if (signer.type === "account") {
          optionDeps.push(accountNodeId(signer.alias));
        }
      }
      draftSteps.push({
        id: accountOptionsNodeId(account.alias),
        kind: "accountOptions",
        path: `accounts[${String(account.index)}].options`,
        declarationIndex: account.index,
        rawDeps: optionDeps,
        accountAlias: account.alias,
        account,
        options: account.options,
      });
    }
  }

  // 1b. Bump sequences depend on their target account (creation/funding first).
  for (const bump of canonical.bumpSequences) {
    draftSteps.push({
      id: bumpSequenceNodeId(bump.index),
      kind: "bumpSequence",
      path: `bumpSequences[${String(bump.index)}]`,
      declarationIndex: bump.index,
      rawDeps: [accountNodeId(bump.account)],
      bump,
    });
  }

  // 2. Issued assets depend on their issuer account.
  for (const asset of canonical.assets) {
    draftSteps.push({
      id: assetNodeId(asset.alias),
      kind: "asset",
      path: `assets[${String(asset.index)}]`,
      declarationIndex: asset.index,
      rawDeps: [accountNodeId(asset.issuer)],
      asset,
    });
  }

  // 3. Trustlines depend on holder account and issued asset.
  for (const trustline of canonical.trustlines) {
    draftSteps.push({
      id: trustlineNodeId(trustline.index),
      kind: "trustline",
      path: `trustlines[${String(trustline.index)}]`,
      declarationIndex: trustline.index,
      rawDeps: [accountNodeId(trustline.account), assetNodeId(trustline.resolvedAsset.alias)],
      trustline,
    });
  }

  // 3b. Trustline flag changes depend on issuer, trustor, and the issued
  // asset — and, when a matching trustline declaration exists, on that
  // trustline step itself: stage order alone is only a tie-breaker, so the
  // DAG edge is what guarantees creation executes in an earlier wave.
  for (const change of canonical.trustlineFlags) {
    const matchingTrustline = canonical.trustlines.find(
      (trustline) =>
        trustline.account === change.trustor &&
        trustline.resolvedAsset.canonicalIdentity === change.resolvedAsset.canonicalIdentity,
    );
    draftSteps.push({
      id: trustlineFlagsNodeId(change.index),
      kind: "trustlineFlags",
      path: `trustlineFlags[${String(change.index)}]`,
      declarationIndex: change.index,
      rawDeps: [
        accountNodeId(change.issuer),
        accountNodeId(change.trustor),
        assetNodeId(change.resolvedAsset.alias),
        ...(matchingTrustline !== undefined
          ? [trustlineNodeId(matchingTrustline.index)]
          : []),
      ],
      change,
    });
  }

  // 4. SAC declarations depend on optional source account and (when issued) asset.
  for (const sac of canonical.sacs) {
    const sacDeps: string[] = [];
    if (sac.source !== undefined) {
      sacDeps.push(accountNodeId(sac.source));
    }
    if (sac.resolvedAsset.kind === "issued") {
      sacDeps.push(assetNodeId(sac.resolvedAsset.asset.alias));
    }
    draftSteps.push({
      id: sacNodeId(sac.index),
      kind: "sac",
      path: `sacs[${String(sac.index)}]`,
      declarationIndex: sac.index,
      rawDeps: sacDeps,
      sac,
    });
  }

  // 5. Payments depend on sender account, recipient account, and (for issued assets) required active trustlines.
  for (const payment of canonical.payments) {
    const paymentPath = `payments[${String(payment.index)}]`;
    const paymentDeps: string[] = [accountNodeId(payment.from), accountNodeId(payment.to)];
    if (payment.resolvedAsset.kind === "issued") {
      const issued = payment.resolvedAsset.asset;
      paymentDeps.push(assetNodeId(issued.alias));

      if (payment.from !== issued.issuer) {
        const fromTrustline = activeTrustlineIdByHolderAsset.get(
          `${payment.from}->${issued.canonicalIdentity}`,
        );
        if (fromTrustline === undefined) {
          prerequisiteDiagnostics.push(
            createPlanDiagnostic(
              "PLAN_MISSING_DEPENDENCY",
              `${paymentPath}.from`,
              `Non-issuer payment sender "${payment.from}" must declare an active trustline for issued asset "${issued.alias}" (${issued.code}).`,
            ),
          );
        } else {
          paymentDeps.push(fromTrustline);
        }
      }

      if (payment.to !== issued.issuer) {
        const toTrustline = activeTrustlineIdByHolderAsset.get(
          `${payment.to}->${issued.canonicalIdentity}`,
        );
        if (toTrustline === undefined) {
          prerequisiteDiagnostics.push(
            createPlanDiagnostic(
              "PLAN_MISSING_DEPENDENCY",
              `${paymentPath}.to`,
              `Non-issuer payment recipient "${payment.to}" must declare an active trustline for issued asset "${issued.alias}" (${issued.code}).`,
            ),
          );
        } else {
          paymentDeps.push(toTrustline);
        }
      }
    }
    draftSteps.push({
      id: paymentNodeId(payment.index),
      kind: "payment",
      path: paymentPath,
      declarationIndex: payment.index,
      rawDeps: paymentDeps,
      payment,
    });
  }

  // 5b. Path payments are payment-family: depend on sender, recipient, issued
  // send/dest assets with their active trustlines (intermediate path assets
  // settle via offers and impose no trustline requirement).
  for (const pathPayment of canonical.pathPayments) {
    const pathPaymentPath = `pathPayments[${String(pathPayment.index)}]`;
    const pathPaymentDeps: string[] = [
      accountNodeId(pathPayment.from),
      accountNodeId(pathPayment.to),
    ];
    const trustlinePrereqs = [
      {
        asset: pathPayment.resolvedSendAsset,
        holder: pathPayment.from,
        field: "from",
        role: "sender",
      },
      {
        asset: pathPayment.resolvedDestAsset,
        holder: pathPayment.to,
        field: "to",
        role: "recipient",
      },
    ] as const;
    for (const prereq of trustlinePrereqs) {
      if (prereq.asset.kind !== "issued") {
        continue;
      }
      const issued = prereq.asset.asset;
      pathPaymentDeps.push(assetNodeId(issued.alias));
      if (prereq.holder !== issued.issuer) {
        const trustlineStepId = activeTrustlineIdByHolderAsset.get(
          `${prereq.holder}->${issued.canonicalIdentity}`,
        );
        if (trustlineStepId === undefined) {
          prerequisiteDiagnostics.push(
            createPlanDiagnostic(
              "PLAN_MISSING_DEPENDENCY",
              `${pathPaymentPath}.${prereq.field}`,
              `Non-issuer path payment ${prereq.role} "${prereq.holder}" must declare an active trustline for issued asset "${issued.alias}" (${issued.code}).`,
            ),
          );
        } else {
          pathPaymentDeps.push(trustlineStepId);
        }
      }
    }
    draftSteps.push({
      id: pathPaymentNodeId(pathPayment.index),
      kind: "pathPayment",
      path: pathPaymentPath,
      declarationIndex: pathPayment.index,
      rawDeps: pathPaymentDeps,
      pathPayment,
    });
  }

  // Offer assets and seller trustlines must exist before the operation can execute.
  for (const offer of canonical.offers) {
    const path = `offers[${String(offer.index)}]`;
    const deps = [accountNodeId(offer.seller)];
    for (const field of ["selling", "buying"] as const) {
      const ref = field === "selling" ? offer.resolvedSelling : offer.resolvedBuying;
      if (ref.kind !== "issued") continue;
      const asset = ref.asset;
      deps.push(assetNodeId(asset.alias));
      if (offer.seller === asset.issuer) continue;
      const trustline = activeTrustlineIdByHolderAsset.get(`${offer.seller}->${asset.canonicalIdentity}`);
      if (trustline === undefined) {
        prerequisiteDiagnostics.push(createPlanDiagnostic(
          "PLAN_MISSING_DEPENDENCY", `${path}.${field}`,
          `Offer seller "${offer.seller}" must declare an active trustline for "${asset.alias}".`,
        ));
      } else {
        deps.push(trustline);
      }
    }
    draftSteps.push({
      id: offerNodeId(offer.index), kind: "offer", path,
      declarationIndex: offer.index, rawDeps: deps, offer,
    });
  }

  // 6. Data entries depend on their target account (creation/funding first).
  for (const entry of canonical.dataEntries) {
    draftSteps.push({
      id: dataEntryNodeId(entry.index),
      kind: "dataEntry",
      path: `dataEntries[${String(entry.index)}]`,
      declarationIndex: entry.index,
      rawDeps: [accountNodeId(entry.account)],
      entry,
    });
  }

  // 7. Claimable balance creates depend on the issued asset (when issued)
  // and every claimant account (ADR-0009 D5).
  for (const balance of canonical.claimableBalances) {
    const balanceDeps: string[] = [];
    if (balance.resolvedAsset.kind === "issued") {
      balanceDeps.push(assetNodeId(balance.resolvedAsset.asset.alias));
    }
    for (const claimant of balance.claimants) {
      balanceDeps.push(accountNodeId(claimant.destination));
    }
    draftSteps.push({
      id: claimableBalanceNodeId(balance.index),
      kind: "claimableBalance",
      path: `claimableBalances[${String(balance.index)}]`,
      declarationIndex: balance.index,
      rawDeps: balanceDeps,
      balance,
    });
  }

  // 8. Claims depend on the claimant account and, for same-manifest alias
  // references, the referenced create step (ADR-0009 D5).
  for (const claim of canonical.claimableClaims) {
    const claimDeps: string[] = [accountNodeId(claim.claimant)];
    if (claim.resolvedBalance.kind === "claimableBalance") {
      claimDeps.push(claimableBalanceNodeId(claim.resolvedBalance.index));
    }
    draftSteps.push({
      id: claimableClaimNodeId(claim.index),
      kind: "claimableClaim",
      path: `claimableClaims[${String(claim.index)}]`,
      declarationIndex: claim.index,
      rawDeps: claimDeps,
      claim,
    });
  }

  // 9. Downstream lockout guard (ADR-0010 D4.2): accountOptions execute in an
  // earlier wave than the steps sourced by the same account, so a manifest
  // whose declared resulting signer set cannot reach a declared threshold
  // category needed downstream would strand those steps. The guard is
  // provable-only: it fires only when masterWeight and the relevant
  // threshold category are both declared, using an upper bound on protocol
  // reachable weight (desired master + every declared positive signer
  // weight, all signer types — matching the reconciler's protocol tier).
  // Targets reachable only via non-ed25519 signers are protocol-valid; the
  // Reseed-signable limitation is surfaced at reconciliation
  // (NON_ED25519_AUTHORIZATION_REQUIRED) and enforced fail-closed by the
  // sequential authorization simulation in the execution layer.
  const firstAccountAlias = canonical.accounts[0]?.alias;
  const downstreamSources = new Map<string, Set<"low" | "medium">>();
  const noteDownstreamSource = (alias: string | undefined, category: "low" | "medium") => {
    if (alias === undefined) {
      return;
    }
    const categories = downstreamSources.get(alias) ?? new Set<"low" | "medium">();
    categories.add(category);
    downstreamSources.set(alias, categories);
  };
  for (const trustline of canonical.trustlines) {
    noteDownstreamSource(trustline.account, "medium");
  }
  for (const payment of canonical.payments) {
    noteDownstreamSource(payment.from, "medium");
  }
  for (const sac of canonical.sacs) {
    noteDownstreamSource(sac.source ?? firstAccountAlias, "medium");
  }
  for (const entry of canonical.dataEntries) {
    noteDownstreamSource(entry.account, "medium");
  }
  if (canonical.claimableBalances.length > 0) {
    noteDownstreamSource(firstAccountAlias, "medium");
  }
  for (const claim of canonical.claimableClaims) {
    noteDownstreamSource(claim.claimant, "low");
  }

  for (const account of canonical.accounts) {
    const thresholds = account.options?.thresholds;
    if (thresholds?.masterWeight === undefined) {
      continue;
    }
    const categories = downstreamSources.get(account.alias);
    if (categories === undefined) {
      continue;
    }
    let required: number | undefined;
    for (const category of categories) {
      const declared = category === "low" ? thresholds.low : thresholds.medium;
      if (declared !== undefined) {
        required = required === undefined ? declared : Math.max(required, declared);
      }
    }
    if (required === undefined) {
      continue;
    }
    let reachableUpperBound = thresholds.masterWeight;
    for (const signer of account.options?.signers ?? []) {
      if (signer.weight > 0) {
        reachableUpperBound += signer.weight;
      }
    }
    if (reachableUpperBound < required) {
      prerequisiteDiagnostics.push(
        createPlanDiagnostic(
          "PLAN_INVALID_INPUT",
          `accounts[${String(account.index)}].options.thresholds`,
          `SIGNER_LOCKOUT_RISK: account "${account.alias}" downstream operations require weight ${String(required)} but the declared resulting signer set reaches at most ${String(reachableUpperBound)} (master ${String(thresholds.masterWeight)} + declared signers of all types); applying these options would strand downstream steps.`,
        ),
      );
    }
  }

  if (prerequisiteDiagnostics.length > 0) {
    return { ok: false, diagnostics: prerequisiteDiagnostics };
  }

  // Also ensure any caller-injected missing dependencies in `resolved` (if modified) are caught cleanly.
  const stepByDraftId = new Map<string, DraftStep>();
  for (const step of draftSteps) {
    stepByDraftId.set(step.id, step);
  }

  const diagnostics: PlanDiagnostic[] = [];
  const depsById = new Map<string, string[]>();
  const dependentsById = new Map<string, string[]>();
  const inDegreeById = new Map<string, number>();

  for (const step of draftSteps) {
    const sortedDeps = dedupeSorted(step.rawDeps);
    depsById.set(step.id, sortedDeps);
    inDegreeById.set(step.id, sortedDeps.length);
    if (!dependentsById.has(step.id)) {
      dependentsById.set(step.id, []);
    }

    for (const depId of sortedDeps) {
      if (!stepByDraftId.has(depId)) {
        diagnostics.push(
          createPlanDiagnostic(
            "PLAN_MISSING_DEPENDENCY",
            step.path,
            `Step "${step.id}" references missing dependency "${depId}".`,
          ),
        );
        continue;
      }
      const list = dependentsById.get(depId);
      if (list !== undefined) {
        list.push(step.id);
      } else {
        dependentsById.set(depId, [step.id]);
      }
    }
  }

  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  // Deterministic Kahn's topological sort breaking ties by `(stageOrder, declarationIndex, id)`.
  const ready: DraftStep[] = draftSteps
    .filter((step) => (inDegreeById.get(step.id) ?? 0) === 0)
    .sort(compareDraftSteps);

  const orderedSteps: ExecutionPlanStep[] = [];
  const waveById = new Map<string, number>();

  while (ready.length > 0) {
    const current = ready.shift();
    if (current === undefined) {
      break;
    }

    const sortedDeps = depsById.get(current.id) ?? [];
    let wave = 0;
    for (const depId of sortedDeps) {
      wave = Math.max(wave, (waveById.get(depId) ?? 0) + 1);
    }
    waveById.set(current.id, wave);

    const finalizedStep = finalizePlanStep(current, sortedDeps, wave);
    orderedSteps.push(finalizedStep);

    const dependents = [...(dependentsById.get(current.id) ?? [])].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    for (const dependentId of dependents) {
      const nextDegree = (inDegreeById.get(dependentId) ?? 0) - 1;
      inDegreeById.set(dependentId, nextDegree);
      if (nextDegree === 0) {
        const dependentDraft = stepByDraftId.get(dependentId);
        if (dependentDraft !== undefined) {
          ready.push(dependentDraft);
          ready.sort(compareDraftSteps);
        }
      }
    }
  }

  if (orderedSteps.length !== draftSteps.length) {
    const visitedIds = new Set(orderedSteps.map((s) => s.id));
    const remainingNodes = draftSteps
      .filter((s) => !visitedIds.has(s.id))
      .sort(compareDraftSteps);
    const cyclePath = findDeterministicCycle(remainingNodes, depsById);
    const firstPath = remainingNodes[0]?.path ?? "";
    return {
      ok: false,
      diagnostics: [
        createPlanDiagnostic(
          "PLAN_DEPENDENCY_CYCLE",
          firstPath,
          `Dependency cycle detected in manifest plan: ${cyclePath.join(" -> ")}.`,
          cyclePath,
        ),
      ],
    };
  }

  const stepById: Record<string, ExecutionPlanStep> = {};
  let maxWave = -1;
  for (const step of orderedSteps) {
    stepById[step.id] = step;
    if (step.wave > maxWave) {
      maxWave = step.wave;
    }
  }

  return {
    ok: true,
    plan: {
      manifest: canonical.manifest,
      network: canonical.manifest.network,
      steps: orderedSteps,
      stepById,
      waveCount: orderedSteps.length === 0 ? 0 : maxWave + 1,
    },
    diagnostics: [],
  };
}

/**
 * Validates, resolves, and builds a deterministic {@link ExecutionPlan} from a
 * raw manifest payload, throwing {@link ManifestValidationError} on schema/reference
 * errors or {@link PlanBuildError} on unsupported resources or DAG dependency errors.
 */
export function validateAndBuildExecutionPlan(rawManifest: unknown): ExecutionPlan {
  const resolved = validateAndResolveManifest(rawManifest);
  const result = buildExecutionPlan(resolved);
  if (!result.ok) {
    throw new PlanBuildError(result.diagnostics);
  }
  return result.plan;
}
