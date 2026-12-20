import type { ExecutionPlan, ReconciledPlanStep, TransactionAttemptEvidence } from "@reseed-labs/core";
import { verifyPathPaymentEvidence, type TransactionObservationResult } from "@reseed-labs/stellar";
import { mapExecutionStepToRequests } from "./execution-requests.js";
import { deriveNonPaymentAttemptIdentity } from "./executor-transaction-adapter.js";
import type { PaymentStepDischarge } from "./executor-composition.js";

/** Use the same positional identities and resolved payloads as the original
 * path adapter. A prior path cannot be renamed or silently reauthorized. */
export async function verifyPathAttempts(
  plan: ExecutionPlan, steps: readonly ReconciledPlanStep[], addresses: ReadonlyMap<string, string>,
  attempts: readonly TransactionAttemptEvidence[],
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
): Promise<PaymentStepDischarge[]> {
  const paths = steps.filter(({ step }) => step.kind === "pathPayment");
  const prior = attempts.filter((a) => a.stepKind === "pathPayment");
  const fail = (): never => {
    throw new Error("Path payment history is unresolved or inconsistent. Preserve the store and inspect or resolve the original transaction.");
  };
  if (prior.some((a) => !paths.some(({ step }) => step.id === a.stepId))) return fail();
  const payments: PaymentStepDischarge[] = [];
  for (const item of paths) {
    const { step } = item;
    if (step.kind !== "pathPayment") return fail();
    const matches = prior.filter((a) => a.stepId === step.id);
    const attempt = matches[0];
    if (!attempt) {
      payments.push({ stepId: step.id, discharged: false });
      continue;
    }
    const sourceAccount = addresses.get(step.pathPayment.from);
    if (matches.length !== 1 || !sourceAccount || sourceAccount !== attempt.sourceAccount ||
        attempt.actionKind !== "pathPayment" || attempt.stage !== "success" || attempt.outcome !== "success" ||
        attempt.getStatus !== "SUCCESS" || attempt.resultCode !== "txSuccess" ||
        !/^[1-9][0-9]*$/.test(attempt.transactionSequence)) return fail();
    const mapped = mapExecutionStepToRequests(item, {
      network: plan.network, plan, addresses, allowPayments: true,
      sourceAccountSequences: new Map([[sourceAccount, (BigInt(attempt.transactionSequence) - 1n).toString()]]),
    });
    const request = mapped.ok && mapped.requests.length === 1 ? mapped.requests[0] : undefined;
    if (!request || (request.kind !== "pathPaymentStrictSend" && request.kind !== "pathPaymentStrictReceive") ||
        attempt.operationTypes.length !== 1 || attempt.operationTypes[0] !== request.kind) return fail();
    const identity = deriveNonPaymentAttemptIdentity({ network: plan.network, step, request, built: { sourceAccount } });
    if (identity.logicalIntentId !== attempt.logicalIntentId || identity.occurrenceId !== attempt.occurrenceId ||
        identity.payloadFingerprint !== attempt.payloadFingerprint) return fail();
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (attempt.ledger !== undefined && observation.ledger !== attempt.ledger) return fail();
    await verifyPathPaymentEvidence({ request: request.request, sequence: attempt.transactionSequence,
      txHash: attempt.txHash, observation });
    payments.push({ stepId: step.id, discharged: true, attemptId: attempt.attemptId });
  }
  return payments;
}
