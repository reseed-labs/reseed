import { createHash } from "node:crypto";
import { claimableBalanceNodeId, normalizePaymentAmountToStroops, validateAttemptHistory, type ExecutionPlan, type ClawbackPlanStep,
  type ExecutorAttemptHistory } from "@reseed-labs/core";
import { verifyClawbackEvidence, type ClawbackOperationInput, type TransactionObservationResult } from "@reseed-labs/stellar";

export function clawbackFingerprint(network: ExecutionPlan["network"], alias: string, issuer: string,
  intent: ClawbackOperationInput): string {
  const terms = intent.kind === "clawback"
    ? [intent.asset.code, intent.asset.issuer, intent.from, normalizePaymentAmountToStroops(intent.amount)]
    : [intent.balanceIdHex];
  return createHash("sha256").update(JSON.stringify(["reseed-clawback-v1", network, alias, issuer, intent.kind, ...terms])).digest("hex");
}

export function resolveClawbackIntent(step: ClawbackPlanStep, addresses: ReadonlyMap<string, string>,
  balanceIds: ReadonlyMap<string, string>): ClawbackOperationInput | undefined {
  const burn = step.clawback;
  const issuer = addresses.get(burn.issuer);
  if (issuer === undefined) return undefined;
  if (burn.type === "asset") {
    const from = addresses.get(burn.from);
    const asset = burn.resolvedAsset;
    if (from === undefined || asset === undefined || addresses.get(asset.issuer) !== issuer) return undefined;
    return { kind: "clawback", asset: { type: "issued", code: asset.code, issuer }, from, amount: burn.amount };
  }
  const ref = burn.resolvedBalance;
  const id = ref?.kind === "balanceId" ? ref.balanceIdHex :
    ref?.kind === "claimableBalance" ? balanceIds.get(claimableBalanceNodeId(ref.index)) : undefined;
  return id === undefined ? undefined : { kind: "clawbackClaimableBalance", balanceIdHex: id };
}

export interface ClawbackExecutionEvidence {
  readonly authorizedClawbackSteps: ReadonlySet<string>;
  readonly completedClawbackSteps: ReadonlySet<string>;
}

export async function loadClawbackEvidence(plan: ExecutionPlan, addresses: ReadonlyMap<string, string>,
  balanceIds: ReadonlyMap<string, string>, history: ExecutorAttemptHistory,
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
  confirmedBalances: ReadonlySet<string> = new Set()): Promise<ClawbackExecutionEvidence> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Clawback evidence history is invalid.");
  const attempts = checked.history.attempts.filter((attempt) => attempt.stepKind === "clawback");
  const ids = new Set(plan.steps.filter((step) => step.kind === "clawback").map((step) => step.id));
  const authorizedClawbackSteps = new Set<string>();
  const completedClawbackSteps = new Set<string>();
  for (const step of plan.steps) {
    if (step.kind !== "clawback") continue;
    const ref = step.clawback.resolvedBalance;
    if (ref?.kind === "claimableBalance" && !confirmedBalances.has(claimableBalanceNodeId(ref.index))) continue;
    const issuer = addresses.get(step.clawback.issuer);
    const intent = resolveClawbackIntent(step, addresses, balanceIds);
    if (issuer === undefined || intent === undefined) continue;
    const fingerprint = clawbackFingerprint(plan.network, step.clawback.alias, issuer, intent);
    const prior = attempts.filter((attempt) => attempt.stepId === step.id);
    if (prior.length === 0) {
      // A removed alias on this issuer could represent a renamed burn.
      if (!attempts.some((attempt) => attempt.sourceAccount === issuer && !ids.has(attempt.stepId))) {
        authorizedClawbackSteps.add(step.id);
      }
      continue;
    }
    if (prior.length !== 1) continue;
    const attempt = prior[0];
    if (attempt === undefined || attempt.sourceAccount !== issuer || attempt.payloadFingerprint !== fingerprint ||
        attempt.actionKind !== "clawback" || attempt.stage !== "success" || attempt.outcome !== "success" ||
        attempt.getStatus !== "SUCCESS" || attempt.resultCode !== "txSuccess" ||
        attempt.operationTypes.length !== 1 || attempt.operationTypes[0] !== intent.kind) continue;
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (observation.network !== plan.network || observation.outcome !== "success" || observation.getStatus !== "SUCCESS" ||
        observation.resultCode !== "txSuccess" || observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
    try {
      verifyClawbackEvidence({ network: plan.network, issuer, txHash: attempt.txHash, intent,
        observation: { txHash: observation.txHash, getStatus: observation.getStatus,
          envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr } });
      completedClawbackSteps.add(step.id);
    } catch {
      // An unverified result never authorizes another burn.
    }
  }
  return { authorizedClawbackSteps, completedClawbackSteps };
}
