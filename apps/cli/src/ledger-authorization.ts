/**
 * Pure ledger-based signer authorization evaluator (P2-3 Task 5, PR #50).
 *
 * Decides whether the signatures actually applied to a transaction satisfy
 * each involved account's on-ledger thresholds, using only decoded ledger
 * account entries (`DecodedAccountEntry` from `@reseed-labs/stellar`) and the
 * public keys that signed. It performs no I/O, reads no environment, and
 * never claims authorization from signature presence alone: the ledger
 * entry's signers, weights, and thresholds are authoritative.
 *
 * Threshold mapping (verified against official Stellar documentation):
 * - `createAccount`, `payment`, and `changeTrust` operations require the
 *   account's **medium** threshold; `setOptions` requires the **high**
 *   threshold when changing the master weight, a threshold, or a signer,
 *   and the medium threshold otherwise. See the operations list:
 *   https://developers.stellar.org/docs/learn/fundamentals/transactions/list-of-operations
 * - Authorization is the sum of signing key weights compared against the
 *   operation's threshold; a master key whose weight is `0` contributes
 *   nothing. See:
 *   https://developers.stellar.org/docs/learn/fundamentals/transactions/signatures-multisig
 *
 * The transaction source account is checked independently at its **low**
 * threshold, in addition to each operation source at its operation
 * threshold; when both are the same account, both requirements are enforced
 * (the reported requirement is their maximum). A zero-weight master key is
 * never a valid signer — an account with no positive-weight signature from
 * its ledger signers fails even when every threshold is `0`.
 *
 * The master key is accounted at `thresholds.masterWeight` exactly once.
 * Decoded ledger entries list only additional signers (the master key is
 * not among `signers[]` — see the decoder fixtures in
 * `packages/stellar/test/xdr.test.ts`), but a listed entry keyed by the
 * account itself is ignored here so it can never double-count. Only
 * `ed25519` signers can be satisfied by transaction signatures; pre-auth,
 * hash-x, and signed-payload entries never count toward signature weight.
 *
 * Scope note: this checks sufficiency only. The network additionally
 * rejects surplus signatures (`TX_BAD_AUTH_EXTRA`); the transaction adapter
 * supplies a minimal signer set by construction, outside this evaluator.
 */
import type { DecodedAccountEntry } from "@reseed-labs/stellar";

export interface LedgerAuthorizationOperation {
  /** Decoded operation type name (e.g. `"payment"`, `"setOptions"`). */
  readonly operationType: string;
  /** Account whose threshold governs this operation (operation source ?? transaction source). */
  readonly sourceAccountId: string;
  /**
   * `setOptions` only: `true` when the operation changes the master weight,
   * a threshold, or a signer (high threshold), `false` otherwise (medium).
   * Required for `setOptions`; omit for other operation types.
   */
  readonly requiresHighThreshold?: boolean;
  /**
   * `setOptions` only (ADR-0010 D5): the differential operation payload used
   * for sequential simulation within one transaction envelope. When any
   * operation for an account carries this payload, that account's
   * operations are evaluated in order against an evolving clone of its
   * ledger entry (each op checked at the state left by previous ops, then
   * applied). Omit for non-setOptions operations.
   */
  readonly setOptions?: {
    readonly signer?: {
      readonly type: DecodedAccountEntry["signers"][number]["type"];
      readonly key: string;
      readonly weight: number;
    };
    readonly masterWeight?: number;
    readonly lowThreshold?: number;
    readonly medThreshold?: number;
    readonly highThreshold?: number;
  };
}

export type LedgerAuthorizationFailureReason =
  | "ACCOUNT_NOT_FOUND"
  | "ACCOUNT_MISMATCH"
  | "INSUFFICIENT_WEIGHT"
  | "UNSUPPORTED_OPERATION_TYPE";

export type LedgerAuthorizationDecision =
  | {
      readonly authorized: true;
      readonly accounts: Readonly<
        Record<string, { readonly availableWeight: number; readonly requiredWeight: number }>
      >;
    }
  | {
      readonly authorized: false;
      readonly reason: LedgerAuthorizationFailureReason;
      readonly accountId: string;
    };

export interface EvaluateLedgerAuthorizationInput {
  /**
   * Transaction source account ID, checked independently at its low
   * threshold. Explicit input — never inferred from the operations list.
   */
  readonly transactionSourceAccountId: string;
  readonly operations: readonly LedgerAuthorizationOperation[];
  readonly entriesByAccountId: ReadonlyMap<string, DecodedAccountEntry | null>;
  /** Public keys that actually signed the transaction envelope. */
  readonly signerPublicKeys: readonly string[];
}

