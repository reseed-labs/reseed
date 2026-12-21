import {
  deriveAccountPublicKey,
  getExpectedPassphrase,
} from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  ExecutorContractError,
  assertEvidenceRecordSafe,
  deriveAliasedPaymentLogicalIntentId,
  deriveAttemptId,
  derivePaymentIdentitiesForManifest,
  evaluateNewPaymentAttempt,
  findForbiddenEvidenceMaterial,
  findPaymentIdentityConflicts,
  findUnmatchedPriorPaymentHistory,
  unmatchedPaymentHistoryAuthorizationKey,
  isBlockingAttemptStage,
  isUnresolvedAttemptStage,
  normalizePaymentAmountToStroops,
  scheduleExecutionWaves,
  transitionAttempt,
  validateAndBuildExecutionPlan,
  validateAttemptHistory,
  type AttemptHistoryValidationResult,
  type AttemptTransitionResult,
  type ExecutorAttemptHistory,
  type ExecutorAttemptStage,
  type ExecutorStepDecision,
  type ExecutorWave,
  type ExecutionPlan,
  type ExecutionPlanStep,
  type PaymentIdentity,
  type PaymentIdentityInput,
  type ReconciledPlanStep,
  type TransactionAttemptEvidence,
} from "../src/index.js";

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-executor-seed-vector-do-not-use-in-prod";
// Test-only secret-shaped canary used to prove evidence stores reject S... values.
const TEST_ONLY_SECRET_SHAPED_CANARY = `S${"A".repeat(55)}`;
const TESTNET_PASSPHRASE = getExpectedPassphrase("testnet");

const PK_A = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "alice",
}).publicKey;
const PK_B = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "bob",
}).publicKey;
const PK_C = deriveAccountPublicKey({
  rootSeed: TEST_ONLY_ROOT_SEED,
  network: "testnet",
  alias: "carol",
}).publicKey;

