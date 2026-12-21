import {
  MainnetRefusedError,
  NetworkMismatchError,
  assertNetworkPassphraseMatches,
  assertNotMainnetPassphrase,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  sanitizeErrorMessage,
  type RpcHealth,
  type RpcLatestLedger,
  type RpcNetworkInfo,
  type SupportedNetwork,
} from "@reseed-labs/stellar";
import { createResetDiagnostic, type ResetDetectionDiagnostic } from "./errors.js";

/**
 * Minimal read-only Stellar RPC interface required by {@link inspectNetworkForReset}.
 * Structurally satisfied by `@reseed-labs/stellar`'s `StellarRpcClient`.
 */
export interface ResetInspectionRpcReader {
  getNetwork(): Promise<RpcNetworkInfo>;
  getLatestLedger(): Promise<RpcLatestLedger>;
  getHealth?(): Promise<RpcHealth>;
}

/**
 * Non-sensitive ledger checkpoint captured from Stellar RPC `getNetwork`,
 * `getLatestLedger`, and optional `getHealth` responses.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger
 */
export interface LedgerCheckpoint {
  readonly network: SupportedNetwork;
  readonly networkPassphrase: string;
  readonly ledgerSequence: number;
  readonly ledgerId: string;
  readonly closeTime?: string;
  readonly oldestLedger?: number;
  readonly protocolVersion?: string;
}

export type ResetDetectionStatus =
  | "conflicting_history_detected"
  | "suspected_reset"
  | "not_detected"
  | "inconclusive";

export type ResetReasonCode =
  | "NO_BASELINE"
  | "CHECKPOINT_NETWORK_MISMATCH"
  | "LEDGER_HASH_DIVERGENCE"
  | "IDENTICAL_LEDGER_CHECKPOINT"
  | "SEQUENCE_REGRESSION_FORWARD_TIME"
  | "SEQUENCE_REGRESSION_POSSIBLE_LAG"
  | "NON_MONOTONIC_CLOSE_TIME"
  | "LEDGER_ADVANCED"
  | "RPC_OBSERVATION_INCOMPLETE";

export interface ResetDetectionEvidence {
  readonly previousCheckpoint?: LedgerCheckpoint;
  readonly currentCheckpoint?: LedgerCheckpoint;
  readonly sequenceDelta?: number;
  readonly closeTimeDeltaSeconds?: string;
  readonly observedMissingCount: number;
}

export interface ResetDetectionResult {
  readonly status: ResetDetectionStatus;
  readonly reasonCode: ResetReasonCode;
  readonly summary: string;
  readonly evidence: ResetDetectionEvidence;
  readonly diagnostics: readonly ResetDetectionDiagnostic[];
  readonly limitations: readonly string[];
}

export interface NetworkResetCheckInput {
  /** Prior recorded ledger checkpoint (omitted on first run / baseline-less checks). */
  readonly previousCheckpoint?: LedgerCheckpoint;
  /** Current network metadata returned by Stellar RPC `getNetwork`. */
  readonly currentNetwork: RpcNetworkInfo;
  /** Current latest ledger metadata returned by Stellar RPC `getLatestLedger`. */
  readonly currentLatestLedger: RpcLatestLedger;
  /** Optional health metadata returned by Stellar RPC `getHealth`. */
  readonly currentHealth?: RpcHealth;
  /** Count of missing manifest resources (explicitly non-authoritative for reset). */
  readonly observedMissingCount?: number;
}

export const RESET_DETECTION_LIMITATIONS: readonly string[] = [
  "RPC replica lag or load-balanced follower nodes can return older ledger sequences without a network reset.",
  "Public Stellar RPC nodes prune ledger history beyond ledgerRetentionWindow; old checkpoints or resets whose sequence already overtook the baseline cannot be confirmed from getLatestLedger alone.",
  "Sequence regression paired with forward closeTime is a strong reset indicator, not absolute proof, because clock skew or switching between separate instances sharing the same passphrase can look similar.",
];

function parseCloseTimeSeconds(raw: string | undefined): bigint | undefined {
  if (raw === undefined || !/^\d+$/.test(raw.trim())) {
    return undefined;
  }
  return BigInt(raw.trim());
}

function normalizeCheckpoint(
  network: RpcNetworkInfo,
  ledger: RpcLatestLedger,
  health?: RpcHealth,
): LedgerCheckpoint {
  assertSupportedNetworkName(network.network);
  assertNetworkPassphraseMatches(network.network, network.passphrase);

  return {
    network: network.network,
    networkPassphrase: network.passphrase,
    ledgerSequence: ledger.sequence,
    ledgerId: ledger.id,
    closeTime: ledger.closeTime,
    ...(health !== undefined ? { oldestLedger: health.oldestLedger } : {}),
    protocolVersion: ledger.protocolVersion,
  };
}

