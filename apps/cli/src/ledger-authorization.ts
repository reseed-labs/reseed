/**
 * Pure ledger-based signer authorization evaluator (P2-3 Task 5, PR #50).
 *
 * Decides whether the signatures actually applied to a transaction satisfy
 * each involved account's on-ledger thresholds, using only decoded ledger
 * account entries (`DecodedAccountEntry` from `@reseed/stellar`) and the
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
import type { DecodedAccountEntry } from "@reseed/stellar";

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
      return entry.thresholds.medium;
    case "claimClaimableBalance":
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