function issueCodes(result: AttemptHistoryValidationResult): readonly string[] {
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

function transitionCodes(result: AttemptTransitionResult): readonly string[] {
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

function paymentInput(overrides: Partial<PaymentIdentityInput> = {}): PaymentIdentityInput {
  return {
    network: "testnet",
    sourceAccount: PK_B,
    destinationAccount: PK_C,
    asset: { kind: "native" },
    amount: "5",
    ...overrides,
  };
}

function baseIdentity(overrides: Partial<PaymentIdentityInput> = {}): PaymentIdentity {
  const [identity] = identitiesFor([paymentInput(overrides)]);
  if (identity === undefined) {
    throw new Error("Expected a payment identity.");
  }
  return identity;
}

function identitiesFor(inputs: readonly PaymentIdentityInput[]): PaymentIdentity[] {
  return [...derivePaymentIdentitiesForManifest(inputs)];
}

function makeAttempt(
  identity: PaymentIdentity,
  stage: ExecutorAttemptStage,
  overrides: Partial<TransactionAttemptEvidence> = {},
): TransactionAttemptEvidence {
  const attemptNumber = overrides.attemptNumber ?? 1;
  const txHash =
    overrides.txHash ??
    `${identity.logicalIntentId.slice(0, 60)}${attemptNumber.toString(16).padStart(4, "0")}`;
  const pollAttempts = stage === "intent_recorded" ? 0 : 1;
  const stageFields: Partial<TransactionAttemptEvidence> =
    stage === "intent_recorded"
      ? {}
      : stage === "pending"
        ? { outcome: "pending", sendStatus: "PENDING" }
        : stage === "ambiguous"
          ? { outcome: "unknown", getStatus: "NOT_FOUND" }
          : stage === "success"
            ? { outcome: "success", getStatus: "SUCCESS", resultCode: "txSuccess" }
            : { outcome: "failed", getStatus: "FAILED", resultCode: "txFailed" };

  return {
    version: 1,
    attemptId: deriveAttemptId(identity.logicalIntentId, identity.occurrenceId, attemptNumber),
    logicalIntentId: identity.logicalIntentId,
    occurrenceId: identity.occurrenceId,
    payloadFingerprint: identity.payloadFingerprint,
    stepId: "payment:0",
    stepKind: "payment",
    actionKind: "payment",
    attemptNumber,
    stage,
    txHash,
    sourceAccount: PK_B,
    transactionSequence: String(100 + attemptNumber),
    operationTypes: ["payment"],
    pollAttempts,
    resubmissionProhibited: true,
    recordedAt: `2026-12-07T00:00:0${String(attemptNumber - 1)}.000Z`,
    updatedAt: `2026-12-07T00:00:0${String(attemptNumber)}.000Z`,
    payment: {
      fromAccount: PK_B,
      toAccount: PK_C,
      asset: { kind: "native" },
      amountStroops: "50000000",
    },
    ...stageFields,
    ...overrides,
  };
}

function makeHistory(
  attempts: readonly TransactionAttemptEvidence[],
  overrides: Partial<ExecutorAttemptHistory> = {},
): ExecutorAttemptHistory {
  return {
    version: 1,
    network: "testnet",
    networkPassphrase: TESTNET_PASSPHRASE,
    attempts,
    ...overrides,
  };
}

describe("payment identity (ADR-0007 D6.2)", () => {
  function identitiesForManifest(raw: unknown): readonly PaymentIdentity[] {
    const plan = validateAndBuildExecutionPlan(raw);
    const publicKeyByAlias = new Map<string, string>();
    for (const account of plan.manifest.accounts) {
      if (account.source === "external") {
        publicKeyByAlias.set(account.alias, account.publicKey);
      }
    }
    const resolve = (alias: string): string => {
      const publicKey = publicKeyByAlias.get(alias);
      if (publicKey === undefined) {
        throw new Error(`Test manifest alias "${alias}" has no public key.`);
      }
      return publicKey;
    };
    const paymentSteps = plan.steps
      .filter((step) => step.kind === "payment")
      .sort((a, b) => a.declarationIndex - b.declarationIndex);
    return derivePaymentIdentitiesForManifest(
      paymentSteps.map((step) => {
        return {
          network: plan.network,
          ...(step.payment.alias !== undefined ? { paymentAlias: step.payment.alias } : {}),
          sourceAccount: resolve(step.payment.from),
          destinationAccount: resolve(step.payment.to),
          asset:
            step.payment.resolvedAsset.kind === "native"
              ? ({ kind: "native" } as const)
              : {
                  kind: "issued" as const,
                  code: step.payment.resolvedAsset.asset.code,
                  issuer: resolve(step.payment.resolvedAsset.asset.issuer),
                },
          amount: step.payment.amount,
        };
      }),
    );
  }

  it("normalizes amount formatting", () => {
    expect(baseIdentity({ amount: "5.0000000" })).toEqual(baseIdentity({ amount: "5" }));
    expect(normalizePaymentAmountToStroops("5.0000000")).toBe("50000000");
    expect(normalizePaymentAmountToStroops("0.0000001")).toBe("1");
    expect(() => {
      normalizePaymentAmountToStroops("0");
    }).toThrow(ExecutorContractError);
  });

  it("does not change identities when distinct payment declarations are reordered", () => {
    const inputA = paymentInput({ amount: "5" });
    const inputB = paymentInput({ amount: "9" });
    const [idA, idB] = identitiesFor([inputA, inputB]);
    const reordered = identitiesFor([inputB, inputA]);
    expect(reordered[0]).toEqual(idB);
    expect(reordered[1]).toEqual(idA);

    const aliasedA = paymentInput({ amount: "5", paymentAlias: "rent" });
    const aliasedB = paymentInput({ amount: "9", paymentAlias: "grant" });
    const [aliasIdA, aliasIdB] = identitiesFor([aliasedA, aliasedB]);
    const reorderedAliased = identitiesFor([aliasedB, aliasedA]);
    expect(reorderedAliased[0]).toEqual(aliasIdB);
    expect(reorderedAliased[1]).toEqual(aliasIdA);

    // Recorded history follows the payments, not their declaration positions.
    const priors = [
      makeAttempt(idA as PaymentIdentity, "success"),
      makeAttempt(idB as PaymentIdentity, "success"),
    ];
    expect(findPaymentIdentityConflicts(priors, reordered)).toEqual([]);
  });

  it("does not change the identity set when identical payment declarations are reordered", () => {
    const duplicate = paymentInput({ amount: "5" });
    const distinct = paymentInput({ amount: "9" });
    const forward = identitiesFor([duplicate, duplicate, distinct]);
    const reordered = identitiesFor([distinct, duplicate, duplicate]);

    const fingerprintOf = (identity: PaymentIdentity): string =>
      `${identity.logicalIntentId}:${identity.occurrenceId}:${identity.payloadFingerprint}`;
    expect(reordered.map(fingerprintOf).sort()).toEqual(forward.map(fingerprintOf).sort());
    expect(new Set(forward.map(fingerprintOf)).size).toBe(3);

    const priors = forward.map((identity) => makeAttempt(identity, "success"));
    expect(findPaymentIdentityConflicts(priors, reordered)).toEqual([]);
  });

  it("assigns deterministic occurrence ids to intentionally identical payments", () => {
    const first = identitiesFor([
      paymentInput({ amount: "5" }),
      paymentInput({ amount: "5" }),
      paymentInput({ amount: "5" }),
    ]);
    const repeated = identitiesFor([
      paymentInput({ amount: "5" }),
      paymentInput({ amount: "5" }),
      paymentInput({ amount: "5" }),
    ]);
    expect(repeated).toEqual(first);
    expect(new Set(first.map((identity) => identity.occurrenceId)).size).toBe(3);
    expect(first[0]?.payloadFingerprint).toBe(first[1]?.payloadFingerprint);
    expect(first[0]?.occurrenceId).not.toBe(first[1]?.occurrenceId);
  });

  it("does not change payload fingerprints when account alias spelling changes but public keys stay the same", () => {
    const manifestWith = (senderAlias: string, recipientAlias: string): unknown => ({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: senderAlias, source: "external", publicKey: PK_B },
        { alias: recipientAlias, source: "external", publicKey: PK_C },
      ],
      payments: [{ from: senderAlias, to: recipientAlias, asset: "native", amount: "5" }],
    });

    const [first] = identitiesForManifest(manifestWith("sender-x", "recipient-y"));
    const [renamed] = identitiesForManifest(manifestWith("sender-renamed", "recipient-renamed"));
    expect(renamed?.payloadFingerprint).toBe(first?.payloadFingerprint);
    expect(renamed).toEqual(first);
  });

  it("does not change payload fingerprints when asset alias spelling changes but the canonical asset stays the same", () => {
    const manifestWith = (
      issuerAlias: string,
      recipientAlias: string,
      assetAlias: string,
    ): unknown => ({
      version: 1,
      network: "testnet",
      accounts: [
        { alias: issuerAlias, source: "external", publicKey: PK_A },
        { alias: recipientAlias, source: "external", publicKey: PK_C },
      ],
      assets: [{ alias: assetAlias, code: "USDC", issuer: issuerAlias }],
      trustlines: [{ account: recipientAlias, asset: assetAlias }],
      payments: [{ from: issuerAlias, to: recipientAlias, asset: assetAlias, amount: "5" }],
    });

    const [first] = identitiesForManifest(manifestWith("mint", "holder", "usd-alias"));
    const [renamed] = identitiesForManifest(
      manifestWith("minter-renamed", "holder-renamed", "usd-coin-renamed"),
    );
    expect(renamed?.payloadFingerprint).toBe(first?.payloadFingerprint);
    expect(renamed).toEqual(first);
  });

  it("keeps intent and occurrence stable when the payload changes so the fingerprint conflict is detected", () => {
    const aliased = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const aliasedChanged = baseIdentity({ amount: "6", paymentAlias: "rent" });
    expect(aliasedChanged.logicalIntentId).toBe(aliased.logicalIntentId);
    expect(aliasedChanged.occurrenceId).toBe(aliased.occurrenceId);
    expect(aliasedChanged.payloadFingerprint).not.toBe(aliased.payloadFingerprint);

    const priorAttempt = makeAttempt(aliased, "success");
    const conflicts = findPaymentIdentityConflicts([priorAttempt], [aliasedChanged]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe("payload_mismatch");
    expect(conflicts[0]?.priorAttemptIds).toEqual([priorAttempt.attemptId]);
    expect(findPaymentIdentityConflicts([priorAttempt], [aliased])).toEqual([]);
  });

  it("detects a payload change in a multi-payment unaliased manifest as a conflict", () => {
    const forward = identitiesFor([paymentInput({ amount: "5" }), paymentInput({ amount: "9" })]);
    const priors = forward.map((identity) => makeAttempt(identity, "success"));
    const changed = identitiesFor([paymentInput({ amount: "6" }), paymentInput({ amount: "9" })]);

    const conflicts = findPaymentIdentityConflicts(priors, changed);
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts.every((conflict) => conflict.kind === "payload_mismatch")).toBe(true);
  });

  it("blocks alias renaming with an unchanged payload as a possible rename bypass", () => {
    const recorded = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const priorAttempt = makeAttempt(recorded, "success");
    const renamed = baseIdentity({ amount: "5", paymentAlias: "rent-renamed" });
    expect(renamed.payloadFingerprint).toBe(recorded.payloadFingerprint);
    expect(renamed.logicalIntentId).not.toBe(recorded.logicalIntentId);

    const conflicts = findPaymentIdentityConflicts([priorAttempt], [renamed]);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.kind).toBe("possible_rename_bypass");
    expect(conflicts[0]?.priorAttemptIds).toEqual([priorAttempt.attemptId]);

    expect(
      evaluateNewPaymentAttempt({
        identity: renamed,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: true,
        currentIdentities: [renamed],
      }),
    ).toEqual({
      allowed: false,
      basis: "possible_identity_rename_bypass",
      blockingAttemptId: priorAttempt.attemptId,
    });
  });

  it("blocks alias rename plus payload change as unmatched prior payment history", () => {
    const recorded = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const priorAttempt = makeAttempt(recorded, "success");
    const renamedChanged = baseIdentity({ amount: "6", paymentAlias: "grant" });

    const unmatched = findUnmatchedPriorPaymentHistory([priorAttempt], [renamedChanged]);
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]?.logicalIntentId).toBe(recorded.logicalIntentId);
    expect(unmatched[0]?.occurrenceId).toBe(recorded.occurrenceId);
    expect(unmatched[0]?.priorAttemptIds).toEqual([priorAttempt.attemptId]);

    // No same-key or same-fingerprint match exists; unmatched history is the signal.
    expect(findPaymentIdentityConflicts([priorAttempt], [renamedChanged])).toEqual([]);

    expect(
      evaluateNewPaymentAttempt({
        identity: renamedChanged,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: true,
        currentIdentities: [renamedChanged],
      }),
    ).toEqual({
      allowed: false,
      basis: "unmatched_prior_payment_history",
      blockingAttemptId: priorAttempt.attemptId,
    });

    // Explicit authorization permits the replacement attempt; the prior record stays.
    expect(
      evaluateNewPaymentAttempt({
        identity: renamedChanged,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: [renamedChanged],
        authorizedUnmatchedPaymentHistories: [{ logicalIntentId: priorAttempt.logicalIntentId, occurrenceId: priorAttempt.occurrenceId }],
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });
  });

  it("blocks a removed historical payment until explicitly authorized", () => {
    const priorAttempt = makeAttempt(
      baseIdentity({ amount: "9", paymentAlias: "grant" }),
      "success",
    );
    const current = [baseIdentity({ amount: "5", paymentAlias: "rent" })];

    const unmatched = findUnmatchedPriorPaymentHistory([priorAttempt], current);
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]?.priorAttemptIds).toEqual([priorAttempt.attemptId]);

    const currentIdentity = current[0] as PaymentIdentity;
    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: true,
        currentIdentities: current,
      }),
    ).toEqual({
      allowed: false,
      basis: "unmatched_prior_payment_history",
      blockingAttemptId: priorAttempt.attemptId,
    });

    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: current,
        authorizedUnmatchedPaymentHistories: [{ logicalIntentId: priorAttempt.logicalIntentId, occurrenceId: priorAttempt.occurrenceId }],
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });
  });

  it("authorizes unmatched history per exact identity, never run-wide", () => {
    const identityA = baseIdentity({ amount: "5", paymentAlias: "alpha" });
    const identityB = baseIdentity({ amount: "9", paymentAlias: "beta" });
    const priorA = makeAttempt(identityA, "success");
    const priorB = makeAttempt(identityB, "success");
    const currentIdentity = baseIdentity({ amount: "7", paymentAlias: "gamma" });
    const attempts = [priorA, priorB];
    const currentIdentities = [currentIdentity];

    const authorizationA = {
      logicalIntentId: identityA.logicalIntentId,
      occurrenceId: identityA.occurrenceId,
    };
    const authorizationB = {
      logicalIntentId: identityB.logicalIntentId,
      occurrenceId: identityB.occurrenceId,
    };
    expect(unmatchedPaymentHistoryAuthorizationKey(authorizationA)).toBe(
      `${identityA.logicalIntentId}:${identityA.occurrenceId}`,
    );

    // Authorizing only A leaves B blocked.
    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts,
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities,
        authorizedUnmatchedPaymentHistories: [authorizationA],
      }),
    ).toEqual({
      allowed: false,
      basis: "unmatched_prior_payment_history",
      blockingAttemptId: priorB.attemptId,
    });

    // Authorizing both A and B permits the replacement attempt.
    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts,
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities,
        authorizedUnmatchedPaymentHistories: [authorizationA, authorizationB],
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });

    // A fabricated authorization key authorizes neither A nor B.
    const fabricated = evaluateNewPaymentAttempt({
      identity: currentIdentity,
      attempts,
      allowPayments: true,
      deliberateReauthorization: false,
      currentIdentities,
      authorizedUnmatchedPaymentHistories: [
        { logicalIntentId: "f".repeat(64), occurrenceId: "e".repeat(64) },
      ],
    });
    expect(fabricated.allowed).toBe(false);
    if (!fabricated.allowed) {
      expect(fabricated.basis).toBe("unmatched_prior_payment_history");
    }
  });

  it("scopes unmatched authorization to one occurrence of a shared logical intent", () => {
    const pair = identitiesFor([
      paymentInput({ amount: "5", paymentAlias: "rent" }),
      paymentInput({ amount: "5", paymentAlias: "rent" }),
    ]);
    const occurrenceZero = pair[0] as PaymentIdentity;
    const occurrenceOne = pair[1] as PaymentIdentity;
    expect(occurrenceZero.logicalIntentId).toBe(occurrenceOne.logicalIntentId);
    expect(occurrenceZero.occurrenceId).not.toBe(occurrenceOne.occurrenceId);

    const priorZero = makeAttempt(occurrenceZero, "success", { txHash: "a".repeat(64) });
    const priorOne = makeAttempt(occurrenceOne, "success", { txHash: "b".repeat(64) });
    const currentIdentity = baseIdentity({ amount: "7", paymentAlias: "gamma" });
    const attempts = [priorZero, priorOne];

    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts,
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: [currentIdentity],
        authorizedUnmatchedPaymentHistories: [
          { logicalIntentId: occurrenceZero.logicalIntentId, occurrenceId: occurrenceZero.occurrenceId },
        ],
      }),
    ).toEqual({
      allowed: false,
      basis: "unmatched_prior_payment_history",
      blockingAttemptId: priorOne.attemptId,
    });

    expect(
      evaluateNewPaymentAttempt({
        identity: currentIdentity,
        attempts,
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: [currentIdentity],
        authorizedUnmatchedPaymentHistories: [
          { logicalIntentId: occurrenceZero.logicalIntentId, occurrenceId: occurrenceZero.occurrenceId },
          { logicalIntentId: occurrenceOne.logicalIntentId, occurrenceId: occurrenceOne.occurrenceId },
        ],
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });
  });

  it("keeps old attempt records unchanged and coexists with an authorized replacement in validated history", () => {
    const recorded = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const priorOld = makeAttempt(recorded, "success");
    const snapshot = structuredClone(priorOld);
    const renamedChanged = baseIdentity({ amount: "6", paymentAlias: "grant" });

    const decision = evaluateNewPaymentAttempt({
      identity: renamedChanged,
      attempts: [priorOld],
      allowPayments: true,
      deliberateReauthorization: false,
      currentIdentities: [renamedChanged],
      authorizedUnmatchedPaymentHistories: [
        { logicalIntentId: recorded.logicalIntentId, occurrenceId: recorded.occurrenceId },
      ],
    });
    expect(decision.allowed).toBe(true);
    expect(priorOld).toEqual(snapshot);

    const replacementAttempt = makeAttempt(renamedChanged, "success", {
      txHash: "c".repeat(64),
    });
    const result = validateAttemptHistory(makeHistory([priorOld, replacementAttempt]), "testnet");
    expect(result.ok).toBe(true);
    if (result.ok) {
      const attemptIds = result.history.attempts.map((attempt) => attempt.attemptId);
      expect(attemptIds).toContain(priorOld.attemptId);
      expect(attemptIds).toContain(replacementAttempt.attemptId);
      expect(result.history.attempts.find((attempt) => attempt.attemptId === priorOld.attemptId)).toEqual(
        snapshot,
      );
    }
    expect(priorOld).toEqual(snapshot);
  });

  it("needs no unmatched-history authorization for a previously represented payment", () => {
    const represented = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const failure = makeAttempt(represented, "terminal_failure");

    expect(
      evaluateNewPaymentAttempt({
        identity: represented,
        attempts: [failure],
        allowPayments: true,
        deliberateReauthorization: true,
      }),
    ).toEqual({ allowed: true, attemptNumber: 2, basis: "terminal_failure_reauthorized" });
  });

  it("allows a genuinely new payment when all prior payment history remains represented", () => {
    const recorded = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const priorAttempt = makeAttempt(recorded, "success");
    const current = identitiesFor([
      paymentInput({ amount: "5", paymentAlias: "rent" }),
      paymentInput({ amount: "9", paymentAlias: "grant" }),
    ]);

    expect(findUnmatchedPriorPaymentHistory([priorAttempt], current)).toEqual([]);

    const grant = current[1] as PaymentIdentity;
    expect(
      evaluateNewPaymentAttempt({
        identity: grant,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: current,
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });
  });

  it("cannot silently change an existing unaliased payment identity by adding another payment", () => {
    const [priorIdentity] = identitiesFor([paymentInput({ amount: "5" })]);
    if (priorIdentity === undefined) {
      throw new Error("Expected a prior payment identity.");
    }
    const priorAttempt = makeAttempt(priorIdentity, "success");
    const currentPair = identitiesFor([
      paymentInput({ amount: "5" }),
      paymentInput({ amount: "9" }),
    ]);
    const currentFive = currentPair.find(
      (identity) => identity.payloadFingerprint === priorIdentity.payloadFingerprint,
    );
    if (currentFive === undefined) {
      throw new Error("Expected the amount-5 payment identity in the enlarged set.");
    }

    const identityChanged =
      currentFive.logicalIntentId !== priorIdentity.logicalIntentId ||
      currentFive.occurrenceId !== priorIdentity.occurrenceId;
    const surfaced =
      findPaymentIdentityConflicts([priorAttempt], currentPair).length +
        findUnmatchedPriorPaymentHistory([priorAttempt], currentPair).length >
      0;
    // Either the identity is preserved, or the change surfaces as a conflict.
    expect(identityChanged && !surfaced).toBe(false);
  });

  it("cannot silently change an existing unaliased payment identity by removing another payment", () => {
    const forward = identitiesFor([paymentInput({ amount: "5" }), paymentInput({ amount: "9" })]);
    const priors = forward.map((identity) => makeAttempt(identity, "success"));
    const forwardFive = forward.find(
      (identity) => identity.payloadFingerprint === identitiesFor([paymentInput({ amount: "5" })])[0]?.payloadFingerprint,
    );
    if (forwardFive === undefined) {
      throw new Error("Expected the amount-5 payment identity in the forward set.");
    }

    const current = identitiesFor([paymentInput({ amount: "5" })]);
    const currentFive = current[0] as PaymentIdentity;
    const identityChanged =
      currentFive.logicalIntentId !== forwardFive.logicalIntentId ||
      currentFive.occurrenceId !== forwardFive.occurrenceId;
    const surfaced =
      findPaymentIdentityConflicts(priors, current).length +
        findUnmatchedPriorPaymentHistory(priors, current).length >
      0;
    expect(identityChanged && !surfaced).toBe(false);

    // The remaining payment is blocked either way: prior success under the same
    // identity, or a conflict/unmatched-history block after a slot shift.
    expect(
      evaluateNewPaymentAttempt({
        identity: currentFive,
        attempts: priors,
        allowPayments: true,
        deliberateReauthorization: true,
        currentIdentities: current,
      }).allowed,
    ).toBe(false);
  });

  it("assigns distinct occurrence ids to payments sharing one alias and keeps them stable under reordering", () => {
    const repeated = identitiesFor([
      paymentInput({ amount: "5", paymentAlias: "rent" }),
      paymentInput({ amount: "5", paymentAlias: "rent" }),
      paymentInput({ amount: "6", paymentAlias: "rent" }),
    ]);
    expect(new Set(repeated.map((identity) => identity.occurrenceId)).size).toBe(3);
    expect(repeated[0]?.payloadFingerprint).toBe(repeated[1]?.payloadFingerprint);
    expect(repeated[2]?.payloadFingerprint).not.toBe(repeated[0]?.payloadFingerprint);

    const reordered = identitiesFor([
      paymentInput({ amount: "6", paymentAlias: "rent" }),
      paymentInput({ amount: "5", paymentAlias: "rent" }),
      paymentInput({ amount: "5", paymentAlias: "rent" }),
    ]);
    const fingerprintOf = (identity: PaymentIdentity): string =>
      `${identity.logicalIntentId}:${identity.occurrenceId}:${identity.payloadFingerprint}`;
    expect(reordered.map(fingerprintOf).sort()).toEqual(repeated.map(fingerprintOf).sort());
  });

  it("does not flag a genuinely new identical payment added beside the recorded one", () => {
    const [firstIdentity] = identitiesFor([paymentInput({ amount: "5" })]);
    const priorAttempt = makeAttempt(firstIdentity as PaymentIdentity, "success");
    const current = identitiesFor([paymentInput({ amount: "5" }), paymentInput({ amount: "5" })]);

    expect(findPaymentIdentityConflicts([priorAttempt], current)).toEqual([]);

    const second = current[1] as PaymentIdentity;
    expect(
      evaluateNewPaymentAttempt({
        identity: second,
        attempts: [priorAttempt],
        allowPayments: true,
        deliberateReauthorization: false,
        currentIdentities: current,
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });
  });

  it("derives aliased intent ids deterministically", () => {
    expect(deriveAliasedPaymentLogicalIntentId("testnet", "rent")).toBe(
      deriveAliasedPaymentLogicalIntentId("testnet", "rent"),
    );
    expect(deriveAliasedPaymentLogicalIntentId("testnet", "rent")).not.toBe(
      deriveAliasedPaymentLogicalIntentId("testnet", "rent-v2"),
    );
    expect(deriveAliasedPaymentLogicalIntentId("testnet", "rent")).not.toBe(
      deriveAliasedPaymentLogicalIntentId("futurenet", "rent"),
    );
    expect(() => {
      identitiesFor([paymentInput(), paymentInput({ network: "futurenet" })]);
    }).toThrow(ExecutorContractError);
  });
});