/**
 * Evaluates Stellar RPC ledger observations deterministically to assess chain
 * continuity or signs of network reset on `quickstart`, `testnet`, or `futurenet`.
 *
 * Guarantees:
 * - Never infers a reset solely from ledger sequence magnitude or missing accounts/contracts.
 * - Separates confirmed conflicting ledger history (`conflicting_history_detected`)
 *   from weaker timing+sequence indicators (`suspected_reset`), normal continuity
 *   (`not_detected`), and incomplete/ambiguous states (`inconclusive`).
 * - Never embeds RPC URLs, credentials, response bodies, or secrets in diagnostics or evidence.
 *
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger
 * @see https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getHealth
 */
export function detectNetworkReset(input: NetworkResetCheckInput): ResetDetectionResult {
  const observedMissingCount = input.observedMissingCount ?? 0;
  const currentCheckpoint = normalizeCheckpoint(
    input.currentNetwork,
    input.currentLatestLedger,
    input.currentHealth,
  );

  const diagnostics: ResetDetectionDiagnostic[] = [];
  if (observedMissingCount > 0) {
    diagnostics.push(
      createResetDiagnostic(
        "info",
        "MISSING_RESOURCES_NOT_PROOF",
        `${String(observedMissingCount)} missing ledger resource(s) observed; missing accounts or contracts alone do not establish a network reset.`,
      ),
    );
  }

  const prev = input.previousCheckpoint;
  if (prev === undefined) {
    diagnostics.push(
      createResetDiagnostic(
        "info",
        "NO_BASELINE",
        "No prior ledger checkpoint provided; cannot evaluate chain continuity from a single RPC snapshot.",
      ),
    );
    return {
      status: "inconclusive",
      reasonCode: "NO_BASELINE",
      summary:
        "Reset status is inconclusive: no previous ledger checkpoint was provided for comparison.",
      evidence: {
        currentCheckpoint,
        observedMissingCount,
      },
      diagnostics,
      limitations: RESET_DETECTION_LIMITATIONS,
    };
  }

  assertSupportedNetworkName(prev.network);
  assertNotMainnetPassphrase(prev.networkPassphrase);

  const sequenceDelta = currentCheckpoint.ledgerSequence - prev.ledgerSequence;
  const prevTime = parseCloseTimeSeconds(prev.closeTime);
  const currTime = parseCloseTimeSeconds(currentCheckpoint.closeTime);
  const closeTimeDeltaSeconds =
    prevTime !== undefined && currTime !== undefined
      ? (currTime - prevTime).toString()
      : undefined;

  const baseEvidence: ResetDetectionEvidence = {
    previousCheckpoint: prev,
    currentCheckpoint,
    sequenceDelta,
    ...(closeTimeDeltaSeconds !== undefined ? { closeTimeDeltaSeconds } : {}),
    observedMissingCount,
  };

  if (
    prev.network !== currentCheckpoint.network ||
    prev.networkPassphrase !== currentCheckpoint.networkPassphrase
  ) {
    diagnostics.push(
      createResetDiagnostic(
        "warning",
        "CHECKPOINT_NETWORK_MISMATCH",
        `Previous checkpoint network "${prev.network}" differs from current network "${currentCheckpoint.network}".`,
      ),
    );
    return {
      status: "inconclusive",
      reasonCode: "CHECKPOINT_NETWORK_MISMATCH",
      summary: `Reset status is inconclusive: baseline network ("${prev.network}") does not match current network ("${currentCheckpoint.network}").`,
      evidence: baseEvidence,
      diagnostics,
      limitations: RESET_DETECTION_LIMITATIONS,
    };
  }

  // Case 1: Same ledger height under deterministic SCP with a different ledger ID establishes conflicting history.
  if (currentCheckpoint.ledgerSequence === prev.ledgerSequence) {
    if (currentCheckpoint.ledgerId !== prev.ledgerId) {
      diagnostics.push(
        createResetDiagnostic(
          "warning",
          "LEDGER_HASH_DIVERGENCE",
          `Conflicting ledger history observed at sequence ${String(currentCheckpoint.ledgerSequence)}: ledger ID changed compared to baseline (indicates chain reset or pointing at a different network instance).`,
        ),
      );
      return {
        status: "conflicting_history_detected",
        reasonCode: "LEDGER_HASH_DIVERGENCE",
        summary: `Conflicting ledger history detected at sequence ${String(currentCheckpoint.ledgerSequence)}: observed ledger ID differs from the baseline checkpoint.`,
        evidence: baseEvidence,
        diagnostics,
        limitations: RESET_DETECTION_LIMITATIONS,
      };
    }

    diagnostics.push(
      createResetDiagnostic(
        "info",
        "IDENTICAL_LEDGER_CHECKPOINT",
        `Current ledger matches baseline checkpoint at sequence ${String(currentCheckpoint.ledgerSequence)}.`,
      ),
    );
    return {
      status: "not_detected",
      reasonCode: "IDENTICAL_LEDGER_CHECKPOINT",
      summary: `No reset detected: ledger matches baseline checkpoint at sequence ${String(currentCheckpoint.ledgerSequence)}.`,
      evidence: baseEvidence,
      diagnostics,
      limitations: RESET_DETECTION_LIMITATIONS,
    };
  }

  // Case 2: Sequence decreased vs baseline. With advancing closeTime this is a reset indicator
  // (suspected_reset), though replica divergence or instance switching cannot be ruled out by getLatestLedger alone.
  if (currentCheckpoint.ledgerSequence < prev.ledgerSequence) {
    if (prevTime !== undefined && currTime !== undefined && currTime > prevTime) {
      diagnostics.push(
        createResetDiagnostic(
          "warning",
          "SEQUENCE_REGRESSION_FORWARD_TIME",
          `Suspected network reset: ledger sequence regressed (${String(prev.ledgerSequence)} -> ${String(currentCheckpoint.ledgerSequence)}) while closeTime advanced (+${(currTime - prevTime).toString()}s); not absolute proof if comparing distinct instances or skewed clocks.`,
        ),
      );
      return {
        status: "suspected_reset",
        reasonCode: "SEQUENCE_REGRESSION_FORWARD_TIME",
        summary: `Suspected network reset: ledger sequence dropped from ${String(prev.ledgerSequence)} to ${String(currentCheckpoint.ledgerSequence)} while closeTime advanced.`,
        evidence: baseEvidence,
        diagnostics,
        limitations: RESET_DETECTION_LIMITATIONS,
      };
    }

    diagnostics.push(
      createResetDiagnostic(
        "warning",
        "SEQUENCE_REGRESSION_POSSIBLE_LAG",
        `Ledger sequence regressed (${String(prev.ledgerSequence)} -> ${String(currentCheckpoint.ledgerSequence)}) without advancing closeTime; could reflect a lagging RPC replica rather than a network reset.`,
      ),
    );
    return {
      status: "inconclusive",
      reasonCode: "SEQUENCE_REGRESSION_POSSIBLE_LAG",
      summary: `Reset status is inconclusive: ledger sequence regressed from ${String(prev.ledgerSequence)} to ${String(currentCheckpoint.ledgerSequence)} without forward closeTime corroboration.`,
      evidence: baseEvidence,
      diagnostics,
      limitations: RESET_DETECTION_LIMITATIONS,
    };
  }

  // Case 3: Sequence advanced.
  if (prevTime !== undefined && currTime !== undefined && currTime < prevTime) {
    diagnostics.push(
      createResetDiagnostic(
        "warning",
        "NON_MONOTONIC_CLOSE_TIME",
        `Ledger sequence advanced (${String(prev.ledgerSequence)} -> ${String(currentCheckpoint.ledgerSequence)}) while closeTime moved backward; continuity cannot be confirmed.`,
      ),
    );
    return {
      status: "inconclusive",
      reasonCode: "NON_MONOTONIC_CLOSE_TIME",
      summary:
        "Reset status is inconclusive: ledger sequence increased while closeTime moved backward.",
      evidence: baseEvidence,
      diagnostics,
      limitations: RESET_DETECTION_LIMITATIONS,
    };
  }

  diagnostics.push(
    createResetDiagnostic(
      "info",
      "LEDGER_ADVANCED",
      `Ledger sequence advanced (${String(prev.ledgerSequence)} -> ${String(currentCheckpoint.ledgerSequence)}); note that an undetected reset cannot be ruled out if the new chain surpassed the baseline sequence outside RPC retention.`,
    ),
  );
  return {
    status: "not_detected",
    reasonCode: "LEDGER_ADVANCED",
    summary: `No reset detected: ledger advanced from ${String(prev.ledgerSequence)} to ${String(currentCheckpoint.ledgerSequence)}.`,
    evidence: baseEvidence,
    diagnostics,
    limitations: RESET_DETECTION_LIMITATIONS,
  };
}

