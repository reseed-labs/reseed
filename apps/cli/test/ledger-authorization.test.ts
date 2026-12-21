import { deriveAccountPublicKey, type DecodedAccountEntry } from "@reseed-labs/stellar";
import { describe, expect, it } from "vitest";
import {
  evaluateLedgerAuthorization,
  type EvaluateLedgerAuthorizationInput,
  type LedgerAuthorizationDecision,
  type LedgerAuthorizationOperation,
} from "../src/ledger-authorization.js";

/** Test helper: defaults the transaction source to PK_A unless overridden. */
function evaluate(
  input: Omit<EvaluateLedgerAuthorizationInput, "transactionSourceAccountId"> & {
    readonly transactionSourceAccountId?: string;
  },
): LedgerAuthorizationDecision {
  return evaluateLedgerAuthorization({
    transactionSourceAccountId: input.transactionSourceAccountId ?? PK_A,
    operations: input.operations,
    entriesByAccountId: input.entriesByAccountId,
    signerPublicKeys: input.signerPublicKeys,
  });
}

// Test-only root seed (never use in production).
const TEST_ONLY_ROOT_SEED = "reseed-test-only-ledger-authz-seed-do-not-use";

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

function makeEntry(
  overrides: Partial<DecodedAccountEntry> = {},
): DecodedAccountEntry {
  return {
    type: "account",
    accountId: PK_A,
    balanceStroops: "1000000",
    sequence: "1",
    numSubEntries: 0,
    inflationDest: null,
    flags: 0,
    homeDomain: "",
    thresholds: { masterWeight: 1, low: 0, medium: 1, high: 1 },
    signers: [],
    ...overrides,
  };
}

function payment(sourceAccountId: string = PK_A): LedgerAuthorizationOperation {
  return { operationType: "payment", sourceAccountId };
}