describe("attempt stage policy (ADR-0007 D6.2)", () => {
  it("blocks every stage except proven terminal failure and only treats three stages as unresolved", () => {
    expect(isBlockingAttemptStage("intent_recorded")).toBe(true);
    expect(isBlockingAttemptStage("pending")).toBe(true);
    expect(isBlockingAttemptStage("ambiguous")).toBe(true);
    expect(isBlockingAttemptStage("success")).toBe(true);
    expect(isBlockingAttemptStage("terminal_failure")).toBe(false);

    expect(isUnresolvedAttemptStage("intent_recorded")).toBe(true);
    expect(isUnresolvedAttemptStage("pending")).toBe(true);
    expect(isUnresolvedAttemptStage("ambiguous")).toBe(true);
    expect(isUnresolvedAttemptStage("success")).toBe(false);
    expect(isUnresolvedAttemptStage("terminal_failure")).toBe(false);
  });
});

describe("attempt transitions", () => {
  it("allows forward evidence-only transitions", () => {
    const identity = baseIdentity();
    const intent = makeAttempt(identity, "intent_recorded");

    const pending = transitionAttempt(intent, {
      stage: "pending",
      outcome: "pending",
      sendStatus: "PENDING",
      pollAttempts: 0,
      updatedAt: "2026-12-07T00:00:10.000Z",
    });
    expect(pending.ok).toBe(true);
    if (!pending.ok) return;

    const success = transitionAttempt(pending.attempt, {
      stage: "success",
      outcome: "success",
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 42,
      pollAttempts: 1,
      updatedAt: "2026-12-07T00:00:11.000Z",
    });
    expect(success.ok).toBe(true);
    if (success.ok) {
      expect(success.attempt.stage).toBe("success");
      expect(success.attempt.ledger).toBe(42);
      expect(success.attempt.sendStatus).toBe("PENDING");
    }

    const recovery = transitionAttempt(intent, {
      stage: "success",
      outcome: "success",
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      pollAttempts: 1,
      updatedAt: "2026-12-07T00:00:12.000Z",
    });
    expect(recovery.ok).toBe(true);
  });

  it("allows poll-progress self transitions while pending or ambiguous", () => {
    const identity = baseIdentity();
    const pending = makeAttempt(identity, "pending");

    const stillPending = transitionAttempt(pending, {
      stage: "pending",
      outcome: "pending",
      sendStatus: "PENDING",
      getStatus: "NOT_FOUND",
      pollAttempts: 2,
      latestLedger: 55,
      updatedAt: "2026-12-07T00:00:15.000Z",
    });
    expect(stillPending.ok).toBe(true);

    const ambiguous = makeAttempt(identity, "ambiguous");
    const stillAmbiguous = transitionAttempt(ambiguous, {
      stage: "ambiguous",
      outcome: "unknown",
      getStatus: "NOT_FOUND",
      pollAttempts: 3,
      updatedAt: "2026-12-07T00:00:16.000Z",
    });
    expect(stillAmbiguous.ok).toBe(true);
  });

  it("replaces observation fields wholesale for snapshot transitions and preserves them otherwise", () => {
    const identity = baseIdentity();
    const ambiguous = makeAttempt(identity, "ambiguous", {
      getStatus: "FAILED",
      resultCode: "txSuccess",
      latestLedger: 55,
      pollAttempts: 3,
    });

    // Legacy (submit-path) semantics: omitted fields are preserved.
    const preserved = transitionAttempt(ambiguous, {
      stage: "ambiguous",
      outcome: "unknown",
      pollAttempts: 4,
      updatedAt: "2026-12-07T00:00:20.000Z",
    });
    expect(preserved.ok).toBe(true);
    if (preserved.ok) {
      expect(preserved.attempt.getStatus).toBe("FAILED");
      expect(preserved.attempt.resultCode).toBe("txSuccess");
      expect(preserved.attempt.latestLedger).toBe(55);
    }

    // Snapshot semantics: omitted observation fields clear instead of carrying over.
    const cleared = transitionAttempt(ambiguous, {
      stage: "ambiguous",
      outcome: "unknown",
      pollAttempts: 4,
      updatedAt: "2026-12-07T00:00:20.000Z",
      observationSnapshot: true,
    });
    expect(cleared.ok).toBe(true);
    if (cleared.ok) {
      expect(cleared.attempt.getStatus).toBeUndefined();
      expect(cleared.attempt.resultCode).toBeUndefined();
      expect(cleared.attempt.latestLedger).toBeUndefined();
      expect(cleared.attempt.ledger).toBeUndefined();
    }

    // Snapshot replacement applies fields the new observation actually carries.
    const replaced = transitionAttempt(ambiguous, {
      stage: "ambiguous",
      outcome: "unknown",
      getStatus: "SUCCESS",
      latestLedger: 56,
      pollAttempts: 4,
      updatedAt: "2026-12-07T00:00:20.000Z",
      observationSnapshot: true,
    });
    expect(replaced.ok).toBe(true);
    if (replaced.ok) {
      expect(replaced.attempt.getStatus).toBe("SUCCESS");
      expect(replaced.attempt.resultCode).toBeUndefined();
      expect(replaced.attempt.latestLedger).toBe(56);
    }

    // sendStatus is submit-path evidence: a snapshot never clears it.
    const pending = makeAttempt(identity, "pending");
    const demoted = transitionAttempt(pending, {
      stage: "ambiguous",
      outcome: "unknown",
      pollAttempts: 2,
      updatedAt: "2026-12-07T00:00:21.000Z",
      observationSnapshot: true,
    });
    expect(demoted.ok).toBe(true);
    if (demoted.ok) {
      expect(demoted.attempt.sendStatus).toBe("PENDING");
    }
  });

  it("allows positive terminal_failure transitions with sufficient evidence", () => {
    const identity = baseIdentity();
    const sources = [
      makeAttempt(identity, "intent_recorded"),
      makeAttempt(identity, "pending"),
      makeAttempt(identity, "ambiguous"),
    ];
    for (const [index, source] of sources.entries()) {
      const failed = transitionAttempt(source, {
        stage: "terminal_failure",
        outcome: "failed",
        getStatus: "FAILED",
        resultCode: "txBadSeq",
        ledger: 42,
        pollAttempts: index + 2,
        updatedAt: "2026-12-07T00:00:30.000Z",
        observationSnapshot: true,
      });
      expect(failed.ok).toBe(true);
      if (failed.ok) {
        expect(failed.attempt.stage).toBe("terminal_failure");
        expect(failed.attempt.resultCode).toBe("txBadSeq");
      }
    }
  });

  it("rejects ambiguous records carrying agreeing terminal evidence", () => {
    const identity = baseIdentity();
    const ambiguous = makeAttempt(identity, "ambiguous");

    // SUCCESS + txSuccess is agreeing terminal-success evidence; an
    // ambiguous record must never carry it assembled from observations.
    expect(
      transitionCodes(
        transitionAttempt(ambiguous, {
          stage: "ambiguous",
          outcome: "unknown",
          getStatus: "SUCCESS",
          resultCode: "txSuccess",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
          observationSnapshot: true,
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");

    // FAILED + a non-success result code is agreeing terminal-failure evidence.
    expect(
      transitionCodes(
        transitionAttempt(ambiguous, {
          stage: "ambiguous",
          outcome: "unknown",
          getStatus: "FAILED",
          resultCode: "txBadSeq",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
          observationSnapshot: true,
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");

    // The same incoherence is rejected in persisted history validation.
    const incoherent = makeAttempt(identity, "ambiguous", {
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
    });
    expect(
      issueCodes(validateAttemptHistory(makeHistory([incoherent]), "testnet")),
    ).toContain("INVALID_STAGE_EVIDENCE");

    // A single contradictory observation remains recordable as ambiguity:
    // the RPC status and result code disagree, so neither is trusted.
    const contradictory = transitionAttempt(ambiguous, {
      stage: "ambiguous",
      outcome: "unknown",
      getStatus: "FAILED",
      resultCode: "txSuccess",
      pollAttempts: 2,
      updatedAt: "2026-12-07T00:00:30.000Z",
      observationSnapshot: true,
    });
    expect(contradictory.ok).toBe(true);
  });

  it("keeps every observation-generated record acceptable to validateAttemptHistory", () => {
    const identity = baseIdentity();
    const intent = makeAttempt(identity, "intent_recorded");

    const ambiguous = transitionAttempt(intent, {
      stage: "ambiguous",
      outcome: "unknown",
      getStatus: "FAILED",
      resultCode: "txSuccess",
      pollAttempts: 1,
      updatedAt: "2026-12-07T00:00:10.000Z",
      observationSnapshot: true,
    });
    expect(ambiguous.ok).toBe(true);
    if (!ambiguous.ok) return;
    expect(validateAttemptHistory(makeHistory([ambiguous.attempt]), "testnet").ok).toBe(true);

    const stillAmbiguous = transitionAttempt(ambiguous.attempt, {
      stage: "ambiguous",
      outcome: "unknown",
      getStatus: "SUCCESS",
      pollAttempts: 2,
      updatedAt: "2026-12-07T00:00:11.000Z",
      observationSnapshot: true,
    });
    expect(stillAmbiguous.ok).toBe(true);
    if (!stillAmbiguous.ok) return;
    expect(stillAmbiguous.attempt.resultCode).toBeUndefined();
    expect(validateAttemptHistory(makeHistory([stillAmbiguous.attempt]), "testnet").ok).toBe(true);

    const success = transitionAttempt(stillAmbiguous.attempt, {
      stage: "success",
      outcome: "success",
      getStatus: "SUCCESS",
      resultCode: "txSuccess",
      ledger: 42,
      pollAttempts: 3,
      updatedAt: "2026-12-07T00:00:12.000Z",
      observationSnapshot: true,
    });
    expect(success.ok).toBe(true);
    if (!success.ok) return;
    expect(validateAttemptHistory(makeHistory([success.attempt]), "testnet").ok).toBe(true);
  });

  it("never treats local state alone as success: terminal RPC evidence is required", () => {
    const identity = baseIdentity();
    const pending = makeAttempt(identity, "pending");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "success",
          outcome: "success",
          resultCode: "txSuccess",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "success",
          outcome: "success",
          getStatus: "NOT_FOUND",
          resultCode: "txSuccess",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "terminal_failure",
          outcome: "failed",
          getStatus: "SUCCESS",
          resultCode: "txFailed",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");
  });

  it("rejects malformed transition timestamps with the same rules as persisted history", () => {
    const identity = baseIdentity();
    const pending = makeAttempt(identity, "pending");

    for (const updatedAt of [
      "2026-12-07",
      "not-a-date",
      "2026-13-40T99:99:99.000Z",
      "2026-12-07T00:00:30+01:00",
    ]) {
      expect(
        transitionCodes(
          transitionAttempt(pending, {
            stage: "ambiguous",
            outcome: "unknown",
            getStatus: "NOT_FOUND",
            pollAttempts: 2,
            updatedAt,
          }),
        ),
      ).toContain("INVALID_STAGE_EVIDENCE");
    }

    // Persisted history validation enforces the identical timestamp format.
    expect(
      issueCodes(
        validateAttemptHistory(
          makeHistory([{ ...pending, updatedAt: "2026-12-07" }]),
          "testnet",
        ),
      ),
    ).toContain("INVALID_ATTEMPT_RECORD");
  });

  it("rejects regressions and terminal-stage rewrites", () => {
    const identity = baseIdentity();
    const success = makeAttempt(identity, "success");
    const failure = makeAttempt(identity, "terminal_failure", { attemptNumber: 2 });
    const ambiguous = makeAttempt(identity, "ambiguous");
    const pending = makeAttempt(identity, "pending");

    expect(
      transitionCodes(
        transitionAttempt(success, {
          stage: "pending",
          outcome: "pending",
          sendStatus: "PENDING",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:20.000Z",
        }),
      ),
    ).toContain("TERMINAL_STAGE_IMMUTABLE");

    expect(
      transitionCodes(
        transitionAttempt(failure, {
          stage: "pending",
          outcome: "pending",
          sendStatus: "PENDING",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:20.000Z",
        }),
      ),
    ).toContain("TERMINAL_STAGE_IMMUTABLE");

    expect(
      transitionCodes(
        transitionAttempt(ambiguous, {
          stage: "pending",
          outcome: "pending",
          sendStatus: "PENDING",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:20.000Z",
        }),
      ),
    ).toContain("STAGE_REGRESSION");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "intent_recorded",
          pollAttempts: 1,
          updatedAt: "2026-12-07T00:00:20.000Z",
        }),
      ),
    ).toContain("STAGE_REGRESSION");
  });

  it("rejects decreasing poll counts, time regression, send-status changes, and incoherent stage evidence", () => {
    const identity = baseIdentity();
    const pending = makeAttempt(identity, "pending");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "ambiguous",
          outcome: "unknown",
          getStatus: "NOT_FOUND",
          pollAttempts: 0,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("POLL_ATTEMPTS_DECREASED");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "ambiguous",
          outcome: "unknown",
          getStatus: "NOT_FOUND",
          pollAttempts: 2,
          updatedAt: "2026-12-06T23:59:59.000Z",
        }),
      ),
    ).toContain("UPDATED_AT_REGRESSION");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "ambiguous",
          outcome: "unknown",
          sendStatus: "ERROR",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("SEND_STATUS_CHANGED");

    expect(
      transitionCodes(
        transitionAttempt(pending, {
          stage: "success",
          outcome: "success",
          pollAttempts: 2,
          updatedAt: "2026-12-07T00:00:30.000Z",
        }),
      ),
    ).toContain("INVALID_STAGE_EVIDENCE");
  });
});