function requiredWeightFor(
  entry: DecodedAccountEntry,
  operation: LedgerAuthorizationOperation,
): number | undefined {
  switch (operation.operationType) {
    case "createAccount":
    case "payment":
    case "changeTrust":
    case "manageData":
    case "createClaimableBalance":
    case "pathPaymentStrictSend":
    case "pathPaymentStrictReceive":
    case "manageBuyOffer":
    case "manageSellOffer":
    case "createPassiveSellOffer":
    case "liquidityPoolDeposit":
    case "liquidityPoolWithdraw":
    case "clawback":
    case "clawbackClaimableBalance":
    case "beginSponsoringFutureReserves":
    case "endSponsoringFutureReserves":
    case "revokeSponsorship":
    case "revokeAccountSponsorship":
    case "revokeTrustlineSponsorship":
    case "revokeOfferSponsorship":
    case "revokeDataSponsorship":
    case "revokeClaimableBalanceSponsorship":
    case "revokeLiquidityPoolSponsorship":
    case "revokeSignerSponsorship":
      return entry.thresholds.medium;
    case "claimClaimableBalance":
    case "bumpSequence":
    case "setTrustLineFlags":
      return entry.thresholds.low;
    case "setOptions":
      if (operation.requiresHighThreshold === undefined) {
        return undefined;
      }
      return operation.requiresHighThreshold ? entry.thresholds.high : entry.thresholds.medium;
    default:
      return undefined;
  }
}

