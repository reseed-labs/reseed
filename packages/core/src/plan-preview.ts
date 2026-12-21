import type { ExecutionPlan, ExecutionPlanStep, ExecutionPlanStepKind } from "./planner.js";
import { DEFAULT_BASE_FEE_STROOPS } from "@reseed-labs/stellar";
import { findDuplicatePlanActions, type PlanComparison } from "./plan-comparison.js";
import type { ReconciledPlanStep, ResourceReconciliationStatus } from "./reconciler.js";

export type PreviewRisk = "low" | "medium" | "high";
export type PreviewDisposition = "planned" | "evidence_required" | "observe" | "external" | "present" | "blocked";

export interface PreviewStep {
  readonly id: string;
  readonly kind: ExecutionPlanStepKind;
  readonly path: string;
  readonly wave: number;
  readonly description: string;
  readonly disposition: PreviewDisposition;
  readonly risk: PreviewRisk;
  readonly riskReason: string;
  readonly before: ResourceReconciliationStatus | "unobserved";
  readonly observationSummary: readonly string[];
  readonly after: { readonly basis: "manifest"; readonly summary: string };
  readonly dependencies: readonly { readonly id: string; readonly reason: string }[];
  readonly transactionUpperBound: 0 | 1;
  readonly grouping: "single" | "atomic_options" | "external" | "none";
}

export interface ExecutionPlanPreview {
  readonly network: ExecutionPlan["network"];
  readonly observation: "static" | "reconciled";
  readonly steps: readonly PreviewStep[];
  readonly waves: readonly {
    readonly wave: number;
    readonly stepIds: readonly string[];
    readonly transactionUpperBound: number;
  }[];
  readonly operationGroups: readonly {
    readonly kind: ExecutionPlanStepKind;
    readonly stepIds: readonly string[];
    readonly transactionUpperBound: number;
  }[];
  readonly duplicateActions: PlanComparison["duplicateActions"];
  readonly summary: {
    readonly stepCount: number;
    readonly transactionUpperBound: number;
    readonly operationCountUpperBound: number | null;
    readonly inclusionFeeEstimate: {
      readonly baseFeeStroops: string;
      readonly knownOperationsStroops: string;
      readonly incomplete: boolean;
      readonly note: string;
    };
    readonly riskSteps: Readonly<Record<PreviewRisk, number>>;
    readonly requestedAccountFunding: readonly { readonly source: string; readonly nativeAmount: string }[];
    readonly friendbotAccounts: readonly string[];
    readonly fundingNote: string;
  };
}

function describe(step: ExecutionPlanStep): string {
  switch (step.kind) {
    case "account":
      return step.account.funding?.method === "createAccount"
        ? `Create ${step.account.alias} from ${step.account.funding.from} with ${step.account.funding.startingBalance} XLM`
        : step.account.funding?.method === "friendbot"
          ? `Fund ${step.account.alias} through Friendbot` : `Inspect account ${step.account.alias}`;
    case "accountOptions": return `Configure ${Object.keys(step.options).join(", ")} for ${step.accountAlias}`;
    case "asset": return `Resolve asset ${step.asset.alias}`;
    case "trustline": return `Configure trustline ${step.trustline.account} → ${step.trustline.asset}${step.trustline.limit === undefined ? "" : ` (limit ${step.trustline.limit})`}`;
    case "trustlineFlags": return `Set trustline flags for ${step.change.trustor} → ${step.change.asset}`;
    case "dataEntry": return `${step.entry.value === null ? "Delete" : "Set"} data entry for ${step.entry.account}`;
    case "sac": return `Deploy asset contract for ${step.sac.asset} (live deployment unsupported)`;
    case "payment": return `Pay ${step.payment.amount} ${step.payment.asset} from ${step.payment.from} to ${step.payment.to}`;
    case "pathPayment": return `Execute ${step.pathPayment.type} from ${step.pathPayment.from} to ${step.pathPayment.to}`;
    case "sponsorshipRevocation": return `Revoke sponsorship ${step.sponsorshipAlias} as ${step.sponsor}`;
    case "clawback": return `Claw back ${step.clawback.alias} as ${step.clawback.issuer}`;
    case "poolShareTrustline": return `Configure pool share trustline ${step.trustline.account} → ${step.trustline.pool}`;
    case "poolOperation": return `${step.operation.type} ${step.operation.pool} for ${step.operation.account}`;
    case "offer": return `${step.offer.type} ${step.offer.alias} for ${step.offer.seller}: ${step.offer.selling} → ${step.offer.buying}`;
    case "claimableBalance": return `Create claimable balance of ${step.balance.amount} ${step.balance.asset}`;
    case "claimableClaim": return `Claim balance for ${step.claim.claimant}`;
    case "bumpSequence": return `Bump ${step.bump.account} sequence to ${step.bump.bumpTo}`;
  }
}