describe("new payment attempt policy (ADR-0007 D6.3)", () => {
  it("allows a first attempt only with payment opt-in", () => {
    const identity = baseIdentity();
    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [],
        allowPayments: true,
        deliberateReauthorization: false,
      }),
    ).toEqual({ allowed: true, attemptNumber: 1, basis: "first_attempt" });

    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [],
        allowPayments: false,
        deliberateReauthorization: false,
      }),
    ).toEqual({ allowed: false, basis: "payment_opt_in_required" });
  });

  it("blocks unresolved and successful prior attempts", () => {
    const identity = baseIdentity();
    const ambiguous = makeAttempt(identity, "ambiguous");
    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [ambiguous],
        allowPayments: true,
        deliberateReauthorization: true,
      }),
    ).toEqual({
      allowed: false,
      basis: "prior_attempt_unresolved",
      blockingAttemptId: ambiguous.attemptId,
    });

    const success = makeAttempt(identity, "success");
    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [success],
        allowPayments: true,
        deliberateReauthorization: true,
      }),
    ).toEqual({
      allowed: false,
      basis: "prior_attempt_succeeded",
      blockingAttemptId: success.attemptId,
    });
  });

  it("permits a new attempt after terminal failure only with opt-in and deliberate re-authorization", () => {
    const identity = baseIdentity();
    const failure = makeAttempt(identity, "terminal_failure");

    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [failure],
        allowPayments: false,
        deliberateReauthorization: true,
      }).allowed,
    ).toBe(false);

    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [failure],
        allowPayments: true,
        deliberateReauthorization: false,
      }),
    ).toEqual({
      allowed: false,
      basis: "terminal_failure_requires_deliberate_reauthorization",
      blockingAttemptId: failure.attemptId,
    });

    expect(
      evaluateNewPaymentAttempt({
        identity,
        attempts: [failure],
        allowPayments: true,
        deliberateReauthorization: true,
      }),
    ).toEqual({
      allowed: true,
      attemptNumber: 2,
      basis: "terminal_failure_reauthorized",
    });
  });

  it("never lets a payload change bypass history, even with re-authorization", () => {
    const recorded = baseIdentity({ amount: "5" });
    const failure = makeAttempt(recorded, "terminal_failure");
    const changed = baseIdentity({ amount: "6" });

    expect(
      evaluateNewPaymentAttempt({
        identity: changed,
        attempts: [failure],
        allowPayments: true,
        deliberateReauthorization: true,
      }),
    ).toEqual({
      allowed: false,
      basis: "payload_fingerprint_conflict",
      blockingAttemptId: failure.attemptId,
    });
  });
});