/**
 * Builds an explicit, sanitized `inconclusive` reset result when essential RPC
 * observations (`getNetwork` or `getLatestLedger`) fail or are incomplete.
 */
export function buildIncompleteResetResult(
  detail: string,
  previousCheckpoint?: LedgerCheckpoint,
  observedMissingCount = 0,
): ResetDetectionResult {
  const safeDetail = sanitizeErrorMessage(detail);
  const diagnostics: ResetDetectionDiagnostic[] = [];
  if (observedMissingCount > 0) {
    diagnostics.push(
      createResetDiagnostic(
        "info",
        "MISSING_RESOURCES_NOT_PROOF",
        `${String(observedMissingCount)} missing ledger resource(s) observed; missing accounts or contracts alone do not establish a network reset.`,
      ),
    );
  }
  diagnostics.push(
    createResetDiagnostic("warning", "RPC_OBSERVATION_INCOMPLETE", safeDetail),
  );

  return {
    status: "inconclusive",
    reasonCode: "RPC_OBSERVATION_INCOMPLETE",
    summary: `Reset status is inconclusive: ${safeDetail}`,
    evidence: {
      ...(previousCheckpoint !== undefined ? { previousCheckpoint } : {}),
      observedMissingCount,
    },
    diagnostics,
    limitations: RESET_DETECTION_LIMITATIONS,
  };
}