function risk(step: ExecutionPlanStep): readonly [PreviewRisk, string] {
  if (step.sponsorship !== undefined) return ["high", "Commits the sponsor to a reserve obligation."];
  switch (step.kind) {
    case "accountOptions":
    case "trustlineFlags":
      return ["high", "Changes account or asset authorization."];
    case "sponsorshipRevocation":
    case "clawback":
    case "poolOperation":
    case "payment":
    case "pathPayment":
    case "offer":
    case "claimableBalance":
    case "claimableClaim":
      return ["high", "Moves or can move value."];
    case "bumpSequence":
      return ["high", "Can invalidate pending transactions."];
    case "account":
      return step.account.funding === undefined ? ["low", "Inspects an existing account."]
        : ["medium", "Funds or creates an account."];
    case "trustline":
    case "poolShareTrustline":
      return ["medium", "Changes asset trust or its limit."];
    case "sac":
      return ["medium", "Deploys an asset contract."];
    case "dataEntry":
      return ["low", "Changes account data."];
    case "asset":
      return ["low", "Resolves a declared asset."];
  }
}

function dependencyReason(kind: ExecutionPlanStepKind): string {
  switch (kind) {
    case "account": return "Account prerequisite.";
    case "asset": return "Issued asset prerequisite.";
    case "trustline": return "Trustline prerequisite.";
    case "claimableBalance": return "Claimable balance identity prerequisite.";
    default: return "Declared planner prerequisite.";
  }
}

function disposition(step: ExecutionPlanStep, observed?: ReconciledPlanStep): PreviewDisposition {
  if (observed?.status === "present") return "present";
  if (step.kind === "sac") return "blocked";
  if (step.sponsorship !== undefined) {
    return observed === undefined || observed.action.kind === "sponsor" ? "evidence_required" : "blocked";
  }
  if (step.kind === "sponsorshipRevocation") return observed?.action.kind === "revokeSponsorship" ? "evidence_required" : "blocked";
  if (step.kind === "asset") return "observe";
  if (step.kind === "payment" || step.kind === "pathPayment" || step.kind === "poolOperation") return "evidence_required";
  if (observed !== undefined && (observed.status === "unknown" || observed.action.kind === "none")) return "blocked";
  if (step.kind === "account") {
    if (step.account.funding?.method === "friendbot") return "external";
    if (step.account.funding === undefined) return "observe";
  }
  return "planned";
}

function amountStroops(value: string): bigint {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"));
}