const RFC4648_BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decodeStrKeyHashHex(strKey: string): string | undefined {
  if (!/^[A-Z2-7]{56}$/.test(strKey)) {
    return undefined;
  }
  const bytes = new Uint8Array(35);
  let bitBuffer = 0;
  let bitCount = 0;
  let outIndex = 0;
  for (let i = 0; i < strKey.length; i++) {
    const val = RFC4648_BASE32_ALPHABET.indexOf(strKey.charAt(i));
    if (val < 0) {
      return undefined;
    }
    bitBuffer = (bitBuffer << 5) | val;
    bitCount += 5;
    if (bitCount >= 8) {
      bitCount -= 8;
      bytes[outIndex++] = (bitBuffer >>> bitCount) & 0xff;
    }
  }
  if (outIndex !== 35) {
    return undefined;
  }
  let hex = "";
  for (let i = 1; i < 33; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

function simulatedSignerMatches(
  observed: DecodedAccountEntry["signers"][number],
  expectedType: DecodedAccountEntry["signers"][number]["type"],
  expectedKey: string,
): boolean {
  if (observed.type !== expectedType) {
    return false;
  }
  if (expectedType === "sha256Hash" || expectedType === "preAuthTx") {
    const decodedHex = decodeStrKeyHashHex(observed.key);
    return decodedHex !== undefined && decodedHex === expectedKey;
  }
  return observed.key === expectedKey;
}

/** Mutable simulation state for sequential setOptions evaluation (ADR-0010 D5). */
export interface SimulatedAccountEntryState {
  readonly thresholds: {
    masterWeight: number;
    low: number;
    medium: number;
    high: number;
  };
  readonly signers: DecodedAccountEntry["signers"][number][];
}

/** Applies one differential setOptions payload to a simulated entry clone. */
export function applySetOptionsPayload(
  simulated: SimulatedAccountEntryState,
  payload: NonNullable<LedgerAuthorizationOperation["setOptions"]>,
): void {
  const signerChange = payload.signer;
  if (signerChange !== undefined) {
    const index = simulated.signers.findIndex((signer) =>
      simulatedSignerMatches(signer, signerChange.type, signerChange.key),
    );
    if (signerChange.weight === 0) {
      if (index >= 0) {
        simulated.signers.splice(index, 1);
      }
    } else if (index >= 0) {
      simulated.signers[index] = { ...signerChange };
    } else {
      simulated.signers.push({ ...signerChange });
    }
  }
  if (payload.masterWeight !== undefined) {
    simulated.thresholds.masterWeight = payload.masterWeight;
  }
  if (payload.lowThreshold !== undefined) {
    simulated.thresholds.low = payload.lowThreshold;
  }
  if (payload.medThreshold !== undefined) {
    simulated.thresholds.medium = payload.medThreshold;
  }
  if (payload.highThreshold !== undefined) {
    simulated.thresholds.high = payload.highThreshold;
  }
}

function availableWeight(entry: DecodedAccountEntry, signedKeys: ReadonlySet<string>): number {
  let available = signedKeys.has(entry.accountId) ? entry.thresholds.masterWeight : 0;
  const counted = new Set<string>();
  for (const signer of entry.signers) {
    if (signer.type !== "ed25519" || signer.key === entry.accountId) {
      continue;
    }
    if (counted.has(signer.key) || !signedKeys.has(signer.key)) {
      continue;
    }
    counted.add(signer.key);
    available += signer.weight;
  }
  return available;
}

/**
 * Evaluates ledger authorization for a signed transaction. Deterministic
 * and pure: the transaction source account is checked first at its low
 * threshold, then each operation source account in first-seen order at the
 * maximum threshold among its operations; when the transaction source is
 * also an operation source, both requirements apply (reported as their
 * maximum). An account with zero available signature weight always fails,
 * so a zero-weight master key can never authorize — even at threshold 0.
 * The first failing account (in that order) is reported.
 */
export function evaluateLedgerAuthorization(
  input: EvaluateLedgerAuthorizationInput,
): LedgerAuthorizationDecision {
  if (input.operations.length === 0) {
    return Object.freeze({
      authorized: false as const,
      reason: "UNSUPPORTED_OPERATION_TYPE" as const,
      accountId: "",
    });
  }
  const signedKeys = new Set(input.signerPublicKeys);
  const operationsByAccount = new Map<string, LedgerAuthorizationOperation[]>();
  const accountIds: string[] = [input.transactionSourceAccountId];
  for (const operation of input.operations) {
    const existing = operationsByAccount.get(operation.sourceAccountId);
    if (existing === undefined) {
      operationsByAccount.set(operation.sourceAccountId, [operation]);
      if (operation.sourceAccountId !== input.transactionSourceAccountId) {
        accountIds.push(operation.sourceAccountId);
      }
    } else {
      existing.push(operation);
    }
  }

  const accounts: Record<string, { availableWeight: number; requiredWeight: number }> = {};
  for (const accountId of accountIds) {
    const entry = input.entriesByAccountId.get(accountId);
    if (entry === undefined || entry === null) {
      return Object.freeze({
        authorized: false as const,
        reason: "ACCOUNT_NOT_FOUND" as const,
        accountId,
      });
    }
    if (entry.accountId !== accountId) {
      return Object.freeze({
        authorized: false as const,
        reason: "ACCOUNT_MISMATCH" as const,
        accountId,
      });
    }
    const accountOperations = operationsByAccount.get(accountId) ?? [];
    if (accountOperations.some((operation) => operation.setOptions !== undefined)) {
      // Sequential simulation (ADR-0010 D5): operations execute in array
      // order against an evolving clone of the entry; each op must be
      // authorized by the state left by previous ops.
      let requiredWeight = 0;
      if (accountId === input.transactionSourceAccountId) {
        requiredWeight = Math.max(requiredWeight, entry.thresholds.low);
        const initialAvailable = availableWeight(entry, signedKeys);
        if (initialAvailable <= 0 || initialAvailable < requiredWeight) {
          return Object.freeze({
            authorized: false as const,
            reason: "INSUFFICIENT_WEIGHT" as const,
            accountId,
          });
        }
      }
      const simulated: SimulatedAccountEntryState = {
        thresholds: { ...entry.thresholds },
        signers: entry.signers.map((signer) => ({ ...signer })),
      };
      const simulatedView = (): DecodedAccountEntry => ({
        ...entry,
        thresholds: simulated.thresholds,
        signers: simulated.signers,
      });
      for (const operation of accountOperations) {
        const required = requiredWeightFor(simulatedView(), operation);
        if (required === undefined) {
          return Object.freeze({
            authorized: false as const,
            reason: "UNSUPPORTED_OPERATION_TYPE" as const,
            accountId,
          });
        }
        requiredWeight = Math.max(requiredWeight, required);
        const available = availableWeight(simulatedView(), signedKeys);
        if (available <= 0 || available < required) {
          return Object.freeze({
            authorized: false as const,
            reason: "INSUFFICIENT_WEIGHT" as const,
            accountId,
          });
        }
        if (operation.setOptions !== undefined) {
          applySetOptionsPayload(simulated, operation.setOptions);
        }
      }
      accounts[accountId] = {
        availableWeight: availableWeight(simulatedView(), signedKeys),
        requiredWeight,
      };
      continue;
    }

    let requiredWeight = 0;
    if (accountId === input.transactionSourceAccountId) {
      requiredWeight = Math.max(requiredWeight, entry.thresholds.low);
    }
    for (const operation of operationsByAccount.get(accountId) ?? []) {
      const required = requiredWeightFor(entry, operation);
      if (required === undefined) {
        return Object.freeze({
          authorized: false as const,
          reason: "UNSUPPORTED_OPERATION_TYPE" as const,
          accountId,
        });
      }
      requiredWeight = Math.max(requiredWeight, required);
    }
    const available = availableWeight(entry, signedKeys);
    // Zero available weight never authorizes: a zero-weight master key (or
    // no valid signer at all) is invalid even when the threshold is 0.
    if (available <= 0 || available < requiredWeight) {
      return Object.freeze({
        authorized: false as const,
        reason: "INSUFFICIENT_WEIGHT" as const,
        accountId,
      });
    }
    accounts[accountId] = { availableWeight: available, requiredWeight };
  }
  return Object.freeze({ authorized: true as const, accounts: Object.freeze(accounts) });
}