/**
 * Queries `getNetwork`, `getLatestLedger`, and optional `getHealth` on a read-only
 * RPC client and runs {@link detectNetworkReset}.
 *
 * - A failed optional `getHealth` call preserves usable `getNetwork` and
 *   `getLatestLedger` observations and attaches a sanitized warning diagnostic.
 * - Failed essential RPC calls (`getNetwork` or `getLatestLedger`) return a
 *   structured `inconclusive` result with sanitized diagnostics instead of throwing raw transport errors.
 * - Governance failures (`MainnetRefusedError`, `NetworkMismatchError`) still propagate cleanly.
 */
export async function inspectNetworkForReset(
  reader: ResetInspectionRpcReader,
  expectedNetwork: SupportedNetwork,
  previousCheckpoint?: LedgerCheckpoint,
  observedMissingCount = 0,
): Promise<ResetDetectionResult> {
  assertSupportedNetworkName(expectedNetwork);
  assertNotMainnetPassphrase(getExpectedPassphrase(expectedNetwork));

  let currentNetwork: RpcNetworkInfo;
  try {
    currentNetwork = await reader.getNetwork();
  } catch (error) {
    if (error instanceof MainnetRefusedError || error instanceof NetworkMismatchError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : "RPC getNetwork request failed.";
    return buildIncompleteResetResult(
      `Essential RPC getNetwork observation failed: ${detail}`,
      previousCheckpoint,
      observedMissingCount,
    );
  }

  assertSupportedNetworkName(currentNetwork.network);
  assertNetworkPassphraseMatches(expectedNetwork, currentNetwork.passphrase);
  if (currentNetwork.network !== expectedNetwork) {
    throw new NetworkMismatchError(
      expectedNetwork,
      `Connected RPC network "${currentNetwork.network}" does not match expected network "${expectedNetwork}".`,
    );
  }

  let currentLatestLedger: RpcLatestLedger;
  try {
    currentLatestLedger = await reader.getLatestLedger();
  } catch (error) {
    if (error instanceof MainnetRefusedError || error instanceof NetworkMismatchError) {
      throw error;
    }
    const detail = error instanceof Error ? error.message : "RPC getLatestLedger request failed.";
    return buildIncompleteResetResult(
      `Essential RPC getLatestLedger observation failed: ${detail}`,
      previousCheckpoint,
      observedMissingCount,
    );
  }

  let currentHealth: RpcHealth | undefined;
  let healthWarning: ResetDetectionDiagnostic | undefined;
  if (reader.getHealth !== undefined) {
    try {
      currentHealth = await reader.getHealth();
    } catch (error) {
      const detail = error instanceof Error ? error.message : "RPC getHealth request failed.";
      healthWarning = createResetDiagnostic(
        "warning",
        "RPC_HEALTH_UNAVAILABLE",
        `Optional RPC getHealth call failed (proceeding with getNetwork and getLatestLedger): ${detail}`,
      );
    }
  }

  const baseResult = detectNetworkReset({
    ...(previousCheckpoint !== undefined ? { previousCheckpoint } : {}),
    currentNetwork,
    currentLatestLedger,
    ...(currentHealth !== undefined ? { currentHealth } : {}),
    observedMissingCount,
  });

  if (healthWarning === undefined) {
    return baseResult;
  }

  return {
    ...baseResult,
    diagnostics: [...baseResult.diagnostics, healthWarning],
  };
}