function formatStroops(value: bigint): string {
  const whole = value / 10_000_000n;
  const fraction = (value % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return fraction.length === 0 ? whole.toString() : `${String(whole)}.${fraction}`;
}

/** A read-only view of planner intent. Counts are upper bounds until execution policy and ledger state are known. */
export function buildExecutionPlanPreview(
  plan: ExecutionPlan,
  reconciliation?: readonly ReconciledPlanStep[],
): ExecutionPlanPreview {
  const observed = new Map(reconciliation?.map((step) => [step.step.id, step]));
  const funding = new Map<string, bigint>();
  const friendbotAccounts: string[] = [];
  const riskSteps: Record<PreviewRisk, number> = { low: 0, medium: 0, high: 0 };
  const steps: PreviewStep[] = plan.steps.map((step) => {
    const state = observed.get(step.id);
    const intent = reconciliation !== undefined && state === undefined ? "blocked" : disposition(step, state);
    const transactionUpperBound = intent === "planned" || intent === "evidence_required" ? 1 : 0;
    const [level, reason] = risk(step);
    if (transactionUpperBound > 0 || intent === "external") riskSteps[level]++;
    if (step.kind === "account" && (transactionUpperBound > 0 || intent === "external")) {
      const accountFunding = step.account.funding;
      if (accountFunding?.method === "createAccount") {
        funding.set(accountFunding.from, (funding.get(accountFunding.from) ?? 0n) + amountStroops(accountFunding.startingBalance));
      } else if (accountFunding?.method === "friendbot") friendbotAccounts.push(step.account.alias);
    }
    return {
      id: step.id, kind: step.kind, path: step.path, wave: step.wave,
      description: step.sponsorship === undefined ? describe(step) : `${describe(step)} (sponsor ${step.sponsorship.sponsor})`,
      disposition: intent, risk: level, riskReason: reason,
      before: state?.status ?? "unobserved",
      observationSummary: state === undefined ? [] : state.status === "unknown"
        ? ["Ledger state could not establish convergence."] : state.reasons,
      after: { basis: "manifest", summary: describe(step) },
      dependencies: step.dependsOn.map((id) => ({
        id, reason: plan.stepById[id] === undefined ? "Unresolved prerequisite." : dependencyReason(plan.stepById[id].kind),
      })),
      transactionUpperBound,
      grouping: intent === "external" ? "external" : transactionUpperBound === 0 ? "none"
        : step.kind === "accountOptions" ? "atomic_options" : "single",
    };
  });
  const waves = [...new Set(steps.map((step) => step.wave))].sort((a, b) => a - b).map((wave) => {
    const members = steps.filter((step) => step.wave === wave);
    return { wave, stepIds: members.map((step) => step.id),
      transactionUpperBound: members.reduce((sum, step) => sum + step.transactionUpperBound, 0) };
  });
  const operationGroups = [...new Set(steps.filter((step) =>
    step.transactionUpperBound > 0 || step.disposition === "external").map((step) => step.kind))].map((kind) => {
    const members = steps.filter((step) => step.kind === kind &&
      (step.transactionUpperBound > 0 || step.disposition === "external"));
    return { kind, stepIds: members.map((step) => step.id),
      transactionUpperBound: members.reduce((sum, step) => sum + step.transactionUpperBound, 0) };
  });
  const transactionUpperBound = steps.reduce((sum, step) => sum + step.transactionUpperBound, 0);
  // A sponsored target sits between begin and end in the same envelope.
  // https://developers.stellar.org/docs/build/guides/transactions/sponsored-reserves
  const knownOperations = steps.reduce((count, step) => {
    if (step.transactionUpperBound === 0) return count;
    const wrappers = plan.stepById[step.id]?.sponsorship === undefined ? 0 : 2;
    return count + wrappers + (step.grouping === "atomic_options" ? 0 : 1);
  }, 0);
  return {
    network: plan.network, observation: reconciliation === undefined ? "static" : "reconciled", steps, waves, operationGroups,
    duplicateActions: findDuplicatePlanActions(plan),
    summary: {
      stepCount: steps.length,
      transactionUpperBound,
      operationCountUpperBound: steps.some((step) => step.grouping === "atomic_options") ? null : knownOperations,
      inclusionFeeEstimate: {
        baseFeeStroops: DEFAULT_BASE_FEE_STROOPS,
        knownOperationsStroops: (BigInt(knownOperations) * BigInt(DEFAULT_BASE_FEE_STROOPS)).toString(),
        incomplete: steps.some((step) => step.grouping === "atomic_options" ||
          (step.kind === "sac" && step.disposition === "blocked")),
        note: "Minimum base-fee estimate for known classic operations only. Actual fees and execution may differ.",
      },
      riskSteps,
      requestedAccountFunding: [...funding].map(([source, amount]) => ({ source, nativeAmount: formatStroops(amount) })),
      friendbotAccounts,
      fundingNote: "Account starting balances only. Fees, reserves, liabilities and existing balances are excluded.",
    },
  };
}