describe("ledger authorization evaluator", () => {
  it("authorizes when the master signer alone meets the medium threshold", () => {
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, makeEntry()]]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 1, requiredWeight: 1 } },
    });
  });

  it("rejects when the master weight is below the medium threshold", () => {
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([
        [PK_A, makeEntry({ thresholds: { masterWeight: 1, low: 0, medium: 5, high: 5 } })],
      ]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it("sums distinct ed25519 signer weights when the master weight is zero", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 2, high: 3 },
      signers: [
        { type: "ed25519", key: PK_B, weight: 1 },
        { type: "ed25519", key: PK_C, weight: 1 },
      ],
    });
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A, PK_B, PK_C],
    });
    // Master contributes 0 at weight 0; the two secondary signers sum to 2.
    expect(decision).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 2, requiredWeight: 2 } },
    });
  });

  it("counts the master key exactly once at masterWeight even if also listed", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 2, low: 0, medium: 3, high: 3 },
      signers: [{ type: "ed25519", key: PK_A, weight: 99 }],
    });
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it("never counts pre-auth, hash-x, or signed-payload signers as ed25519 signatures", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 2, high: 2 },
      signers: [
        { type: "preAuthTx", key: PK_B, weight: 5 },
        { type: "sha256Hash", key: PK_C, weight: 5 },
      ],
    });
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A, PK_B, PK_C],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it("does not double-count duplicate signed keys", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 3, high: 3 },
      signers: [{ type: "ed25519", key: PK_B, weight: 2 }],
    });
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_B, PK_B],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it.each(["clawback", "clawbackClaimableBalance", "manageBuyOffer", "manageSellOffer", "createPassiveSellOffer", "beginSponsoringFutureReserves", "endSponsoringFutureReserves", "revokeSponsorship",
    "revokeAccountSponsorship", "revokeTrustlineSponsorship", "revokeOfferSponsorship", "revokeDataSponsorship",
    "revokeClaimableBalanceSponsorship", "revokeLiquidityPoolSponsorship", "revokeSignerSponsorship"])(
    "requires the medium threshold for %s", (operationType) => {
      const decision = evaluateLedgerAuthorization({
        transactionSourceAccountId: PK_A,
        operations: [{ operationType, sourceAccountId: PK_A }],
        entriesByAccountId: new Map([[PK_A, makeEntry({
          thresholds: { masterWeight: 1, low: 0, medium: 2, high: 3 },
        })]]),
        signerPublicKeys: [PK_A],
      });
      expect(decision).toMatchObject({ authorized: false, reason: "INSUFFICIENT_WEIGHT" });
    },
  );

  it("applies the medium threshold to createAccount and changeTrust", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 4, high: 9 },
    });
    for (const operationType of ["createAccount", "changeTrust"]) {
      const decision = evaluate({
        operations: [{ operationType, sourceAccountId: PK_A }],
        entriesByAccountId: new Map([[PK_A, entry]]),
        signerPublicKeys: [PK_A],
      });
      expect(decision).toEqual({
        authorized: false,
        reason: "INSUFFICIENT_WEIGHT",
        accountId: PK_A,
      });
    }
  });

  it("applies high vs medium threshold to setOptions by requiresHighThreshold", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 1, high: 5 },
    });
    const standard = evaluate({
      operations: [
        { operationType: "setOptions", sourceAccountId: PK_A, requiresHighThreshold: false },
      ],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(standard.authorized).toBe(true);

    const sensitive = evaluate({
      operations: [
        { operationType: "setOptions", sourceAccountId: PK_A, requiresHighThreshold: true },
      ],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(sensitive).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it("fails closed for setOptions without requiresHighThreshold and unknown operations", () => {
    const entry = makeEntry();
    const missingFlag = evaluate({
      operations: [{ operationType: "setOptions", sourceAccountId: PK_A }],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(missingFlag).toEqual({
      authorized: false,
      reason: "UNSUPPORTED_OPERATION_TYPE",
      accountId: PK_A,
    });

    const unknown = evaluate({
      operations: [{ operationType: "invokeHostFunction", sourceAccountId: PK_A }],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(unknown).toEqual({
      authorized: false,
      reason: "UNSUPPORTED_OPERATION_TYPE",
      accountId: PK_A,
    });
  });

  it("fails closed for missing and mismatched account entries", () => {
    const absent = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map(),
      signerPublicKeys: [PK_A],
    });
    expect(absent).toEqual({
      authorized: false,
      reason: "ACCOUNT_NOT_FOUND",
      accountId: PK_A,
    });

    const nullEntry = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, null]]),
      signerPublicKeys: [PK_A],
    });
    expect(nullEntry).toEqual({
      authorized: false,
      reason: "ACCOUNT_NOT_FOUND",
      accountId: PK_A,
    });

    const mismatched = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, makeEntry({ accountId: PK_B })]]),
      signerPublicKeys: [PK_A],
    });
    expect(mismatched).toEqual({
      authorized: false,
      reason: "ACCOUNT_MISMATCH",
      accountId: PK_A,
    });
  });

  it("takes the maximum required threshold across operations on one account", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 3, low: 0, medium: 2, high: 5 },
    });
    const decision = evaluate({
      operations: [
        payment(),
        { operationType: "setOptions", sourceAccountId: PK_A, requiresHighThreshold: true },
      ],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });

    const sufficient = evaluate({
      operations: [
        payment(),
        { operationType: "setOptions", sourceAccountId: PK_A, requiresHighThreshold: true },
      ],
      entriesByAccountId: new Map([
        [
          PK_A,
          makeEntry({ thresholds: { masterWeight: 5, low: 0, medium: 2, high: 5 } }),
        ],
      ]),
      signerPublicKeys: [PK_A],
    });
    expect(sufficient).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 5, requiredWeight: 5 } },
    });
  });

  it("evaluates each operation-source account independently", () => {
    const entryA = makeEntry();
    const entryB = makeEntry({ accountId: PK_B });
    const decision = evaluate({
      operations: [
        payment(PK_A),
        { operationType: "changeTrust", sourceAccountId: PK_B },
      ],
      entriesByAccountId: new Map([
        [PK_A, entryA],
        [PK_B, entryB],
      ]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_B,
    });
  });

  it("rejects a zero-weight master signature even at zero threshold", () => {
    const zeroMaster = makeEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 0, high: 0 },
    });
    const decision = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, zeroMaster]]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });

    // A valid positive-weight transaction-source signer at zero threshold
    // still authorizes (required weight 0, available weight positive).
    const positiveMaster = makeEntry({
      thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 },
    });
    const authorized = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, positiveMaster]]),
      signerPublicKeys: [PK_A],
    });
    expect(authorized).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 1, requiredWeight: 0 } },
    });
  });

  it("fails closed for an empty operation list", () => {
    const decision = evaluate({
      operations: [],
      entriesByAccountId: new Map([[PK_A, makeEntry()]]),
      signerPublicKeys: [PK_A],
    });
    expect(decision).toEqual({
      authorized: false,
      reason: "UNSUPPORTED_OPERATION_TYPE",
      accountId: "",
    });
  });

  it("checks the transaction source at its low threshold independently of operations", () => {
    const entryA = makeEntry({
      thresholds: { masterWeight: 1, low: 1, medium: 1, high: 1 },
    });
    const entryB = makeEntry({
      accountId: PK_B,
      thresholds: { masterWeight: 1, low: 0, medium: 1, high: 1 },
    });
    const both = evaluate({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "payment", sourceAccountId: PK_B }],
      entriesByAccountId: new Map([
        [PK_A, entryA],
        [PK_B, entryB],
      ]),
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(both).toEqual({
      authorized: true,
      accounts: {
        [PK_A]: { availableWeight: 1, requiredWeight: 1 },
        [PK_B]: { availableWeight: 1, requiredWeight: 1 },
      },
    });

    // Transaction source signed with insufficient low-threshold weight fails
    // even though the operation source is fully satisfied.
    const txInsufficient = evaluate({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "payment", sourceAccountId: PK_B }],
      entriesByAccountId: new Map([
        [
          PK_A,
          makeEntry({ thresholds: { masterWeight: 1, low: 5, medium: 1, high: 1 } }),
        ],
        [PK_B, entryB],
      ]),
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(txInsufficient).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });

    // Transaction source sufficient, operation source insufficient.
    const opInsufficient = evaluate({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "payment", sourceAccountId: PK_B }],
      entriesByAccountId: new Map([
        [PK_A, entryA],
        [
          PK_B,
          makeEntry({
            accountId: PK_B,
            thresholds: { masterWeight: 1, low: 0, medium: 5, high: 5 },
          }),
        ],
      ]),
      signerPublicKeys: [PK_A],
    });
    expect(opInsufficient).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_B,
    });
  });

  it("enforces both low and operation thresholds when source accounts coincide", () => {
    const entry = makeEntry({
      thresholds: { masterWeight: 2, low: 3, medium: 2, high: 2 },
    });
    // Medium (2) is met but low (3) is not: transaction-source check fails.
    const lowFails = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, entry]]),
      signerPublicKeys: [PK_A],
    });
    expect(lowFails).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });

    const sufficient = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([
        [
          PK_A,
          makeEntry({ thresholds: { masterWeight: 3, low: 3, medium: 2, high: 2 } }),
        ],
      ]),
      signerPublicKeys: [PK_A],
    });
    expect(sufficient).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 3, requiredWeight: 3 } },
    });
  });

  it("rejects zero-weight master signatures while preserving signed secondary signers", () => {
    const zeroMasterEntry = makeEntry({
      thresholds: { masterWeight: 0, low: 0, medium: 0, high: 0 },
      signers: [{ type: "ed25519", key: PK_B, weight: 2 }],
    });

    // Zero-weight master signed, positive secondary unsigned: no valid weight.
    const unsignedSecondary = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, zeroMasterEntry]]),
      signerPublicKeys: [PK_A],
    });
    expect(unsignedSecondary).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });

    // Zero-weight master signed plus the secondary actually signing: the
    // secondary's positive weight authorizes at zero threshold.
    const signedSecondary = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([[PK_A, zeroMasterEntry]]),
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(signedSecondary).toEqual({
      authorized: true,
      accounts: { [PK_A]: { availableWeight: 2, requiredWeight: 0 } },
    });

    // No valid transaction-source signer at all at zero threshold.
    const noSigner = evaluate({
      operations: [payment()],
      entriesByAccountId: new Map([
        [PK_A, makeEntry({ thresholds: { masterWeight: 1, low: 0, medium: 0, high: 0 } })],
      ]),
      signerPublicKeys: [],
    });
    expect(noSigner).toEqual({
      authorized: false,
      reason: "INSUFFICIENT_WEIGHT",
      accountId: PK_A,
    });
  });

  it("fails closed when the transaction source entry is missing or mismatched", () => {
    const entryB = makeEntry({ accountId: PK_B });
    const missing = evaluate({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "payment", sourceAccountId: PK_B }],
      entriesByAccountId: new Map([[PK_B, entryB]]),
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(missing).toEqual({
      authorized: false,
      reason: "ACCOUNT_NOT_FOUND",
      accountId: PK_A,
    });

    const mismatched = evaluate({
      transactionSourceAccountId: PK_A,
      operations: [{ operationType: "payment", sourceAccountId: PK_B }],
      entriesByAccountId: new Map([
        [PK_A, makeEntry({ accountId: PK_C })],
        [PK_B, entryB],
      ]),
      signerPublicKeys: [PK_A, PK_B],
    });
    expect(mismatched).toEqual({
      authorized: false,
      reason: "ACCOUNT_MISMATCH",
      accountId: PK_A,
    });
  });
});
