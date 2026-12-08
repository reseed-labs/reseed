/**
 * Stable, documented process exit codes for the `reseed` CLI.
 */
export const CLI_EXIT_CODES = {
  /**
   * Command completed successfully. For `verify`, verified converged state;
   * for live `seed` execution, all scheduled steps succeeded with terminal
   * evidence and post-run verification passed — payment steps may still be
   * canonically `unknown` (exit 0 there means successful execution, not
   * universal ledger convergence).
   */
  SUCCESS: 0,
  /** Unexpected internal or unhandled runtime failure (message sanitized). */
  INTERNAL_ERROR: 1,
  /** Invalid CLI syntax, unknown command, unknown flag, or missing required argument. */
  USAGE_ERROR: 2,
  /** Manifest JSON syntax error, schema error, mainnet refusal, reference error, or DAG cycle. */
  VALIDATION_ERROR: 3,
  /** File I/O failure, malformed checkpoint file, RPC/Friendbot transport failure, or missing env seed. */
  RPC_OR_IO_ERROR: 4,
  /** Ledger reconciliation found missing, drifted, or unknown state (including unverifiable payments). */
  RECONCILIATION_MISMATCH: 5,
  /** Network reset conflict or suspected reset detected against the provided checkpoint baseline. */
  RESET_DETECTED: 6,
  /** A scheduled step requires an operation the executor does not support (e.g. SAC deployment, multi-request steps). */
  UNSUPPORTED_EXECUTION: 7,
} as const;

export type CliExitCode = (typeof CLI_EXIT_CODES)[keyof typeof CLI_EXIT_CODES];