describe("attempt history validation", () => {
  it("accepts a coherent history and canonicalizes attempt order", () => {
    const identityPair = identitiesFor([paymentInput(), paymentInput({ amount: "9" })]);
    const identity = identityPair[0];
    const identityTwo = identityPair[1];
    if (identity === undefined || identityTwo === undefined) {
      throw new Error("Expected two payment identities.");
    }
    const attemptOne = makeAttempt(identity, "success", { attemptNumber: 1 });
    const attemptTwo = makeAttempt(identityTwo, "ambiguous", { attemptNumber: 1 });

    const result = validateAttemptHistory(makeHistory([attemptTwo, attemptOne]), "testnet");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.history.network).toBe("testnet");
      expect(result.history.attempts.map((attempt) => attempt.attemptId)).toEqual(
        [attemptOne.attemptId, attemptTwo.attemptId].sort(),
      );
    }
  });

  it("rejects wrong versions, networks, and passphrases", () => {
    const valid = makeHistory([]);
    expect(issueCodes(validateAttemptHistory({ ...valid, version: 2 }, "testnet"))).toContain(
      "UNSUPPORTED_HISTORY_VERSION",
    );
    expect(issueCodes(validateAttemptHistory(valid, "futurenet"))).toContain("NETWORK_MISMATCH");
    expect(
      issueCodes(
        validateAttemptHistory(
          { ...valid, networkPassphrase: getExpectedPassphrase("futurenet") },
          "testnet",
        ),
      ),
    ).toContain("NETWORK_PASSPHRASE_MISMATCH");
  });

  it("rejects duplicate attempts, mismatched ids and hashes, and bad numbering", () => {
    const identity = baseIdentity();
    const success = makeAttempt(identity, "success");
    expect(issueCodes(validateAttemptHistory(makeHistory([success, success]), "testnet"))).toEqual(
      expect.arrayContaining(["DUPLICATE_ATTEMPT_ID", "DUPLICATE_TX_HASH"]),
    );

    const wrongId = { ...success, attemptId: `${success.attemptId}x` };
    expect(issueCodes(validateAttemptHistory(makeHistory([wrongId]), "testnet"))).toContain(
      "INVALID_ATTEMPT_ID",
    );

    const gap = makeAttempt(identity, "terminal_failure", {
      attemptNumber: 3,
      txHash: "b".repeat(64),
    });
    expect(issueCodes(validateAttemptHistory(makeHistory([gap]), "testnet"))).toContain(
      "INVALID_ATTEMPT_NUMBERING",
    );
  });

  it("rejects a later attempt after a non-terminal prior attempt", () => {
    const identity = baseIdentity();
    const pending = makeAttempt(identity, "pending", { attemptNumber: 1 });
    const success = makeAttempt(identity, "success", { attemptNumber: 2 });
    expect(
      issueCodes(validateAttemptHistory(makeHistory([pending, success]), "testnet")),
    ).toContain("ATTEMPT_AFTER_NON_TERMINAL_FAILURE");
  });

  it("rejects inconsistent fingerprints within one recorded identity", () => {
    const identity = baseIdentity({ amount: "5" });
    const changed = baseIdentity({ amount: "6" });
    const failure = makeAttempt(identity, "terminal_failure", { attemptNumber: 1 });
    const second = makeAttempt(changed, "success", { attemptNumber: 2 });
    expect(
      issueCodes(validateAttemptHistory(makeHistory([failure, second]), "testnet")),
    ).toContain("INCONSISTENT_IDENTITY_FINGERPRINT");
  });

  it("rejects incoherent stage evidence", () => {
    const identity = baseIdentity();
    const badSuccess = {
      ...makeAttempt(identity, "success"),
      outcome: "failed" as const,
    };
    expect(issueCodes(validateAttemptHistory(makeHistory([badSuccess]), "testnet"))).toContain(
      "INVALID_STAGE_EVIDENCE",
    );
  });

  it("rejects unknown evidence fields and timestamps that move backwards", () => {
    const identity = baseIdentity();
    const attempt = makeAttempt(identity, "success");

    expect(
      issueCodes(
        validateAttemptHistory(
          { ...makeHistory([attempt]), unexpectedTopLevel: true },
          "testnet",
        ),
      ),
    ).toContain("INVALID_HISTORY_SHAPE");

    const withUnknownField = { ...attempt, unexpectedField: "value" };
    expect(
      issueCodes(validateAttemptHistory(makeHistory([withUnknownField]), "testnet")),
    ).toContain("INVALID_ATTEMPT_RECORD");

    const paymentDetails = attempt.payment as NonNullable<TransactionAttemptEvidence["payment"]>;
    const withUnknownPaymentField = {
      ...attempt,
      payment: { ...paymentDetails, memo: "x" },
    };
    expect(
      issueCodes(validateAttemptHistory(makeHistory([withUnknownPaymentField]), "testnet")),
    ).toContain("INVALID_ATTEMPT_RECORD");

    expect(
      issueCodes(
        validateAttemptHistory(
          makeHistory([{ ...attempt, updatedAt: "2026-12-06T23:59:59.000Z" }]),
          "testnet",
        ),
      ),
    ).toContain("INVALID_ATTEMPT_RECORD");
  });

  it("fails closed on forbidden XDR or secret material", () => {
    const identity = baseIdentity();
    const attempt = makeAttempt(identity, "success");
    const withXdr = { ...attempt, signedTransactionXdr: "AAAA" };
    expect(issueCodes(validateAttemptHistory(makeHistory([withXdr]), "testnet"))).toContain(
      "FORBIDDEN_EVIDENCE_MATERIAL",
    );

    const withSecret = { ...attempt, note: TEST_ONLY_SECRET_SHAPED_CANARY };
    expect(issueCodes(validateAttemptHistory(makeHistory([withSecret]), "testnet"))).toContain(
      "FORBIDDEN_EVIDENCE_MATERIAL",
    );

    expect(findForbiddenEvidenceMaterial(attempt)).toEqual([]);
    expect(findForbiddenEvidenceMaterial(withXdr)).toContain("signedTransactionXdr");
    expect(findForbiddenEvidenceMaterial(withSecret)).toContain("note");

    expect(() => {
      assertEvidenceRecordSafe(attempt);
    }).not.toThrow();
    try {
      assertEvidenceRecordSafe(withXdr);
      expect.unreachable("forbidden material must throw");
    } catch (error) {
      expect(error).toBeInstanceOf(ExecutorContractError);
      expect((error as ExecutorContractError).code).toBe("FORBIDDEN_EVIDENCE_MATERIAL");
    }
  });
});

