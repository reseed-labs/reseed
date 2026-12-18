import { parseArgs } from "node:util";
import { CLI_EXIT_CODES } from "./exit-codes.js";
import { CliOperationError } from "./io.js";

export const CLI_VERSION = "0.1.0" as const;

export const SUPPORTED_CLI_COMMANDS = ["validate", "resolve", "plan", "apply", "seed", "verify"] as const;
export type CliCommandName = (typeof SUPPORTED_CLI_COMMANDS)[number];

export type ParsedCliAction =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | {
      readonly kind: "command";
      readonly command: CliCommandName;
      readonly manifestPath: string;
      readonly json: boolean;
      readonly rpcUrl?: string;
      readonly friendbotUrl?: string;
      readonly checkpointPath?: string;
      readonly writeCheckpointPath?: string;
      readonly dryRun: boolean;
      readonly allowPayments: boolean;
      readonly acceptReset: boolean;
      readonly evidenceStorePath?: string;
      readonly profile?: string;
      readonly comparePath?: string;
    };

export const CLI_USAGE_TEXT = `Reseed CLI (${CLI_VERSION}) — Deterministic, RPC-only Stellar/Soroban fixture seeder

Usage:
  reseed <command> [options] <manifest.json>
  reseed <command> --manifest <manifest.json> [options]

Commands:
  validate    Validate manifest schema and cross-resource references (offline)
  resolve     Resolve and validate a project profile (offline)
  plan        Build deterministic DAG execution plan (offline; optional --checkpoint RPC check)
  apply       Reconcile ledger, run Friendbot funding, and execute manifest mutations (canonical)
  seed        Deprecated alias for apply (use 'reseed apply')
  verify      Reconcile desired manifest against Stellar RPC ledger state and reset baseline

Options:
  -m, --manifest <path>          Path to manifest JSON file
      --json                     Emit machine-readable JSON output to stdout
      --profile <name>           Select an explicit project profile
      --compare <manifest>       Compare a second standalone manifest (plan only)
      --rpc-url <url>            Override Stellar RPC endpoint URL
      --friendbot-url <url>      Override Friendbot faucet endpoint URL (apply/seed only)
      --checkpoint <path>        Prior LedgerCheckpoint JSON file for reset detection
      --write-checkpoint <path>  Save observed LedgerCheckpoint JSON (apply/seed/verify)
      --dry-run                  Preview execution reconciliation & unsigned XDR without Friendbot calls (apply/seed)
      --allow-payments           Explicitly authorize payment execution (apply/seed only; ADR-0007 D3.1)
      --accept-reset             Accept a detected network reset and recover against live RPC (apply/seed live only; requires --checkpoint; ADR-0007 D5.2)
      --evidence-store <path>    Executor evidence store (verify/apply/seed; required for live execution)
  -h, --help                     Show this help message
  -v, --version                  Show CLI version

Exit Codes:
  0  Success (valid manifest / plan / verified converged ledger)
  1  Internal unexpected error
  2  Invalid CLI usage or flags
  3  Manifest validation, reference, mainnet refusal, or DAG plan error
  4  File I/O, checkpoint parse, RPC/Friendbot failure, or missing env root seed
  5  Reconciliation mismatch (missing, drifted, or unverifiable unknown state)
  6  Network reset conflict or suspected reset detected
  7  A scheduled step requires an unsupported execution operation (e.g. SAC deployment or multi-request steps)
`;

function isCliCommandName(value: string): value is CliCommandName {
  return (SUPPORTED_CLI_COMMANDS as readonly string[]).includes(value);
}

/**
 * Strictly parses CLI arguments without mutating global process state or allowing
 * unknown flags or conflicting positional/flag manifest paths.
 */
