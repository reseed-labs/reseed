import { createHash } from "node:crypto";
import {
  validateAttemptHistory,
  type ExecutionPlan,
  type ExecutorAttemptHistory,
  type OfferPlanStep,
} from "@reseed-labs/core";
import {
  bindHistoricalOfferIdentity,
  bindOfferEvidence,
  type ClassicAssetRef,
  type DecodedOfferResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";

export interface OfferExecutionEvidence {
  readonly authorizedOfferSteps: ReadonlySet<string>;
  readonly authorizedOfferCreates: ReadonlySet<string>;
  readonly verifiedOfferResults: ReadonlyMap<string, DecodedOfferResult>;
  readonly verifiedOfferTargets: ReadonlyMap<string, DecodedOfferResult>;
}

export function fingerprintOfferTerms(input: {
  readonly network: ExecutionPlan["network"];
  readonly alias: string;
  readonly type: string;
  readonly seller: string;
  readonly selling: ClassicAssetRef;
  readonly buying: ClassicAssetRef;
  readonly price: { readonly numerator: string; readonly denominator: string };
  readonly offerId: string;
  readonly amount: string;
}): string {
  const asset = (ref: ClassicAssetRef) => ref.type === "native"
    ? ["native"] : ["issued", ref.code, ref.issuer];
  return createHash("sha256").update(JSON.stringify([
    "reseed-offer-v1", input.network, input.alias, input.type, input.seller,
    asset(input.selling), asset(input.buying), input.price.numerator, input.price.denominator,
    input.offerId, input.amount,
  ])).digest("hex");
}

/** Stable fingerprint of the complete declared intent and resolved identities.
 * Future offer submissions must record this value as their payload fingerprint.
 */
export function offerPayloadFingerprint(
  plan: ExecutionPlan,
  step: OfferPlanStep,
  addresses: ReadonlyMap<string, string>,
): string | undefined {
  const address = (alias: string): string => {
    const key = addresses.get(alias);
    if (key === undefined) throw new Error("Offer account address unavailable.");
    return key;
  };
  const asset = (ref: typeof step.offer.resolvedSelling): ClassicAssetRef => ref.kind === "native"
    ? { type: "native" } : { type: "issued", code: ref.asset.code, issuer: address(ref.asset.issuer) };
  try {
    const offer = step.offer;
    return fingerprintOfferTerms({
      network: plan.network, alias: offer.alias, type: offer.type, seller: address(offer.seller),
      selling: asset(offer.resolvedSelling), buying: asset(offer.resolvedBuying), price: offer.price,
      offerId: offer.type === "createPassiveSellOffer" ? "0" : offer.offerId,
      amount: offer.type === "manageBuyOffer" ? offer.buyAmount : offer.amount,
    });
  } catch {
    return undefined;
  }
}

/** Load only unambiguous successful attempts for the exact current intent.
 * RPC observations are fetched outside the evidence-store lock.
 */
export async function loadVerifiedOfferResults(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
  history: ExecutorAttemptHistory,
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
): Promise<ReadonlyMap<string, DecodedOfferResult>> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Offer evidence history is invalid.");
  const results = new Map<string, DecodedOfferResult>();
  for (const step of plan.steps) {
    if (step.kind !== "offer") continue;
    const seller = addresses.get(step.offer.seller);
    const fingerprint = offerPayloadFingerprint(plan, step, addresses);
    if (seller === undefined || fingerprint === undefined) continue;
    const candidates = checked.history.attempts.filter((attempt) =>
      attempt.stepId === step.id && attempt.stepKind === "offer" && attempt.actionKind === "offer" &&
      attempt.payloadFingerprint === fingerprint && attempt.sourceAccount === seller &&
      attempt.stage === "success" && attempt.outcome === "success" && attempt.getStatus === "SUCCESS" &&
      attempt.resultCode === "txSuccess" && attempt.operationTypes.length === 1 &&
      attempt.operationTypes[0] === step.offer.type,
    );
    if (candidates.length !== 1) continue;
    const attempt = candidates[0];
    if (attempt === undefined) continue;
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (observation.network !== plan.network || observation.outcome !== "success" ||
        observation.getStatus !== "SUCCESS" || observation.resultCode !== "txSuccess" ||
        observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
    try {
      const asset = (ref: typeof step.offer.resolvedSelling) => {
        if (ref.kind === "native") return { type: "native" } as const;
        const issuer = addresses.get(ref.asset.issuer);
        if (issuer === undefined) throw new Error("Offer issuer address unavailable.");
        return { type: "issued", code: ref.asset.code, issuer } as const;
      };
      results.set(step.id, bindOfferEvidence({
        network: plan.network, expectedTxHash: attempt.txHash, expectedSeller: seller,
        expectedOperation: step.offer.type,
        expectedOfferId: step.offer.type === "createPassiveSellOffer" ? "0" : step.offer.offerId,
        terms: {
          selling: asset(step.offer.resolvedSelling), buying: asset(step.offer.resolvedBuying),
          price: step.offer.price,
          amount: step.offer.type === "manageBuyOffer" ? step.offer.buyAmount : step.offer.amount,
        },
        operationIndex: 0,
        observation: {
          txHash: observation.txHash, getStatus: observation.getStatus,
          envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr,
        },
      }));
    } catch {
      // Unusable evidence cannot establish a standing identity.
    }
  }
  return results;
}

/** Derive offer permissions from validated durable history and exact RPC results.
 * An absent or changed result never authorizes a replay.
 */
export async function loadOfferExecutionEvidence(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
  history: ExecutorAttemptHistory,
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
  deliberateReauthorization = false,
): Promise<OfferExecutionEvidence> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Offer evidence history is invalid.");
  const verifiedOfferResults = await loadVerifiedOfferResults(plan, addresses, checked.history, rpc);
  const authorizedOfferSteps = new Set<string>();
  const authorizedOfferCreates = new Set<string>();
  const verifiedOfferTargets = new Map<string, DecodedOfferResult>();
  const attempts = checked.history.attempts.filter((attempt) => attempt.stepKind === "offer");
  const currentIds = new Set(plan.steps.filter((step) => step.kind === "offer").map((step) => step.id));
  for (const step of plan.steps) {
    if (step.kind !== "offer") continue;
    const seller = addresses.get(step.offer.seller);
    const fingerprint = offerPayloadFingerprint(plan, step, addresses);
    if (seller === undefined || fingerprint === undefined || verifiedOfferResults.has(step.id)) continue;
    const prior = attempts.filter((attempt) => attempt.stepId === step.id);
    if (prior.some((attempt) => attempt.payloadFingerprint !== fingerprint || attempt.sourceAccount !== seller ||
        attempt.stage !== "terminal_failure" || !deliberateReauthorization)) continue;
    const creating = step.offer.type === "createPassiveSellOffer" || step.offer.offerId === "0";
    if (creating) {
      // A removed intent on this seller may have been renamed. Require its
      // history to remain represented before creating another offer.
      if (attempts.some((attempt) => attempt.sourceAccount === seller && !currentIds.has(attempt.stepId))) continue;
      authorizedOfferSteps.add(step.id);
      authorizedOfferCreates.add(step.id);
      continue;
    }
    const targetId = step.offer.offerId;
    for (const attempt of attempts) {
      const operation = attempt.operationTypes[0];
      if (attempt.sourceAccount !== seller || attempt.stage !== "success" ||
          attempt.outcome !== "success" || attempt.getStatus !== "SUCCESS" || attempt.resultCode !== "txSuccess" ||
          attempt.operationTypes.length !== 1 ||
          (operation !== "manageBuyOffer" && operation !== "manageSellOffer" && operation !== "createPassiveSellOffer")) continue;
      const observation = await rpc.getTransactionStatus(attempt.txHash);
      if (observation.network !== plan.network || observation.outcome !== "success" ||
          observation.getStatus !== "SUCCESS" || observation.resultCode !== "txSuccess" ||
          observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
      try {
        const result = bindHistoricalOfferIdentity({
          network: plan.network, expectedTxHash: attempt.txHash, expectedSeller: seller, expectedOperation: operation,
          observation: { txHash: observation.txHash, getStatus: observation.getStatus,
            envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr },
        });
        if (result.effect !== "deleted" && result.offer.offerId === targetId) {
          verifiedOfferTargets.set(step.id, result);
          authorizedOfferSteps.add(step.id);
          break;
        }
      } catch {
        // Invalid historical results cannot authorize a target.
      }
    }
  }
  return { authorizedOfferSteps, authorizedOfferCreates, verifiedOfferResults, verifiedOfferTargets };
}
