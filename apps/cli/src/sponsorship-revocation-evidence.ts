import { createHash } from "node:crypto";
import { validateAttemptHistory, type ExecutionPlan, type ExecutorAttemptHistory } from "@reseed-labs/core";
import { decodeOfferResultBase64, verifySponsorshipRevocationEvidence, type SponsorshipTarget,
  type TransactionObservationResult } from "@reseed-labs/stellar";
import { toSetOptionsSignerInput } from "./seed-helpers.js";
import type { SponsorshipExecutionEvidence } from "./sponsorship-evidence.js";

export interface SponsorshipRevocationEvidence {
  readonly authorizedSponsorshipRevocations: ReadonlyMap<string, SponsorshipTarget>;
  readonly completedSponsorshipRevocations: ReadonlySet<string>;
}

export function revocationFingerprint(network: ExecutionPlan["network"], alias: string, sponsor: string, target: SponsorshipTarget): string {
  return createHash("sha256").update(JSON.stringify(["reseed-sponsorship-revocation-v1", network, alias, sponsor, target])).digest("hex");
}

/** Resolve only targets whose original sponsorship window was verified. */
export async function loadSponsorshipRevocationEvidence(plan: ExecutionPlan, addresses: ReadonlyMap<string, string>,
  history: ExecutorAttemptHistory, sponsorship: SponsorshipExecutionEvidence,
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> },
): Promise<SponsorshipRevocationEvidence> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Revocation history is invalid.");
  const authorizedSponsorshipRevocations = new Map<string, SponsorshipTarget>();
  const completedSponsorshipRevocations = new Set<string>();
  const attempts = checked.history.attempts.filter((attempt) => attempt.actionKind === "revokeSponsorship");
  for (const step of plan.steps) {
    if (step.kind !== "sponsorshipRevocation" || !sponsorship.completedSponsorshipSteps.has(step.targetStep)) continue;
    const original = plan.stepById[step.targetStep];
    const sponsor = addresses.get(step.sponsor);
    const beneficiary = addresses.get(step.beneficiary);
    if (original === undefined || sponsor === undefined || beneficiary === undefined || sponsor === beneficiary) continue;
    let target: SponsorshipTarget | undefined;
    switch (original.kind) {
      case "account": target = { type: "account", account: beneficiary }; break;
      case "trustline": {
        const issuer = addresses.get(original.trustline.resolvedAsset.issuer);
        if (issuer !== undefined) target = { type: "trustline", account: beneficiary,
          asset: { type: "issued", code: original.trustline.resolvedAsset.code, issuer } };
        break;
      }
      case "dataEntry": target = { type: "data", account: beneficiary, name: original.entry.name }; break;
      case "accountOptions": {
        const declared = original.options.signers?.[0];
        const signer = declared === undefined ? undefined : toSetOptionsSignerInput(declared, addresses);
        if (signer === undefined) break;
        switch (signer.type) {
          case "ed25519PublicKey": target = { type: "signer", account: beneficiary, signer: { type: signer.type, publicKey: signer.publicKey } }; break;
          case "sha256Hash":
          case "preAuthTx": target = { type: "signer", account: beneficiary, signer: { type: signer.type, hashHex: signer.hashHex } }; break;
          case "signedPayload": target = { type: "signer", account: beneficiary, signer: { type: signer.type, payloadStrKey: signer.payloadStrKey } }; break;
        }
        break;
      }
      case "offer": {
        const creation = checked.history.attempts.find((attempt) => attempt.stepId === original.id && attempt.actionKind === "sponsor" && attempt.stage === "success");
        if (creation === undefined) break;
        const observation = await rpc.getTransactionStatus(creation.txHash);
        if (observation.network !== plan.network || observation.outcome !== "success" || observation.resultXdr === undefined) break;
        try {
          const result = decodeOfferResultBase64(observation.resultXdr, 1);
          if (result.effect === "created" && result.offer.sellerId === beneficiary)
            target = { type: "offer", seller: beneficiary, offerId: result.offer.offerId };
        } catch { /* No standing offer identity is available. */ }
        break;
      }
      default: break;
    }
    if (target === undefined) continue;
    const fingerprint = revocationFingerprint(plan.network, step.revocation.alias, sponsor, target);
    const prior = attempts.filter((attempt) => attempt.stepId === step.id);
    if (prior.length === 0) {
      if (!attempts.some((attempt) => attempt.sourceAccount === sponsor && plan.stepById[attempt.stepId] === undefined))
        authorizedSponsorshipRevocations.set(step.id, target);
      continue;
    }
    const attempt = prior[0];
    if (prior.length !== 1 || attempt === undefined || attempt.sourceAccount !== sponsor ||
        attempt.payloadFingerprint !== fingerprint || attempt.stage !== "success" || attempt.outcome !== "success" ||
        attempt.getStatus !== "SUCCESS" || attempt.resultCode !== "txSuccess" || attempt.operationTypes.length !== 1) continue;
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (observation.network !== plan.network || observation.outcome !== "success" || observation.getStatus !== "SUCCESS" ||
        observation.resultCode !== "txSuccess" || observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
    try {
      await verifySponsorshipRevocationEvidence({ network: plan.network, sponsor, target, txHash: attempt.txHash,
        observation: { txHash: observation.txHash, getStatus: observation.getStatus,
          envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr } });
      completedSponsorshipRevocations.add(step.id);
    } catch { /* An unverified revoke never authorizes a replay. */ }
  }
  return { authorizedSponsorshipRevocations, completedSponsorshipRevocations };
}
