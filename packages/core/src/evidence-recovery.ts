import type { ExecutorAttemptHistory, ExecutorAttemptStage } from "./executor.js";

export interface RecoveryObservation {
  readonly txHash: string;
  readonly network: ExecutorAttemptHistory["network"];
  readonly getStatus?: string;
  readonly resultCode?: string;
  readonly ambiguous: boolean;
}

export type RecoveryDecision = "retain_success" | "review_terminal_failure" | "review_observed_success" |
  "review_observed_failure" | "investigate_unresolved";

export interface EvidenceRecoveryReport {
  readonly network: ExecutorAttemptHistory["network"];
  readonly readOnly: true;
  readonly automaticResubmission: false;
  readonly lineages: readonly {
    readonly logicalIntentId: string;
    readonly occurrenceId: string;
    readonly payloadFingerprint: string;
    readonly attempts: readonly {
      readonly attemptId: string;
      readonly attemptNumber: number;
      readonly stepId: string;
      readonly txHash: string;
      readonly stage: ExecutorAttemptStage;
      readonly decision: RecoveryDecision;
      readonly reason: string;
    }[];
  }[];
}

/** Inspect validated history without modifying evidence or authorizing execution. */
export function buildEvidenceRecoveryReport(
  history: ExecutorAttemptHistory,
  observations: readonly RecoveryObservation[] = [],
): EvidenceRecoveryReport {
  const byHash = new Map(observations.map((observation) => [observation.txHash, observation]));
  const groups = new Map<string, typeof history.attempts[number][]>();
  for (const attempt of history.attempts) {
    const key = `${attempt.logicalIntentId}:${attempt.occurrenceId}`;
    const group = groups.get(key) ?? [];
    group.push(attempt);
    groups.set(key, group);
  }
  const lineages = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, group]) => {
    const ordered = [...group].sort((a, b) => a.attemptNumber - b.attemptNumber);
    const first = ordered[0];
    if (first === undefined) throw new Error("Empty evidence lineage.");
    return {
      logicalIntentId: first.logicalIntentId, occurrenceId: first.occurrenceId,
      payloadFingerprint: first.payloadFingerprint,
      attempts: ordered.map((attempt) => {
        const observation = byHash.get(attempt.txHash);
        let decision: RecoveryDecision = "investigate_unresolved";
        let reason = "No matching terminal transaction evidence. Never resubmit automatically.";
        if (attempt.stage === "success") {
          decision = "retain_success";
          reason = "Recorded terminal success. Verify current ledger state separately.";
        } else if (attempt.stage === "terminal_failure") {
          decision = "review_terminal_failure";
          reason = "Recorded terminal failure. Any new attempt requires explicit review and authorization.";
        } else if (observation?.network === history.network && !observation.ambiguous) {
          if (observation.getStatus === "SUCCESS" && observation.resultCode === "txSuccess") {
            decision = "review_observed_success";
            reason = "RPC reports matching transaction success. Review before updating durable evidence.";
          } else if (observation.getStatus === "FAILED" && observation.resultCode !== undefined &&
            observation.resultCode !== "txSuccess") {
            decision = "review_observed_failure";
            reason = "RPC reports matching transaction failure. Review before updating durable evidence.";
          }
        }
        return { attemptId: attempt.attemptId, attemptNumber: attempt.attemptNumber, stepId: attempt.stepId,
          txHash: attempt.txHash, stage: attempt.stage, decision, reason };
      }),
    };
  });
  return { network: history.network, readOnly: true, automaticResubmission: false, lineages };
}