// ---------------------------------------------------------------------------
// Wave scheduling
// ---------------------------------------------------------------------------

function buildSchedulerPlan(): ExecutionPlan {
  return validateAndBuildExecutionPlan({
    version: 1,
    network: "testnet",
    accounts: [
      { alias: "alice", source: "external", publicKey: PK_A },
      {
        alias: "bob",
        source: "external",
        publicKey: PK_B,
        funding: { method: "createAccount", from: "alice", startingBalance: "10" },
      },
      {
        alias: "carol",
        source: "external",
        publicKey: PK_C,
        options: { homeDomain: "reseed.local" },
      },
    ],
    assets: [{ alias: "usdc", code: "USDC", issuer: "alice" }],
    trustlines: [{ account: "bob", asset: "usdc" }],
    sacs: [{ asset: "native", source: "alice" }],
    payments: [{ from: "bob", to: "carol", asset: "native", amount: "5" }],
  });
}

function getStep(plan: ExecutionPlan, stepId: string): ExecutionPlanStep {
  const step = plan.stepById[stepId];
  if (step === undefined) {
    throw new Error(`Test plan is missing step "${stepId}".`);
  }
  return step;
}

function reconciledView(
  step: ExecutionPlanStep,
  status: ReconciledPlanStep["status"],
  actionKind: ReconciledPlanStep["action"]["kind"],
): ReconciledPlanStep {
  return {
    step,
    status,
    action: {
      kind: actionKind,
      stepId: step.id,
      stepKind: step.kind,
      path: step.path,
      description: "test action",
    },
    reasons: status === "unknown" ? ["incomplete observation"] : [],
  };
}