export function parseCliArgs(argv: readonly string[]): ParsedCliAction {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        manifest: { type: "string", short: "m" },
        json: { type: "boolean", default: false },
        "rpc-url": { type: "string" },
        "friendbot-url": { type: "string" },
        checkpoint: { type: "string" },
        "write-checkpoint": { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "allow-payments": { type: "boolean", default: false },
        "accept-reset": { type: "boolean", default: false },
        "evidence-store": { type: "string" },
        profile: { type: "string" },
        compare: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Invalid CLI arguments.";
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_CLI_ARGS", detail);
  }

  if (parsed.values["help"] === true) {
    return { kind: "help" };
  }
  if (parsed.values["version"] === true) {
    return { kind: "version" };
  }

  const [rawCommand, ...restPositionals] = parsed.positionals;
  if (rawCommand === undefined) {
    throw new CliOperationError(
      CLI_EXIT_CODES.USAGE_ERROR,
      "MISSING_COMMAND",
      `Missing command. Expected one of: ${SUPPORTED_CLI_COMMANDS.join(", ")}. Run "reseed --help".`,
    );
  }
  if (!isCliCommandName(rawCommand)) {
    throw new CliOperationError(
      CLI_EXIT_CODES.USAGE_ERROR,
      "UNKNOWN_COMMAND",
      `Unknown command "${rawCommand}". Expected one of: ${SUPPORTED_CLI_COMMANDS.join(", ")}.`,
    );
  }
  if (parsed.values["compare"] !== undefined && rawCommand !== "plan") {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND",
      "--compare is reserved for plan.");
  }

  if (restPositionals.length > 1) {
    throw new CliOperationError(
      CLI_EXIT_CODES.USAGE_ERROR,
      "UNEXPECTED_ARGUMENTS",
      `Unexpected extra positional argument "${restPositionals[1] ?? ""}".`,
    );
  }

  const flagManifest =
    typeof parsed.values["manifest"] === "string" ? parsed.values["manifest"] : undefined;
  const positionalManifest = restPositionals[0];
  if (
    flagManifest !== undefined &&
    positionalManifest !== undefined &&
    flagManifest !== positionalManifest
  ) {
    throw new CliOperationError(
      CLI_EXIT_CODES.USAGE_ERROR,
      "CONFLICTING_MANIFEST_ARG",
      "Specify manifest path either via --manifest or as a positional argument, not both.",
    );
  }

  const manifestPath = flagManifest ?? positionalManifest;
  if (manifestPath === undefined || manifestPath.trim().length === 0) {
    throw new CliOperationError(
      CLI_EXIT_CODES.USAGE_ERROR,
      "MISSING_MANIFEST_PATH",
      `Command "${rawCommand}" requires a manifest JSON file path.`,
    );
  }

  const rpcUrl =
    typeof parsed.values["rpc-url"] === "string" ? parsed.values["rpc-url"] : undefined;
  const friendbotUrl =
    typeof parsed.values["friendbot-url"] === "string"
      ? parsed.values["friendbot-url"]
      : undefined;
  const checkpointPath =
    typeof parsed.values["checkpoint"] === "string" ? parsed.values["checkpoint"] : undefined;
  const writeCheckpointPath =
    typeof parsed.values["write-checkpoint"] === "string"
      ? parsed.values["write-checkpoint"]
      : undefined;
  const dryRun = parsed.values["dry-run"] === true;
  const json = parsed.values["json"] === true;
  const allowPayments = parsed.values["allow-payments"] === true;
  const acceptReset = parsed.values["accept-reset"] === true;
  const evidenceStorePath =
    typeof parsed.values["evidence-store"] === "string"
      ? parsed.values["evidence-store"]
      : undefined;

  if (rawCommand === "validate" || rawCommand === "resolve") {
    if (
      rpcUrl !== undefined ||
      friendbotUrl !== undefined ||
      checkpointPath !== undefined ||
      writeCheckpointPath !== undefined ||
      dryRun ||
      allowPayments ||
      acceptReset ||
      evidenceStorePath !== undefined
    ) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Validation and resolution are offline and accept only a manifest path, --profile and --json.',
      );
    }
  } else if (rawCommand === "plan") {
    if (
      friendbotUrl !== undefined ||
      writeCheckpointPath !== undefined ||
      dryRun ||
      allowPayments ||
      acceptReset ||
      evidenceStorePath !== undefined
    ) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Command "plan" does not accept --friendbot-url, --write-checkpoint, --dry-run, --allow-payments, --accept-reset, or --evidence-store.',
      );
    }
    if (rpcUrl !== undefined && checkpointPath === undefined) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Command "plan" only queries RPC when --checkpoint is provided for reset checking.',
      );
    }
  } else if (rawCommand === "verify") {
    if (
      friendbotUrl !== undefined ||
      dryRun ||
      allowPayments ||
      acceptReset
    ) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Command "verify" is read-only and does not accept --friendbot-url, --dry-run, --allow-payments, or --accept-reset.',
      );
    }
  } else if (acceptReset) {
    // `apply`/`seed` only (other commands rejected above): live recovery
    // requires a baseline checkpoint to accept against and cannot be previewed.
    if (dryRun) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Command "' +
          rawCommand +
          '" does not accept --accept-reset together with --dry-run; reset recovery is a live-only operation.',
      );
    }
    if (checkpointPath === undefined) {
      throw new CliOperationError(
        CLI_EXIT_CODES.USAGE_ERROR,
        "UNSUPPORTED_FLAG_FOR_COMMAND",
        'Command "' +
          rawCommand +
          '" requires --checkpoint <path> together with --accept-reset so the detected reset is evaluated against the prior baseline.',
      );
    }
  }

  return {
    kind: "command",
    command: rawCommand,
    manifestPath,
    json,
    ...(rpcUrl !== undefined ? { rpcUrl } : {}),
    ...(friendbotUrl !== undefined ? { friendbotUrl } : {}),
    ...(checkpointPath !== undefined ? { checkpointPath } : {}),
    ...(writeCheckpointPath !== undefined ? { writeCheckpointPath } : {}),
    dryRun,
    allowPayments,
    acceptReset,
    ...(evidenceStorePath !== undefined ? { evidenceStorePath } : {}),
    ...(typeof parsed.values["profile"] === "string" ? { profile: parsed.values["profile"] } : {}),
    ...(typeof parsed.values["compare"] === "string" ? { comparePath: parsed.values["compare"] } : {}),
  };
}
