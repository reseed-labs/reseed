import { parseArgs } from "node:util";
import { isSupportedNetworkName, type SupportedNetwork } from "@reseed-labs/stellar";
import { CLI_EXIT_CODES } from "./exit-codes.js";
import { FIXTURE_TEMPLATE_DESCRIPTIONS, isFixtureTemplate, type FixtureTemplate } from "./fixture-templates.js";
import { CliOperationError } from "./io.js";

export const CLI_VERSION = "1.0.0-rc.1" as const;

export const SUPPORTED_CLI_COMMANDS = ["init", "validate", "resolve", "plan", "apply", "seed", "verify", "inspect", "recover", "diff", "status", "export", "doctor"] as const;
export type CliCommandName = (typeof SUPPORTED_CLI_COMMANDS)[number];

export type ParsedCliAction =
  | { readonly kind: "help" }
  | { readonly kind: "version" }
  | {
      readonly kind: "init";
      readonly directory: string;
      readonly network: SupportedNetwork;
      readonly json: boolean;
      readonly template?: FixtureTemplate;
      readonly interactive?: true;
    }
  | { readonly kind: "doctor"; readonly network?: SupportedNetwork; readonly rpcUrl?: string; readonly json: boolean }
  | {
      readonly kind: "evidence";
      readonly command: "inspect" | "recover";
      readonly network: SupportedNetwork;
      readonly evidenceStorePath: string;
      readonly json: boolean;
      readonly migrate: boolean;
      readonly resolve: boolean;
      readonly exportEvidence: boolean;
      readonly rpcUrl?: string;
    }
  | {
      readonly kind: "command";
      readonly command: Exclude<CliCommandName, "inspect" | "recover" | "init" | "doctor">;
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
      readonly compareProfile?: string;
      readonly reportPath?: string;
    };