function allPresent(plan: ExecutionPlan): ReconciledPlanStep[] {
  return plan.steps.map((step) =>
    step.kind === "payment"
      ? reconciledView(step, "unknown", "none")
      : reconciledView(step, "present", "none"),
  );
}

function paymentIdentityForPlan(): PaymentIdentity {
  return baseIdentity();
}

function flattenWaves(waves: readonly ExecutorWave[]): string[] {
  return waves.flatMap((wave) => [...wave.stepIds]);
}

function decisionsById(decisions: readonly ExecutorStepDecision[]): Map<string, ExecutorStepDecision> {
  return new Map(decisions.map((decision) => [decision.stepId, decision]));
}

describe("deterministic wave scheduling", () => {
  it("blocks offer actions until attempt-history scheduling is available", () => {
    const plan = validateAndBuildExecutionPlan({
      version: 2, network: "testnet",
      seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
      accounts: [{ alias: "seller", source: "derived" }, { alias: "issuer", source: "derived" }],
      assets: [{ alias: "usd", code: "USD", issuer: "issuer" }],
      trustlines: [{ account: "seller", asset: "usd" }],
      offers: [{ alias: "sale", type: "manageSellOffer", seller: "seller", selling: "native",
        buying: "usd", amount: "1", price: { numerator: "2", denominator: "1" }, offerId: "0" }],
    });
    const steps = allPresent(plan).map((item) => item.step.kind === "offer"
      ? reconciledView(item.step, "missing", "offer")
      : item);
    const result = scheduleExecutionWaves({
      plan, reconciliation: { network: plan.network, steps },
      policy: { allowPayments: true, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(result.preflight).toBe("abort");
    expect(result.decisions.find((decision) => decision.stepKind === "offer")).toMatchObject({
      disposition: "blocked", blockReason: "EXECUTOR_UNACTIONABLE_RESOURCE",
    });
    const authorized = scheduleExecutionWaves({
      plan, reconciliation: { network: plan.network, steps },
      authorizedOfferSteps: new Set(["offer:sale"]),
      policy: { allowPayments: true, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(authorized.decisions.find((decision) => decision.stepKind === "offer")?.disposition).toBe("execute");
    const noOptIn = scheduleExecutionWaves({
      plan, reconciliation: { network: plan.network, steps },
      authorizedOfferSteps: new Set(["offer:sale"]),
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(noOptIn.decisions.find((decision) => decision.stepKind === "offer")?.disposition).toBe("blocked");
  });

  it("is deterministic, skips present and derived resources, and keeps plan order within a wave", () => {
    const plan = buildSchedulerPlan();
    const reconciliationSteps = allPresent(plan).map((reconciled) => {
      switch (reconciled.step.id) {
        case "account:alice":
          return reconciledView(reconciled.step, "missing", "fund");
        case "account:bob":
          return reconciledView(reconciled.step, "missing", "create");
        case "account-options:carol":
          return reconciledView(reconciled.step, "drifted", "update");
        case "trustline:0":
          return reconciledView(reconciled.step, "missing", "establishTrustline");
        case "sac:0":
          return reconciledView(reconciled.step, "missing", "deploySac");
        default:
          return reconciled;
      }
    });

    const input = {
      plan,
      reconciliation: { network: plan.network, steps: reconciliationSteps },
      paymentIdentities: new Map([["payment:0", paymentIdentityForPlan()]]),
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    } as const;

    const first = scheduleExecutionWaves(input);
    const second = scheduleExecutionWaves(input);
    expect(second).toEqual(first);
    expect(first.preflight).toBe("proceed");

    expect(first.waves.map((wave) => wave.wave)).toEqual([0, 1, 2]);
    const flattened = flattenWaves(first.waves);
    expect(flattened).toEqual([
      "account:alice",
      "account:bob",
      "account-options:carol",
      "sac:0",
      "trustline:0",
    ]);

    const planOrder = new Map(plan.steps.map((step, index) => [step.id, index]));
    for (const wave of first.waves) {
      const indexes = wave.stepIds.map((id) => planOrder.get(id) ?? -1);
      expect(indexes).toEqual([...indexes].sort((a, b) => a - b));
      for (const id of wave.stepIds) {
        expect(plan.stepById[id]?.wave).toBe(wave.wave);
      }
    }

    const decisions = decisionsById(first.decisions);
    expect(decisions.get("asset:usdc")?.disposition).toBe("skip_derived");
    expect(decisions.get("payment:0")?.disposition).toBe("blocked");
    expect(decisions.get("payment:0")?.blockReason).toBe("EXECUTOR_PAYMENT_OPT_IN_REQUIRED");
  });

  it("aborts before mutation when a required non-payment resource is unknown", () => {
    const plan = buildSchedulerPlan();
    const steps = allPresent(plan).map((reconciled) =>
      reconciled.step.id === "trustline:0"
        ? reconciledView(reconciled.step, "unknown", "none")
        : reconciled,
    );

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps },
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_UNKNOWN_REQUIRED_RESOURCE",
    );
    expect(
      result.diagnostics.find((diagnostic) => diagnostic.code === "EXECUTOR_UNKNOWN_REQUIRED_RESOURCE")
        ?.blocksRun,
    ).toBe(true);
  });

  it("aborts on missing or drifted resources with no executable action", () => {
    const plan = buildSchedulerPlan();
    const steps = allPresent(plan).map((reconciled) =>
      reconciled.step.id === "account:carol"
        ? reconciledView(reconciled.step, "missing", "none")
        : reconciled,
    );

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps },
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_UNACTIONABLE_RESOURCE",
    );
  });

  it("does not treat an inherently unknown payment as a required unknown resource", () => {
    const plan = buildSchedulerPlan();
    const identity = paymentIdentityForPlan();

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", identity]]),
      policy: { allowPayments: true, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("proceed");
    expect(flattenWaves(result.waves)).toEqual(["payment:0"]);
    expect(result.waves[0]?.wave).toBe(getStep(plan, "payment:0").wave);
    expect(decisionsById(result.decisions).get("payment:0")?.paymentIdentity).toEqual(identity);
  });

  it("blocks payment without opt-in while still scheduling independent non-payment work", () => {
    const plan = buildSchedulerPlan();
    const steps = allPresent(plan).map((reconciled) =>
      reconciled.step.id === "account:alice"
        ? reconciledView(reconciled.step, "missing", "fund")
        : reconciled,
    );

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps },
      paymentIdentities: new Map([["payment:0", paymentIdentityForPlan()]]),
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("proceed");
    expect(flattenWaves(result.waves)).toEqual(["account:alice"]);
    expect(decisionsById(result.decisions).get("payment:0")?.disposition).toBe("blocked");
  });

  it("aborts when a prior attempt is unresolved, regardless of resource state", () => {
    const plan = buildSchedulerPlan();
    const ambiguous = makeAttempt(paymentIdentityForPlan(), "ambiguous");

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", paymentIdentityForPlan()]]),
      attempts: [ambiguous],
      policy: { allowPayments: true, deliberatePaymentReauthorization: true, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_PRIOR_ATTEMPT_UNRESOLVED",
    );
  });

  it("aborts on a recorded payment identity conflict even with re-authorization", () => {
    const plan = buildSchedulerPlan();
    const recorded = baseIdentity({ amount: "5" });
    const success = makeAttempt(recorded, "success");

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", baseIdentity({ amount: "6" })]]),
      attempts: [success],
      policy: { allowPayments: true, deliberatePaymentReauthorization: true, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    const conflict = result.diagnostics.find(
      (diagnostic) => diagnostic.code === "EXECUTOR_PAYMENT_IDENTITY_CONFLICT",
    );
    expect(conflict?.blocksRun).toBe(true);
  });

  it("blocks a payment with prior success but does not abort non-payment work", () => {
    const plan = buildSchedulerPlan();
    const identity = paymentIdentityForPlan();
    const success = makeAttempt(identity, "success");

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", identity]]),
      attempts: [success],
      policy: { allowPayments: true, deliberatePaymentReauthorization: true, authorizedUnmatchedPaymentHistories: [] },
    });

    expect(result.preflight).toBe("proceed");
    expect(result.waves).toEqual([]);
    expect(decisionsById(result.decisions).get("payment:0")?.blockReason).toBe(
      "EXECUTOR_PAYMENT_ATTEMPT_BLOCKING",
    );
  });

  it("requires deliberate re-authorization after terminal failure", () => {
    const plan = buildSchedulerPlan();
    const identity = paymentIdentityForPlan();
    const failure = makeAttempt(identity, "terminal_failure");

    const notAuthorized = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", identity]]),
      attempts: [failure],
      policy: { allowPayments: true, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(notAuthorized.preflight).toBe("proceed");
    expect(flattenWaves(notAuthorized.waves)).toEqual([]);
    expect(decisionsById(notAuthorized.decisions).get("payment:0")?.blockReason).toBe(
      "EXECUTOR_PAYMENT_REAUTHORIZATION_REQUIRED",
    );

    const authorized = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", identity]]),
      attempts: [failure],
      policy: { allowPayments: true, deliberatePaymentReauthorization: true, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(authorized.preflight).toBe("proceed");
    expect(flattenWaves(authorized.waves)).toEqual(["payment:0"]);
  });

  it("aborts when a payment step has no three-part identity", () => {
    const plan = buildSchedulerPlan();

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: false,
        authorizedUnmatchedPaymentHistories: [],
      },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    const diagnostic = result.diagnostics.find(
      (item) => item.code === "EXECUTOR_PAYMENT_IDENTITY_REQUIRED",
    );
    expect(diagnostic?.blocksRun).toBe(true);
    expect(decisionsById(result.decisions).get("payment:0")?.blockReason).toBe(
      "EXECUTOR_PAYMENT_IDENTITY_REQUIRED",
    );
  });

  it("aborts the whole run when a payment alias was renamed with an unchanged payload", () => {
    const plan = buildSchedulerPlan();
    const recorded = baseIdentity({ amount: "5", paymentAlias: "rent" });
    const priorAttempt = makeAttempt(recorded, "success");
    const renamed = baseIdentity({ amount: "5", paymentAlias: "rent-renamed" });

    const result = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", renamed]]),
      attempts: [priorAttempt],
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: true,
        authorizedUnmatchedPaymentHistories: [],
      },
    });

    expect(result.preflight).toBe("abort");
    expect(result.waves).toEqual([]);
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_PAYMENT_IDENTITY_CONFLICT",
    );
  });

  it("aborts on unmatched prior payment history unless explicitly authorized", () => {
    const plan = buildSchedulerPlan();
    const priorAttempt = makeAttempt(
      baseIdentity({ amount: "9", paymentAlias: "grant" }),
      "success",
    );
    const currentIdentity = baseIdentity({ amount: "5", paymentAlias: "rent" });

    const unauthorized = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", currentIdentity]]),
      attempts: [priorAttempt],
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: false,
        authorizedUnmatchedPaymentHistories: [],
      },
    });
    expect(unauthorized.preflight).toBe("abort");
    expect(unauthorized.waves).toEqual([]);
    expect(unauthorized.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_UNMATCHED_PAYMENT_HISTORY",
    );

    const authorized = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", currentIdentity]]),
      attempts: [priorAttempt],
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: false,
        authorizedUnmatchedPaymentHistories: [{ logicalIntentId: priorAttempt.logicalIntentId, occurrenceId: priorAttempt.occurrenceId }],
      },
    });
    expect(authorized.preflight).toBe("proceed");
    expect(flattenWaves(authorized.waves)).toEqual(["payment:0"]);
  });

  it("aborts when only one of two unmatched historical payments is authorized", () => {
    const plan = buildSchedulerPlan();
    const identityA = baseIdentity({ amount: "5", paymentAlias: "alpha" });
    const identityB = baseIdentity({ amount: "9", paymentAlias: "beta" });
    const priorA = makeAttempt(identityA, "success");
    const priorB = makeAttempt(identityB, "success");
    const currentIdentity = baseIdentity({ amount: "7", paymentAlias: "gamma" });
    const authorizationA = {
      logicalIntentId: identityA.logicalIntentId,
      occurrenceId: identityA.occurrenceId,
    };
    const authorizationB = {
      logicalIntentId: identityB.logicalIntentId,
      occurrenceId: identityB.occurrenceId,
    };

    const onlyA = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", currentIdentity]]),
      attempts: [priorA, priorB],
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: false,
        authorizedUnmatchedPaymentHistories: [authorizationA],
      },
    });
    expect(onlyA.preflight).toBe("abort");
    expect(onlyA.waves).toEqual([]);
    // Preflight diagnostics carry the exact prior identity; only B remains.
    const unmatchedDiagnostics = onlyA.diagnostics.filter(
      (diagnostic) =>
        diagnostic.code === "EXECUTOR_UNMATCHED_PAYMENT_HISTORY" &&
        diagnostic.logicalIntentId !== undefined,
    );
    expect(unmatchedDiagnostics).toHaveLength(1);
    expect(unmatchedDiagnostics[0]?.logicalIntentId).toBe(identityB.logicalIntentId);
    expect(unmatchedDiagnostics[0]?.occurrenceId).toBe(identityB.occurrenceId);
    expect(unmatchedDiagnostics[0]?.blocksRun).toBe(true);

    const both = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps: allPresent(plan) },
      paymentIdentities: new Map([["payment:0", currentIdentity]]),
      attempts: [priorA, priorB],
      policy: {
        allowPayments: true,
        deliberatePaymentReauthorization: false,
        authorizedUnmatchedPaymentHistories: [authorizationA, authorizationB],
      },
    });
    expect(both.preflight).toBe("proceed");
    expect(flattenWaves(both.waves)).toEqual(["payment:0"]);
  });

  it("aborts on inconsistent plan/reconciliation input and on network mismatch", () => {
    const plan = buildSchedulerPlan();
    const steps = allPresent(plan).slice(1);

    const missingStep = scheduleExecutionWaves({
      plan,
      reconciliation: { network: plan.network, steps },
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(missingStep.preflight).toBe("abort");
    expect(missingStep.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_INCONSISTENT_INPUT",
    );

    const wrongNetwork = scheduleExecutionWaves({
      plan,
      reconciliation: { network: "futurenet", steps: allPresent(plan) },
      policy: { allowPayments: false, deliberatePaymentReauthorization: false, authorizedUnmatchedPaymentHistories: [] },
    });
    expect(wrongNetwork.preflight).toBe("abort");
    expect(wrongNetwork.diagnostics.map((diagnostic) => diagnostic.code)).toContain(
      "EXECUTOR_INCONSISTENT_INPUT",
    );
  });
});
