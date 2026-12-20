import type { ExecutionPlan, ExecutorAttemptHistory, ReconciledPlanStep } from "@reseed-labs/core";
import { buildCreateClaimableBalanceTransaction, buildSponsoredTransaction } from "@reseed-labs/stellar";
import { deriveNonPaymentAttemptIdentity } from "./executor-transaction-adapter.js";
import { mapExecutionStepToRequests } from "./execution-requests.js";

/** Recover only identities bound to the current declaration and a recorded successful transaction. */
export async function recoverClaimableBalanceIds(input: {
  readonly plan: ExecutionPlan;
  readonly addresses: ReadonlyMap<string, string>;
  readonly history: ExecutorAttemptHistory;
  readonly predicted: ReadonlyMap<string, string>;
}): Promise<{ readonly ids: ReadonlyMap<string, string>; readonly confirmed: ReadonlySet<string>; readonly creationTimes: ReadonlyMap<string, number> }> {
  const ids = new Map(input.predicted);
  const confirmed = new Set<string>();
  const creationTimes = new Map<string, number>();
  for (const step of input.plan.steps) {
    if (step.kind !== "claimableBalance") continue;
    const prior = input.history.attempts.filter((attempt) => attempt.stepId === step.id && attempt.stepKind === "claimableBalance");
    if (prior.length === 0) continue;
    ids.delete(step.id);
    const successes = prior.filter((attempt) => attempt.stage === "success" && attempt.outcome === "success" &&
      attempt.getStatus === "SUCCESS" && attempt.resultCode === "txSuccess" &&
      attempt.actionKind === "createClaimableBalance" && attempt.operationTypes.length === 1 &&
      attempt.operationTypes[0] === "createClaimableBalance");
    const sponsored = prior.filter((attempt) => attempt.actionKind === "sponsor" &&
      attempt.stage === "success" && attempt.outcome === "success" && attempt.getStatus === "SUCCESS" &&
      attempt.resultCode === "txSuccess" && attempt.operationTypes.length === 3 &&
      attempt.operationTypes[0] === "beginSponsoringFutureReserves" &&
      attempt.operationTypes[1] === "createClaimableBalance" &&
      attempt.operationTypes[2] === "endSponsoringFutureReserves");
    if (step.sponsorship !== undefined && sponsored.length === 1 && prior.length === 1) {
      const attempt = sponsored[0];
      const sponsor = input.addresses.get(step.sponsorship.sponsor);
      const beneficiary = input.addresses.get(step.sponsorship.beneficiary);
      if (attempt === undefined || sponsor !== attempt.sourceAccount || beneficiary === undefined ||
          BigInt(attempt.transactionSequence) <= 0n) continue;
      const mapped = mapExecutionStepToRequests({ step, status: "missing", reasons: [], action: {
        kind: "sponsor", stepId: step.id, stepKind: step.kind, path: step.path, description: "Recover recorded sponsorship.",
      } }, { network: input.plan.network, plan: input.plan, addresses: input.addresses, allowPayments: true,
        authorizedSponsorshipSteps: new Set([step.id]), sourceAccountSequences: new Map([[sponsor, (BigInt(attempt.transactionSequence) - 1n).toString()]]) });
      const request = mapped.ok ? mapped.requests[0] : undefined;
      if (request?.kind !== "sponsored" || request.request.operation.kind !== "createClaimableBalance") continue;
      const identity = deriveNonPaymentAttemptIdentity({ network: input.plan.network, step, request, built: { sourceAccount: sponsor } });
      if (identity.logicalIntentId !== attempt.logicalIntentId || identity.occurrenceId !== attempt.occurrenceId ||
          identity.payloadFingerprint !== attempt.payloadFingerprint) continue;
      try {
        const built = await buildSponsoredTransaction(request.request);
        const id = built.predictedClaimableBalanceIds[1];
        if (id === undefined || id === null || id !== attempt.claimableBalanceIdHex) continue;
        ids.set(step.id, id);
        confirmed.add(step.id);
        if (attempt.claimableCreatedAt !== undefined) creationTimes.set(step.id, attempt.claimableCreatedAt);
      } catch {
        // Invalid historical sponsorship cannot establish a balance identity.
      }
      continue;
    }
    const attempt = successes.length === 1 ? successes[0] : undefined;
    if (attempt === undefined || BigInt(attempt.transactionSequence) <= 0n) continue;
    const sequence = (BigInt(attempt.transactionSequence) - 1n).toString();
    const synthetic: ReconciledPlanStep = {
      step, status: "missing",
      action: { kind: "createClaimableBalance", stepId: step.id, stepKind: step.kind, path: step.path, description: "Recover recorded identity." },
      reasons: [],
    };
    const fallback = input.plan.manifest.accounts[0]?.alias;
    const mapped = mapExecutionStepToRequests(synthetic, {
      network: input.plan.network, plan: input.plan, addresses: input.addresses, allowPayments: true,
      sourceAccountSequences: new Map([[attempt.sourceAccount, sequence]]),
      ...(fallback !== undefined ? { fallbackSacSourceAlias: fallback } : {}),
    });
    if (!mapped.ok) continue;
    const request = mapped.requests[0];
    if (request?.kind !== "createClaimableBalance" || request.request.sourceAccount.kind !== "snapshot" ||
        request.request.sourceAccount.accountId !== attempt.sourceAccount) continue;
    const identity = deriveNonPaymentAttemptIdentity({
      network: input.plan.network, step, request, built: { sourceAccount: attempt.sourceAccount },
    });
    if (identity.logicalIntentId !== attempt.logicalIntentId || identity.occurrenceId !== attempt.occurrenceId ||
        identity.payloadFingerprint !== attempt.payloadFingerprint) continue;
    try {
      const built = await buildCreateClaimableBalanceTransaction(request.request);
      if (built.transactionSequence !== attempt.transactionSequence ||
          (attempt.claimableBalanceIdHex !== undefined && attempt.claimableBalanceIdHex !== built.predictedBalanceIdHex)) continue;
      ids.set(step.id, built.predictedBalanceIdHex);
      confirmed.add(step.id);
      if (attempt.claimableCreatedAt !== undefined) creationTimes.set(step.id, attempt.claimableCreatedAt);
    } catch {
      // An invalid historical sequence or declaration cannot establish an identity.
    }
  }
  return { ids, confirmed, creationTimes };
}