export const CLI_USAGE_TEXT = `Reseed CLI (${CLI_VERSION}) — Deterministic, RPC-only Stellar/Soroban fixture seeder

Usage:
  reseed <command> [options] <manifest.json>
  reseed <command> --manifest <manifest.json> [options]
  reseed init <new-directory> --network <name> [--template <name> | --interactive] [--json]
  reseed doctor [--network <name> --rpc-url <url>] [--json]
  reseed inspect --network <name> --evidence-store <path> [--json]
  reseed recover --network <name> --evidence-store <path> (--dry-run | --migrate | --resolve --rpc-url <url>) [--json]

Commands:
  init        Create a new project directory from a fixture template
  diff        Compare plans using exactly one of --compare or --compare-profile
  status      Read live ledger status without changing it
  export      Export the resolved manifest to stdout
  doctor      Check runtime and optionally the selected RPC network
  validate    Validate manifest schema and cross-resource references (offline)
  resolve     Resolve and validate a project profile (offline)
  plan        Build deterministic DAG execution plan (offline; optional --checkpoint RPC check)
  apply       Reconcile ledger, run Friendbot funding, and execute manifest mutations (canonical)
  seed        Deprecated alias for apply (use 'reseed apply')
  verify      Reconcile desired manifest against Stellar RPC ledger state and reset baseline
  inspect     Inspect an evidence store without changing it
  recover     Preview recovery or explicitly migrate an evidence store

Options:
  -m, --manifest <path>          Path to manifest JSON file
      --json                     Emit command results as JSON (help and version remain plain text)
      --profile <name>           Select an explicit project profile
      --compare <manifest>       Compare a second standalone manifest (plan or diff)
      --compare-profile <name>   Compare another profile in the same project (diff only)
      --report <new-file>        Write a structured execution report (apply/seed)
      --rpc-url <url>            Override Stellar RPC endpoint URL
      --friendbot-url <url>      Override Friendbot faucet endpoint URL (apply/seed only)
      --checkpoint <path>        Prior LedgerCheckpoint JSON file for reset detection
      --write-checkpoint <path>  Save observed LedgerCheckpoint JSON (apply/seed/verify)
      --dry-run                  Preview apply/seed without funding or submission, or inspect recovery
      --allow-payments           Explicitly authorize payment execution (apply/seed only; ADR-0007 D3.1)
      --accept-reset             Accept a detected network reset and recover against live RPC (apply/seed live only; requires --checkpoint; ADR-0007 D5.2)
      --evidence-store <path>    Required for live apply/seed and inspect/recover, optional for status/verify
      --network <name>           Select a network for init, doctor, inspect or recover
      --template <name>          Select an init template (default: account)
      --interactive              Choose an init template in a terminal (human output only)
      --migrate                  Atomically migrate evidence format (recover only)
      --resolve                  Record proven RPC outcomes without submitting (recover only)
      --export                   Include validated public evidence in JSON (inspect only)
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

Init templates: ${Object.keys(FIXTURE_TEMPLATE_DESCRIPTIONS).join(", ")}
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
        network: { type: "string" },
        template: { type: "string" },
        interactive: { type: "boolean", default: false },
        migrate: { type: "boolean", default: false },
        resolve: { type: "boolean", default: false },
        export: { type: "boolean", default: false },
        profile: { type: "string" },
        compare: { type: "string" },
        "compare-profile": { type: "string" },
        report: { type: "string" },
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
  if (rawCommand !== "init" && (parsed.values["template"] !== undefined || parsed.values["interactive"] === true)) {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND",
      "--template and --interactive are supported by init only.");
  }
  if (parsed.values["report"] !== undefined &&
    ((rawCommand !== "apply" && rawCommand !== "seed") ||
      typeof parsed.values["report"] !== "string" || !parsed.values["report"].trim())) {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND",
      "--report requires a new file path and is supported by apply and seed only.");
  }
  if (parsed.values["compare"] !== undefined && rawCommand !== "plan" && rawCommand !== "diff") {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND",
      "--compare is reserved for plan and diff.");
  }

  if (rawCommand === "init" || rawCommand === "doctor") {
    const network = parsed.values["network"];
    const rpcUrl = parsed.values["rpc-url"];
    const template = parsed.values["template"];
    const interactive = parsed.values["interactive"] === true;
    const json = parsed.values["json"] === true;
    const allowed = rawCommand === "init"
      ? ["network", "json", "template", "interactive"] : ["network", "rpc-url", "json"];
    const supplied = Object.keys(parsed.values).filter((key) => {
      const value = parsed.values[key];
      return value !== undefined && value !== false;
    });
    if (supplied.some((key) => !allowed.includes(key)) ||
      (network !== undefined && (typeof network !== "string" || !isSupportedNetworkName(network))) ||
      (rawCommand === "init" && (network === undefined || restPositionals.length !== 1 || !restPositionals[0]?.trim())) ||
      (rawCommand === "doctor" && (restPositionals.length !== 0 || (rpcUrl !== undefined && network === undefined)))) {
      throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_TOOLING_COMMAND",
        "Use init <new-directory> --network <supported-network> or doctor [--network <name> --rpc-url <url>].");
    }
    if (rawCommand === "init" && typeof network === "string" && isSupportedNetworkName(network) && restPositionals[0] !== undefined) {
      if ((template !== undefined && !isFixtureTemplate(template)) || (interactive && (json || template !== undefined))) {
        throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_TOOLING_COMMAND",
          "Choose a listed template or use --interactive by itself. Use --template for JSON automation.");
      }
      return { kind: "init", directory: restPositionals[0], network, json,
        ...(isFixtureTemplate(template) ? { template } : {}), ...(interactive ? { interactive: true } : {}) };
    }
    return { kind: "doctor", json: parsed.values["json"] === true,
      ...(typeof network === "string" && isSupportedNetworkName(network) ? { network } : {}),
      ...(typeof rpcUrl === "string" ? { rpcUrl } : {}) };
  }
  if (parsed.values["compare-profile"] !== undefined && rawCommand !== "diff") {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND", "--compare-profile is reserved for diff.");
  }
  if (rawCommand === "diff" && (Number(parsed.values["compare"] !== undefined) +
      Number(parsed.values["compare-profile"] !== undefined) !== 1)) {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "COMPARISON_REQUIRED",
      "diff requires exactly one of --compare <manifest> or --compare-profile <name>.");
  }

  if (rawCommand === "inspect" || rawCommand === "recover") {
    const network = parsed.values["network"];
    const evidenceStorePath = parsed.values["evidence-store"];
    const migrate = parsed.values["migrate"] === true;
    const resolve = parsed.values["resolve"] === true;
    const exportEvidence = parsed.values["export"] === true;
    const dryRun = parsed.values["dry-run"] === true;
    const rpcUrl = parsed.values["rpc-url"];
    if (restPositionals.length > 0 || parsed.values["manifest"] !== undefined ||
      parsed.values["profile"] !== undefined || parsed.values["friendbot-url"] !== undefined ||
      parsed.values["checkpoint"] !== undefined || parsed.values["write-checkpoint"] !== undefined ||
      parsed.values["allow-payments"] === true || parsed.values["accept-reset"] === true ||
      typeof network !== "string" || !isSupportedNetworkName(network) ||
      typeof evidenceStorePath !== "string" || evidenceStorePath.length === 0 ||
      (exportEvidence && (rawCommand !== "inspect" || parsed.values["json"] !== true)) ||
      (rawCommand === "inspect" && (migrate || resolve || dryRun || rpcUrl !== undefined)) ||
      (rawCommand === "recover" && ([migrate, resolve, dryRun].filter(Boolean).length !== 1 ||
        (migrate && rpcUrl !== undefined) || (resolve && rpcUrl === undefined)))) {
      throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_EVIDENCE_COMMAND",
        "Use inspect with --network and --evidence-store, or recover with exactly one of --dry-run, --migrate or --resolve. Resolve requires --rpc-url.");
    }
    return { kind: "evidence", command: rawCommand, network, evidenceStorePath,
      json: parsed.values["json"] === true, migrate, resolve, exportEvidence,
      ...(typeof rpcUrl === "string" ? { rpcUrl } : {}) };
  }
  if (parsed.values["network"] !== undefined || parsed.values["migrate"] === true ||
      parsed.values["resolve"] === true || parsed.values["export"] === true) {
    throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "UNSUPPORTED_FLAG_FOR_COMMAND",
      "--network and --migrate are reserved for evidence commands.");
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

  if (rawCommand === "validate" || rawCommand === "resolve" || rawCommand === "export") {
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
  } else if (rawCommand === "plan" || rawCommand === "diff") {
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
  } else if (rawCommand === "verify" || rawCommand === "status") {
    if (
      friendbotUrl !== undefined ||
      dryRun ||
      allowPayments ||
      acceptReset ||
      (rawCommand === "status" && writeCheckpointPath !== undefined)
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
    ...(typeof parsed.values["compare-profile"] === "string" ? { compareProfile: parsed.values["compare-profile"] } : {}),
    ...(typeof parsed.values["report"] === "string" ? { reportPath: parsed.values["report"] } : {}),
  };
}
