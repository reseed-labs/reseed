import { isUnresolvedAttemptStage, transitionAttempt, type ExecutorAttemptHistory } from "@reseed-labs/core";
import { decodeClaimableBalanceResultIdHex, type TransactionObservationResult } from "@reseed-labs/stellar";
import type { ExecutorEvidenceStore } from "./executor-evidence-store.js";

/** Persist only matching terminal RPC evidence. This never submits or retries. */
export async function recordRecoveryObservations(
  store: ExecutorEvidenceStore,
  network: ExecutorAttemptHistory["network"],
  observations: readonly TransactionObservationResult[],
  now: () => string = () => new Date().toISOString(),
): Promise<number> {
  return store.withHistory((history) => {
    if (history.network !== network) return { result: 0 };
    let changed = 0;
    const attempts = history.attempts.map((attempt) => {
      if (!isUnresolvedAttemptStage(attempt.stage)) return attempt;
      const observation = observations.find((item) => item.txHash === attempt.txHash && item.network === network);
      if (observation === undefined || observation.ambiguous || observation.resultCode === undefined) return attempt;
      const success = observation.outcome === "success" && observation.getStatus === "SUCCESS" &&
        observation.resultCode === "txSuccess";
      const failure = observation.outcome === "failed" && observation.getStatus === "FAILED" &&
        observation.resultCode !== "txSuccess";
      if (!success && !failure) return attempt;
      if (success && attempt.stepKind === "claimableBalance" &&
        (attempt.claimableBalanceIdHex === undefined || observation.resultXdr === undefined ||
          decodeClaimableBalanceResultIdHex(observation.resultXdr) !== attempt.claimableBalanceIdHex)) return attempt;
      const updatedAt = now();
      const transition = transitionAttempt(attempt, {
        stage: success ? "success" : "terminal_failure", outcome: success ? "success" : "failed",
        getStatus: success ? "SUCCESS" : "FAILED", resultCode: observation.resultCode,
        ...(success && attempt.stepKind === "claimableBalance" && observation.createdAt !== undefined
          ? { claimableCreatedAt: observation.createdAt } : {}),
        pollAttempts: attempt.pollAttempts + 1, updatedAt, observationSnapshot: true,
        ...(observation.ledger !== undefined ? { ledger: observation.ledger } : {}),
        ...(observation.latestLedger !== undefined ? { latestLedger: observation.latestLedger } : {}),
      });
      if (!transition.ok) return attempt;
      changed++;
      return transition.attempt;
    });
    return changed === 0 ? { result: 0 } : { history: { ...history, attempts }, result: changed };
  });
}
