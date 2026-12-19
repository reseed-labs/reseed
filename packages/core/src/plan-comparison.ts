import type { ExecutionPlan, ExecutionPlanStep } from "./planner.js";

export interface PlanComparison {
  readonly network: ExecutionPlan["network"];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly changed: readonly { readonly id: string; readonly payloadChanged: boolean; readonly dependenciesChanged: boolean; readonly waveChanged: boolean }[];
  readonly duplicateActions: readonly { readonly kind: string; readonly stepIds: readonly string[] }[];
}

/** Canonicalize planner payloads without exposing values or derived fingerprints. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([key]) => key !== "index" && !key.startsWith("resolved"))
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return value === undefined ? "undefined" : JSON.stringify(value);
}

function payload(step: ExecutionPlanStep): unknown {
  switch (step.kind) {
    case "account": return step.account;
    case "accountOptions": return { account: step.accountAlias, options: step.options };
    case "asset": return step.asset;
    case "trustline": return step.trustline;
    case "trustlineFlags": return step.change;
    case "dataEntry": return step.entry;
    case "sac": return step.sac;
    case "payment": return step.payment;
    case "pathPayment": return step.pathPayment;
    case "offer": return step.offer;
    case "sponsorshipRevocation": return step.revocation;
    case "clawback": return step.clawback;
    case "poolShareTrustline": return { ...step.trustline, poolIdentity: step.trustline.resolvedPool.canonicalIdentity };
    case "poolOperation": return { ...step.operation, poolIdentity: step.operation.resolvedPool.canonicalIdentity };
    case "claimableBalance": return step.balance;
    case "claimableClaim": return step.claim;
    case "bumpSequence": return step.bump;
  }
}

/** Compare validated plans by step identity. Duplicate value-moving intents are reported for review. */
export function compareExecutionPlans(before: ExecutionPlan, after: ExecutionPlan): PlanComparison {
  if (before.network !== after.network) throw new Error("Plans must use the same network.");
  const oldSteps = new Map(before.steps.map((step) => [step.id, step]));
  const newSteps = new Map(after.steps.map((step) => [step.id, step]));
  const changed: PlanComparison["changed"][number][] = [];
  for (const step of after.steps) {
    const prior = oldSteps.get(step.id);
    if (prior === undefined) continue;
    const payloadChanged = prior.kind !== step.kind || canonical(payload(prior)) !== canonical(payload(step)) ||
      canonical(prior.sponsorship) !== canonical(step.sponsorship);
    const dependenciesChanged = canonical([...prior.dependsOn].sort()) !== canonical([...step.dependsOn].sort());
    const waveChanged = prior.wave !== step.wave;
    if (payloadChanged || dependenciesChanged || waveChanged) {
      changed.push({ id: step.id, payloadChanged, dependenciesChanged, waveChanged });
    }
  }
  const duplicates = new Map<string, { kind: string; stepIds: string[] }>();
  for (const step of after.steps) {
    if (!["payment", "pathPayment", "claimableBalance", "offer", "clawback", "poolOperation"].includes(step.kind)) continue;
    const data = payload(step);
    const intent = Object.fromEntries(Object.entries(data as Record<string, unknown>).filter(([key]) => key !== "alias"));
    const key = `${step.kind}:${canonical(intent)}`;
    const group = duplicates.get(key) ?? { kind: step.kind, stepIds: [] };
    group.stepIds.push(step.id);
    duplicates.set(key, group);
  }
  return {
    network: after.network,
    added: after.steps.filter((step) => !oldSteps.has(step.id)).map((step) => step.id),
    removed: before.steps.filter((step) => !newSteps.has(step.id)).map((step) => step.id),
    changed,
    duplicateActions: [...duplicates.values()].filter((group) => group.stepIds.length > 1),
  };
}

export function findDuplicatePlanActions(plan: ExecutionPlan): PlanComparison["duplicateActions"] {
  return compareExecutionPlans(plan, plan).duplicateActions;
}
