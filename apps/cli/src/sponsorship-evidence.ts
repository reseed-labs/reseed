import { createHash } from "node:crypto";
import { validateAttemptHistory, type ExecutionPlan, type ExecutorAttemptHistory, type ExecutionPlanStep } from "@reseed-labs/core";
import { verifySponsorshipEvidence, type SponsoredEntryOperation, type TransactionObservationResult } from "@reseed-labs/stellar";
import { mapExecutionStepToRequests } from "./execution-requests.js";

export interface SponsorshipExecutionEvidence {
  readonly authorizedSponsorshipSteps: ReadonlySet<string>;
  readonly completedSponsorshipSteps: ReadonlySet<string>;
}

export function sponsorshipFingerprint(network: ExecutionPlan["network"], alias: string, sponsor: string,
  beneficiary: string, operation: SponsoredEntryOperation): string {
  const fields = [network, alias, sponsor, beneficiary, JSON.stringify(operation)];
  const encoded = fields.map((field) => `${String(Buffer.byteLength(field, "utf8"))}:${field}`).join("\n");
  return createHash("sha256").update(`reseed-sponsorship-v1\n${encoded}`, "utf8").digest("hex");
}

function resolveWindow(plan: ExecutionPlan, step: ExecutionPlanStep, addresses: ReadonlyMap<string, string>) {
  if (step.sponsorship === undefined) return undefined;
  const sponsor = addresses.get(step.sponsorship.sponsor);
  const beneficiary = addresses.get(step.sponsorship.beneficiary);
  if (sponsor === undefined || beneficiary === undefined) return undefined;
  const mapped = mapExecutionStepToRequests({ step, status: "missing", reasons: [],
    action: { kind: "sponsor", stepId: step.id, stepKind: step.kind, path: step.path, description: "" } }, {
    network: plan.network, plan, addresses, allowPayments: true, authorizedSponsorshipSteps: new Set([step.id]),
    sourceAccountSequences: new Map([[sponsor, "0"]]),
    ...(plan.manifest.accounts[0] !== undefined ? { fallbackSacSourceAlias: plan.manifest.accounts[0].alias } : {}),
  });
  const request = mapped.ok ? mapped.requests[0] : undefined;
  if (request?.kind !== "sponsored") return undefined;
  return { sponsor, beneficiary, operation: request.request.operation,
    fingerprint: sponsorshipFingerprint(plan.network, step.sponsorship.alias, sponsor, beneficiary, request.request.operation) };
}

/** Successful history is rechecked against the exact RPC envelope and result.
 * It proves the original atomic window, not the current sponsor of an entry.
 */
export async function loadSponsorshipEvidence(plan: ExecutionPlan, addresses: ReadonlyMap<string, string>,
  history: ExecutorAttemptHistory, rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
): Promise<SponsorshipExecutionEvidence> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Sponsorship history is invalid.");
  const attempts = checked.history.attempts.filter((attempt) => attempt.actionKind === "sponsor");
  const authorizedSponsorshipSteps = new Set<string>();
  const completedSponsorshipSteps = new Set<string>();
  for (const step of plan.steps) {
    if (step.sponsorship === undefined) continue;
    const window = resolveWindow(plan, step, addresses);
    if (window === undefined) continue;
    const prior = attempts.filter((attempt) => attempt.stepId === step.id);
    if (prior.length === 0) {
      if (checked.history.attempts.some((attempt) => attempt.stepId === step.id)) continue;
      if (!attempts.some((attempt) => attempt.sourceAccount === window.sponsor && plan.stepById[attempt.stepId] === undefined))
        authorizedSponsorshipSteps.add(step.id);
      continue;
    }
    const attempt = prior[0];
    if (prior.length !== 1 || attempt === undefined || attempt.sourceAccount !== window.sponsor ||
        attempt.payloadFingerprint !== window.fingerprint || attempt.stage !== "success" ||
        attempt.outcome !== "success" || attempt.getStatus !== "SUCCESS" || attempt.resultCode !== "txSuccess" ||
        attempt.operationTypes.length !== 3 || attempt.operationTypes[0] !== "beginSponsoringFutureReserves" ||
        attempt.operationTypes[1] !== window.operation.kind || attempt.operationTypes[2] !== "endSponsoringFutureReserves") continue;
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (observation.network !== plan.network || observation.outcome !== "success" || observation.getStatus !== "SUCCESS" ||
        observation.resultCode !== "txSuccess" || observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
    try {
      await verifySponsorshipEvidence({ network: plan.network, sponsor: window.sponsor, beneficiary: window.beneficiary,
        operation: window.operation, txHash: attempt.txHash, observation: { txHash: observation.txHash,
          getStatus: observation.getStatus, envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr } });
      completedSponsorshipSteps.add(step.id);
    } catch {
      // Unverified evidence cannot authorize a replay.
    }
  }
  return { authorizedSponsorshipSteps, completedSponsorshipSteps };
}
