import { verifyPathAttempts } from "./path-payment-evidence.js";
import { loadSponsorshipRevocationEvidence, type SponsorshipRevocationEvidence } from "./sponsorship-revocation-evidence.js";
import { loadSponsorshipEvidence, type SponsorshipExecutionEvidence } from "./sponsorship-evidence.js";
import { constants as fsConstants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import {
  buildExecutionPlan,
  buildExecutionReport,
  type ExecutionReport,
  buildExecutionPlanPreview,
  compareExecutionPlans,
  validateAndBuildExecutionPlan,
  buildEvidenceRecoveryReport,
  inspectNetworkForReset,
  isUnresolvedAttemptStage,
  reconcileExecutionPlan,
  resolveManifestReferences,
  resolveProjectProfile,
  ProjectResolutionError,
  validateManifestSchema,
  type ExecutionPlan,
  type LedgerCheckpoint,
  type LedgerStateReader,
  type ManifestDiagnostic,
  type PlanDiagnostic,
  type ReconciliationDiagnostic,
  type ReconciliationReport,
  type ResetDetectionDiagnostic,
  type ResetDetectionResult,
  type ResetInspectionRpcReader,
  type TransactionAttemptEvidence,
} from "@reseed-labs/core";
import {
  FriendbotClient,
  InvalidRpcUrlError,
  MainnetRefusedError,
  NetworkMismatchError,
  StellarRpcClient,
  assertNotMainnetPassphrase,
  assertNetworkPassphraseMatches,
  assertSupportedNetworkName,
  getExpectedPassphrase,
  isSupportedNetworkName,
  redactUrl,
  type FriendbotFundingResult,
  type FriendbotNetworkProvider,
  type RpcSourceAccountProvider,
  type SubmitSignedTransactionInput,
  type SupportedNetwork,
  type TransactionExecutionResult,
  type TransactionObservationResult,
} from "@reseed-labs/stellar";
import {
  createExecutorComposition,
  evaluatePaymentDischarge,
  ExecutorCompositionError,
  type ExecutorComposition,
} from "./executor-composition.js";
import {
  createFilesystemExecutorEvidenceStore,
  ExecutorEvidenceStoreError,
  type ExecutorEvidenceStore,
} from "./executor-evidence-store.js";
import { ExecutionRequestMappingError } from "./execution-requests.js";
import { loadPoolEvidence, type PoolExecutionEvidence } from "./pool-evidence.js";
import { loadClawbackEvidence, type ClawbackExecutionEvidence } from "./clawback-evidence.js";
import { loadOfferExecutionEvidence, loadVerifiedOfferResults } from "./offer-evidence.js";
import { createProjectDocumentReader } from "./project-files.js";
import { checkRuntime, initializeProject } from "./project-tooling.js";
import { isFixtureTemplate } from "./fixture-templates.js";
import { recoverClaimableBalanceIds } from "./claimable-evidence.js";
import { recordRecoveryObservations } from "./recovery-resolution.js";
import { formatExecutionPlanPreview } from "./plan-preview.js";
import { createExecutorTransactionPortAdapter, ExecutorTransactionAdapterError } from "./executor-transaction-adapter.js";
import type { ExecutorRpcClient } from "./executor-rpc-client.js";
import { CLI_EXIT_CODES, type CliExitCode } from "./exit-codes.js";
import {
  CliOperationError,
  readCheckpointJsonFile,
  readManifestJsonFile,
  sanitizeCliOutput,
  sanitizeCliText,
  writeCheckpointJsonFile,
} from "./io.js";
import {
  CLI_USAGE_TEXT,
  CLI_VERSION,
  parseCliArgs,
  type CliCommandName,
} from "./parser.js";
import {
  buildPendingUnsignedTransactions,
  deriveKnownAddressMap,
  derivePredictedClaimableBalanceIds,
  formatManifestDiagnosticsHuman,
  formatResetSectionHuman,
  resolveRootSeedFromEnv,
  type BuiltUnsignedStepOutput,
} from "./seed-helpers.js";

/**
 * Combined read-only Stellar RPC interface required by `@reseed-labs/cli`.
 * Structurally satisfied by `@reseed-labs/stellar`'s {@link StellarRpcClient}.
 */
export type CliRpcClient = LedgerStateReader &
  RpcSourceAccountProvider &
  FriendbotNetworkProvider &
  ResetInspectionRpcReader & {
    readonly config?: {
      readonly name: SupportedNetwork;
      readonly rpcUrl?: string;
    };
    /** Executor submission/observation surface (live `seed` execution only). */
    sendSignedTransaction(
      input: SubmitSignedTransactionInput,
    ): Promise<TransactionExecutionResult>;
    getTransactionStatus(txHash: string): Promise<TransactionObservationResult>;
  };

/**
 * Friendbot execution boundary required by `@reseed-labs/cli`.
 * Structurally satisfied by `@reseed-labs/stellar`'s {@link FriendbotClient}.
 */
export interface CliFriendbotClient {
  fundAccount(accountId: string): Promise<FriendbotFundingResult>;
}

export interface CliIoStreams {
  stdout(line: string): void;
  stderr(line: string): void;
}

export interface CliRuntimeDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly selectFixtureTemplate?: () => Promise<string | null>;
  readonly createRpcClient?: (network: SupportedNetwork, rpcUrl?: string) => CliRpcClient;
  readonly createFriendbotClient?: (
    network: SupportedNetwork,
    rpcClient: CliRpcClient,
    friendbotUrl?: string,
  ) => CliFriendbotClient;
  readonly createEvidenceStore?: (
    path: string,
    network: SupportedNetwork,
  ) => ExecutorEvidenceStore;
}

export interface FriendbotStepExecution {
  readonly stepId: string;
  readonly alias: string;
  readonly status: "funded_and_verified" | "funded_unverified" | "failed";
  readonly endpointUrl?: string;
  readonly attempts?: number;
  readonly transactionHash?: string;
  readonly error?: string;
}

export interface CliStructuredDiagnostic {
  readonly severity: string;
  readonly phase: string;
  readonly code: string;
  readonly path?: string;
  readonly message: string;
}

/**
 * Best-effort builder-predicted BalanceIDs for claimable-balance creates
 * (ADR-0009 D5). Predictions require live source-account reads; any failure
 * yields an empty map so reconciliation reports those steps `unknown`
 * instead of failing the whole command.
 */
async function derivePredictedIdsSafe(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
  rpcClient: CliRpcClient,
): Promise<ReadonlyMap<string, string>> {
  if (!plan.steps.some((step) => step.kind === "claimableBalance")) {
    return new Map();
  }
  try {
    return await derivePredictedClaimableBalanceIds(plan, addresses, rpcClient);
  } catch {
    return new Map();
  }
}

async function resolveClaimableIds(
  plan: ExecutionPlan,
  addresses: ReadonlyMap<string, string>,
  rpcClient: CliRpcClient,
  store?: ExecutorEvidenceStore,
): ReturnType<typeof recoverClaimableBalanceIds> {
  const predicted = await derivePredictedIdsSafe(plan, addresses, rpcClient);
  if (store === undefined || !plan.steps.some((step) => step.kind === "claimableBalance")) {
    return { ids: predicted, confirmed: new Set(), creationTimes: new Map() };
  }
  return recoverClaimableBalanceIds({ plan, addresses, predicted, history: await store.load() });
}

function defaultCreateRpcClient(network: SupportedNetwork, rpcUrl?: string): CliRpcClient {
  return new StellarRpcClient(network, rpcUrl !== undefined ? { rpcUrl } : {});
}

function defaultCreateFriendbotClient(
  network: SupportedNetwork,
  rpcClient: CliRpcClient,
  friendbotUrl?: string,
): CliFriendbotClient {
  return new FriendbotClient(network, {
    rpcClient,
    maxRetries: 0,
    ...(friendbotUrl !== undefined ? { friendbotUrl } : {}),
  });
}

function defaultCreateEvidenceStore(
  path: string,
  network: SupportedNetwork,
): ExecutorEvidenceStore {
  return createFilesystemExecutorEvidenceStore({ path, network });
}

/**
 * Runtime capability check narrowing the CLI client to the executor's
 * structural contract without unchecked casts. Live execution fails
 * closed (exit 4) when any required capability is absent.
 */
const VALUE_TAKING_FLAGS: ReadonlySet<string> = new Set([
  "--manifest",
  "-m",
  "--rpc-url",
  "--friendbot-url",
  "--checkpoint",
  "--write-checkpoint",
  "--evidence-store",
  "--profile",
]);

/**
 * Best-effort extraction of the attempted command (first positional)
 * before strict parsing, used only to decide whether a parser-level
 * failure should carry the `seed` deprecation warning. Flag values are
 * skipped so a value that looks like a command name is never mistaken
 * for the command. Never influences parsing or execution decisions.
 */
function attemptedCommandName(argv: readonly string[]): string | undefined {
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === undefined) return undefined;
    if (token === "--") return argv[index + 1];
    if (token.startsWith("-")) {
      if (VALUE_TAKING_FLAGS.has(token)) index += 1;
      continue;
    }
    return token;
  }
  return undefined;
}

function hasExecutorRpcCapability(
  client: CliRpcClient,
): client is CliRpcClient & ExecutorRpcClient {
  return (
    typeof client.config?.name === "string" &&
    isSupportedNetworkName(client.config.name) &&
    typeof client.getNetwork === "function" &&
    typeof client.getAccountEntry === "function" &&
    typeof client.getAccountSummary === "function" &&
    typeof client.sendSignedTransaction === "function" &&
    typeof client.getTransactionStatus === "function"
  );
}

function toStructuredDiagnostics(
  items: readonly (
    | ManifestDiagnostic
    | PlanDiagnostic
    | ReconciliationDiagnostic
    | ResetDetectionDiagnostic
  )[],
): CliStructuredDiagnostic[] {
  return items.map((d) => ({
    severity: d.severity,
    phase: d.phase,
    code: d.code,
    ...("path" in d && typeof d.path === "string" ? { path: d.path } : {}),
    message: d.message,
  }));
}

interface ReportContext {
  readonly command: "apply" | "seed";
  readonly startedAt: string;
  readonly start: number;
  report?: ExecutionReport;
}
const reportContexts = new WeakMap<CliIoStreams, ReportContext>();

function emitOutput(
  io: CliIoStreams,
  json: boolean,
  payload: unknown,
  humanLines: readonly string[],
  isError: boolean,
  rootSeed?: string,
): void {
  const context = reportContexts.get(io);
  if (context !== undefined) {
    const safe = sanitizeCliOutput(payload, rootSeed);
    const record = safe !== null && typeof safe === "object" ? safe as Record<string, unknown> : {};
    context.report = buildExecutionReport({ command: context.command, payload: safe, startedAt: context.startedAt,
      completedAt: new Date().toISOString(), durationMs: performance.now() - context.start,
      exitCode: typeof record["exitCode"] === "number" ? record["exitCode"] : 1 });
    payload = { ...record, executionReport: context.report };
    humanLines = [...humanLines, `Execution report: ${String(context.report.durationMs)}ms, exit ${String(context.report.exitCode)}.`];
  }
  if (json) {
    const clean = sanitizeCliOutput(payload, rootSeed);
    io.stdout(JSON.stringify(clean, null, 2));
    return;
  }
  const write = isError ? io.stderr.bind(io) : io.stdout.bind(io);
  for (const line of humanLines) {
    write(sanitizeCliText(line, rootSeed));
  }
}

function isResetBlockingStatus(reset?: ResetDetectionResult): boolean {
  return (
    reset?.status === "conflicting_history_detected" || reset?.status === "suspected_reset"
  );
}

function hasRpcOrSeedError(report: ReconciliationReport): boolean {
  return report.diagnostics.some(
    (d) =>
      d.code === "RPC_OBSERVATION_FAILED" ||
      d.code === "MISSING_ROOT_SEED" ||
      d.code === "INVALID_ROOT_SEED",
  );
}

function mapCaughtErrorToCliError(err: unknown, rootSeed?: string): CliOperationError {
  if (err instanceof CliOperationError) {
    return err;
  }
  if (err instanceof ExecutorEvidenceStoreError) {
    return new CliOperationError(CLI_EXIT_CODES.RPC_OR_IO_ERROR, err.code, err.message);
  }
  if (err instanceof MainnetRefusedError) {
    return new CliOperationError(
      CLI_EXIT_CODES.VALIDATION_ERROR,
      "MAINNET_REFUSED",
      sanitizeCliText(err.message, rootSeed),
    );
  }
  if (err instanceof InvalidRpcUrlError) {
    return new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "INVALID_RPC_URL",
      sanitizeCliText(err.message, rootSeed),
    );
  }
  if (err instanceof NetworkMismatchError) {
    return new CliOperationError(
      CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      "NETWORK_MISMATCH",
      sanitizeCliText(err.message, rootSeed),
    );
  }
  const detail = err instanceof Error ? err.message : "Unexpected CLI failure.";
  return new CliOperationError(
    CLI_EXIT_CODES.INTERNAL_ERROR,
    "INTERNAL_ERROR",
    sanitizeCliText(detail, rootSeed),
  );
}

function createSafeRpcClient(
  createRpcClient: (network: SupportedNetwork, rpcUrl?: string) => CliRpcClient,
  network: SupportedNetwork,
  rpcUrl?: string,
): { readonly client: CliRpcClient; readonly safeRpcUrl?: string } {
  assertSupportedNetworkName(network);
  assertNotMainnetPassphrase(getExpectedPassphrase(network));
  const client = createRpcClient(network, rpcUrl);
  const safeRpcUrl =
    client.config?.rpcUrl !== undefined
      ? redactUrl(client.config.rpcUrl)
      : rpcUrl !== undefined
        ? redactUrl(rpcUrl)
        : undefined;
  return { client, ...(safeRpcUrl !== undefined ? { safeRpcUrl } : {}) };
}

/** Execute the CLI, optionally reserving a new report file before any side effects. */
export async function runCli(
  argv: readonly string[],
  io: CliIoStreams = { stdout: (line) => { console.log(line); }, stderr: (line) => { console.error(line); } },
  deps: CliRuntimeDeps = {},
): Promise<CliExitCode> {
  if (!argv.some((arg) => arg === "--report" || arg.startsWith("--report="))) return runCliInternal(argv, io, deps);
  let parsed: ReturnType<typeof parseCliArgs>;
  try { parsed = parseCliArgs(argv); } catch { return runCliInternal(argv, io, deps); }
  if (parsed.kind !== "command" || (parsed.command !== "apply" && parsed.command !== "seed") || !parsed.reportPath) {
    return runCliInternal(argv, io, deps);
  }
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    const canonical = async (path: string): Promise<string> => {
      const absolute = resolve(path);
      try { return join(await realpath(dirname(absolute)), basename(absolute)); } catch { return absolute; }
    };
    const reportPath = await canonical(parsed.reportPath);
    for (const path of [parsed.manifestPath, parsed.evidenceStorePath, parsed.checkpointPath, parsed.writeCheckpointPath]) {
      if (path !== undefined && await canonical(path) === reportPath) throw new Error("Report path conflicts with an input.");
    }
    handle = await open(parsed.reportPath, fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW, 0o600);
  } catch {
    emitOutput(io, parsed.json, { ok: false, exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      error: { code: "REPORT_CREATE_FAILED", message: "Report must be a new writable file." } },
      ["Error [REPORT_CREATE_FAILED]: Report must be a new writable file."], true);
    return CLI_EXIT_CODES.RPC_OR_IO_ERROR;
  }
  const stdout: string[] = [];
  const stderr: string[] = [];
  const buffered: CliIoStreams = { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) };
  const context: ReportContext = { command: parsed.command, startedAt: new Date().toISOString(), start: performance.now() };
  reportContexts.set(buffered, context);
  try {
    const exit = await runCliInternal(argv, buffered, deps);
    if (context.report === undefined) throw new Error("Report unavailable.");
    await handle.writeFile(JSON.stringify(context.report, null, 2) + "\n");
    await handle.sync();
    stdout.forEach((line) => { io.stdout(line); });
    stderr.forEach((line) => { io.stderr(line); });
    return exit;
  } catch {
    emitOutput(io, parsed.json, { ok: false, exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
      error: { code: "REPORT_WRITE_FAILED", message: "Report writing failed. Execution may have occurred. Inspect the evidence store." } },
      ["Error [REPORT_WRITE_FAILED]: Report writing failed. Execution may have occurred. Inspect the evidence store."], true);
    return CLI_EXIT_CODES.RPC_OR_IO_ERROR;
  } finally {
    reportContexts.delete(buffered);
    await handle.close();
  }
}

/**
 * Executes the Reseed CLI (`validate`, `plan`, `seed`, `verify`) without mutating
 * global `process.exitCode` or leaking secrets, returning the stable documented exit code.
 */
async function runCliInternal(
  argv: readonly string[],
  io: CliIoStreams = {
    stdout: (line) => {
      console.log(line);
    },
    stderr: (line) => {
      console.error(line);
    },
  },
  deps: CliRuntimeDeps = {},
): Promise<CliExitCode> {
  const env = deps.env ?? process.env;
  const createRpcClient = deps.createRpcClient ?? defaultCreateRpcClient;
  const createFriendbotClient = deps.createFriendbotClient ?? defaultCreateFriendbotClient;
  const createEvidenceStore = deps.createEvidenceStore ?? defaultCreateEvidenceStore;

  let jsonRequested = argv.includes("--json");
  let activeCommand: CliCommandName | undefined;
  const attemptedCommand = attemptedCommandName(argv);
  let capturedRootSeed: string | undefined;

  try {
    const parsed = parseCliArgs(argv);
    if (parsed.kind === "help") {
      io.stdout(CLI_USAGE_TEXT.trimEnd());
      return CLI_EXIT_CODES.SUCCESS;
    }
    if (parsed.kind === "version") {
      io.stdout(CLI_VERSION);
      return CLI_EXIT_CODES.SUCCESS;
    }

    jsonRequested = parsed.json;
    if (parsed.kind === "init") {
      activeCommand = "init";
      let template = parsed.template;
      if (parsed.interactive) {
        if (deps.selectFixtureTemplate === undefined) {
          throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_TOOLING_COMMAND",
            "Interactive setup requires a terminal. Use --template when running unattended.");
        }
        const selected = await deps.selectFixtureTemplate();
        if (!isFixtureTemplate(selected)) {
          throw new CliOperationError(CLI_EXIT_CODES.USAGE_ERROR, "INVALID_TOOLING_COMMAND",
            "No valid template selected. Run init --interactive again or use --template.");
        }
        template = selected;
      }
      const files = await initializeProject(parsed.directory, parsed.network, template);
      emitOutput(io, parsed.json, { ok: true, command: "init", exitCode: 0, network: parsed.network, files },
        files.map((file) => `Created ${file}`), false);
      return CLI_EXIT_CODES.SUCCESS;
    }
    if (parsed.kind === "doctor") {
      activeCommand = "doctor";
      const checks: { name: string; ok: boolean; detail: string }[] = [
        { name: "node", ok: checkRuntime(), detail: `Node ${process.versions.node}; requires >=22.12.0.` },
      ];
      if (parsed.rpcUrl !== undefined && parsed.network !== undefined) {
        try {
          const { client } = createSafeRpcClient(createRpcClient, parsed.network, parsed.rpcUrl);
          const network = await client.getNetwork();
          assertNotMainnetPassphrase(network.passphrase);
          assertNetworkPassphraseMatches(parsed.network, network.passphrase);
          checks.push({ name: "rpc", ok: true, detail: "RPC network passphrase matches the selected network." });
        } catch {
          checks.push({ name: "rpc", ok: false, detail: "RPC unavailable or network verification failed." });
        }
      }
      const exitCode = checks.every((check) => check.ok) ? CLI_EXIT_CODES.SUCCESS : CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      emitOutput(io, parsed.json, { ok: exitCode === 0, command: "doctor", exitCode, checks },
        checks.map((check) => `${check.ok ? "OK" : "FAIL"} ${check.name}: ${check.detail}`), exitCode !== 0);
      return exitCode;
    }
    activeCommand = parsed.command;

    if (parsed.kind === "evidence") {
      const store = createFilesystemExecutorEvidenceStore({
        path: parsed.evidenceStorePath, network: parsed.network,
      });
      if (parsed.migrate) await store.migrateToV2();
      let { format, history, funding } = await store.snapshot();
      if (!format.exists) {
        throw new CliOperationError(CLI_EXIT_CODES.RPC_OR_IO_ERROR, "STORE_MISSING", "Evidence store does not exist.");
      }
      const observations: TransactionObservationResult[] = [];
      let confirmedFunding = 0;
      if (parsed.rpcUrl !== undefined) {
        const { client } = createSafeRpcClient(createRpcClient, parsed.network, parsed.rpcUrl);
        const network = await client.getNetwork();
        assertNetworkPassphraseMatches(parsed.network, network.passphrase);
        for (const attempt of history.attempts.filter((item) => isUnresolvedAttemptStage(item.stage))) {
          try {
            const result = await client.getTransactionStatus(attempt.txHash);
            if (result.txHash === attempt.txHash && result.network === parsed.network) observations.push(result);
          } catch {
            // An unavailable observation leaves the attempt unresolved.
          }
        }
        if (parsed.resolve) {
          for (const entry of funding.filter((item) => item.stage === "intent_recorded")) {
            try {
              const account = await client.getAccountEntry(entry.accountId);
              if (account?.accountId === entry.accountId) {
                await store.confirmFriendbotFunding(entry.accountId);
                confirmedFunding++;
              }
            } catch {
              // Unavailable ledger evidence leaves the funding intent unresolved.
            }
          }
        }
      }
      const resolvedCount = parsed.resolve
        ? await recordRecoveryObservations(store, parsed.network, observations) : 0;
      if (parsed.resolve) ({ format, history, funding } = await store.snapshot());
      const report = buildEvidenceRecoveryReport(history, observations);
      const payload = { ok: true, command: parsed.command, exitCode: CLI_EXIT_CODES.SUCCESS, format,
        migrated: parsed.migrate, resolvedCount, confirmedFunding, funding, report,
        ...(parsed.exportEvidence ? { exportedEvidence: { history, funding } } : {}) };
      emitOutput(io, parsed.json, payload, [
        `Evidence format v${String(format.version)}, ${String(format.attemptCount)} attempt(s).`,
        ...(parsed.migrate ? ["Evidence format migration completed."] : []),
        ...(parsed.resolve ? [`Recorded ${String(resolvedCount)} proven outcome(s).`] : []),
        ...funding.map((entry) => `  Friendbot ${entry.stepId}: ${entry.stage} (${entry.accountId})`),
        ...report.lineages.flatMap((lineage) => lineage.attempts.map((attempt) =>
          `  ${attempt.attemptId} ${attempt.stage}: ${attempt.decision}. ${attempt.reason}`)),
        "No transactions were submitted.",
      ], false);
      return CLI_EXIT_CODES.SUCCESS;
    }

    const seedDeprecationDiagnostics: CliStructuredDiagnostic[] =
      parsed.command === "seed"
        ? [
            {
              severity: "warning",
              phase: "cli",
              code: "SEED_DEPRECATED",
              message: "'reseed seed' is deprecated; use 'reseed apply' instead.",
            },
          ]
        : [];
    const seedDeprecationHumanLine =
      parsed.command === "seed"
        ? "  [warning:SEED_DEPRECATED] 'reseed seed' is deprecated; use 'reseed apply' instead."
        : undefined;

    let rawManifest = await readManifestJsonFile(parsed.manifestPath);
    const projectDocument = rawManifest;
    const isProject = typeof rawManifest === "object" && rawManifest !== null &&
      !Array.isArray(rawManifest) && (rawManifest as Record<string, unknown>)["kind"] === "reseed-project";
    if (isProject) {
      try {
        const reader = await createProjectDocumentReader(parsed.manifestPath);
        rawManifest = (await resolveProjectProfile(rawManifest, parsed.profile, reader)).manifest;
      } catch (error) {
        if (error instanceof ProjectResolutionError) {
          throw new CliOperationError(CLI_EXIT_CODES.VALIDATION_ERROR, error.code, error.message);
        }
        throw error;
      }
    } else if (parsed.profile !== undefined || parsed.command === "resolve") {
      throw new CliOperationError(
        CLI_EXIT_CODES.VALIDATION_ERROR, "PROJECT_REQUIRED", "Profile resolution requires a reseed project file.",
      );
    }
    const schemaRes = validateManifestSchema(rawManifest);
    if (!schemaRes.ok) {
      const payload = {
        ok: false,
        command: parsed.command,
        exitCode: CLI_EXIT_CODES.VALIDATION_ERROR,
        diagnostics: [...seedDeprecationDiagnostics, ...toStructuredDiagnostics(schemaRes.diagnostics)],
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          ...(seedDeprecationHumanLine !== undefined ? [seedDeprecationHumanLine] : []),
          `Validation failed (${String(schemaRes.diagnostics.length)} error(s)):`,
          ...formatManifestDiagnosticsHuman(schemaRes.diagnostics),
        ],
        true,
      );
      return CLI_EXIT_CODES.VALIDATION_ERROR;
    }

    const refRes = resolveManifestReferences(schemaRes.manifest);
    if (!refRes.ok) {
      const payload = {
        ok: false,
        command: parsed.command,
        exitCode: CLI_EXIT_CODES.VALIDATION_ERROR,
        network: schemaRes.manifest.network,
        diagnostics: [...seedDeprecationDiagnostics, ...toStructuredDiagnostics(refRes.diagnostics)],
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          ...(seedDeprecationHumanLine !== undefined ? [seedDeprecationHumanLine] : []),
          `Reference resolution failed (${String(refRes.diagnostics.length)} error(s)):`,
          ...formatManifestDiagnosticsHuman(refRes.diagnostics),
        ],
        true,
      );
      return CLI_EXIT_CODES.VALIDATION_ERROR;
    }

    const resolved = refRes.resolved;
    if (parsed.command === "resolve" || parsed.command === "export") {
      if (resolved.manifest.seed?.mode === "inlineTestSeed") {
        throw new CliOperationError(CLI_EXIT_CODES.VALIDATION_ERROR, "INLINE_SEED_EXPORT_REFUSED",
          "Inline test seeds cannot be exported. Use an environment seed reference.");
      }
      const payload = {
        ok: true, command: parsed.command, exitCode: CLI_EXIT_CODES.SUCCESS,
        profile: parsed.profile, network: resolved.manifest.network, manifest: resolved.manifest, diagnostics: [],
      };
      emitOutput(io, parsed.json, payload, [JSON.stringify(resolved.manifest, null, 2)], false);
      return CLI_EXIT_CODES.SUCCESS;
    }
    if (parsed.command === "validate") {
      const summary = {
        accounts: resolved.accounts.length,
        assets: resolved.assets.length,
        trustlines: resolved.trustlines.length,
        payments: resolved.payments.length,
        sacs: resolved.sacs.length,
        ...(resolved.manifest.version === 2 ? { offers: resolved.offers.length } : {}),
      };
      const payload = {
        ok: true,
        command: "validate",
        exitCode: CLI_EXIT_CODES.SUCCESS,
        version: resolved.manifest.version,
        network: resolved.manifest.network,
        summary,
        diagnostics: [],
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          `Manifest valid (v${String(resolved.manifest.version)}, network: ${resolved.manifest.network}): ${String(summary.accounts)} account(s), ${String(summary.assets)} asset(s), ${String(summary.trustlines)} trustline(s), ${String(summary.payments)} payment(s), ${String(summary.sacs)} SAC(s).`,
          ...(resolved.offers.length > 0
            ? [`Validated ${String(resolved.offers.length)} offer${resolved.offers.length === 1 ? "" : "s"}.`]
            : []),
        ],
        false,
      );
      return CLI_EXIT_CODES.SUCCESS;
    }

    const planRes = buildExecutionPlan(resolved);
    if (!planRes.ok) {
      const payload = {
        ok: false,
        command: parsed.command,
        exitCode: CLI_EXIT_CODES.VALIDATION_ERROR,
        network: resolved.manifest.network,
        diagnostics: [...seedDeprecationDiagnostics, ...toStructuredDiagnostics(planRes.diagnostics)],
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          ...(seedDeprecationHumanLine !== undefined ? [seedDeprecationHumanLine] : []),
          `Execution plan failed (${String(planRes.diagnostics.length)} error(s)):`,
          ...formatManifestDiagnosticsHuman(planRes.diagnostics),
        ],
        true,
      );
      return CLI_EXIT_CODES.VALIDATION_ERROR;
    }

    const plan = planRes.plan;

    // `plan`: static deterministic DAG plan + optional reset check if `--checkpoint` is explicitly supplied.
    if (parsed.command === "plan" || parsed.command === "diff") {
      let comparison: ReturnType<typeof compareExecutionPlans> | undefined;
      if (parsed.comparePath !== undefined || parsed.compareProfile !== undefined) {
        try {
          if ((parsed.compareProfile !== undefined && !isProject) ||
            (parsed.compareProfile === undefined && parsed.comparePath === undefined)) throw new Error("Comparison required.");
          const other = parsed.compareProfile !== undefined
            ? (await resolveProjectProfile(projectDocument, parsed.compareProfile,
                await createProjectDocumentReader(parsed.manifestPath))).manifest
            : await readManifestJsonFile(parsed.comparePath ?? "");
          comparison = compareExecutionPlans(plan, validateAndBuildExecutionPlan(other));
        } catch (error) {
          if (error instanceof CliOperationError) throw error;
          throw new CliOperationError(CLI_EXIT_CODES.VALIDATION_ERROR, "PLAN_COMPARISON_INVALID",
            "Comparison requires a valid manifest or project profile on the same network.");
        }
      }
      let resetDetection: ResetDetectionResult | undefined;
      let safeRpcUrl: string | undefined;

      if (parsed.checkpointPath !== undefined) {
        const baseline = await readCheckpointJsonFile(parsed.checkpointPath);
        const rpc = createSafeRpcClient(createRpcClient, plan.network, parsed.rpcUrl);
        safeRpcUrl = rpc.safeRpcUrl;
        resetDetection = await inspectNetworkForReset(rpc.client, plan.network, baseline);
      }

      let exitCode: CliExitCode = CLI_EXIT_CODES.SUCCESS;
      if (isResetBlockingStatus(resetDetection)) {
        exitCode = CLI_EXIT_CODES.RESET_DETECTED;
      } else if (resetDetection?.reasonCode === "RPC_OBSERVATION_INCOMPLETE") {
        exitCode = CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      }

      const planSteps = plan.steps.map((s) => ({
        id: s.id,
        kind: s.kind,
        path: s.path,
        wave: s.wave,
        dependsOn: s.dependsOn,
      }));
      const preview = buildExecutionPlanPreview(plan);
      const diagnostics =
        resetDetection !== undefined ? toStructuredDiagnostics(resetDetection.diagnostics) : [];
      const payload = {
        ok: exitCode === CLI_EXIT_CODES.SUCCESS,
        command: parsed.command,
        exitCode,
        network: plan.network,
        ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
        waveCount: plan.waveCount,
        steps: planSteps,
        preview,
        ...(comparison !== undefined ? { comparison } : {}),
        ...(resetDetection !== undefined ? { resetDetection } : {}),
        diagnostics,
      };
      const humanLines = [
        `Plan built for network "${plan.network}": ${String(plan.steps.length)} step(s) across ${String(plan.waveCount)} wave(s).`,
        ...formatExecutionPlanPreview(preview),
        ...(comparison !== undefined ? [
          `Comparison: ${String(comparison.added.length)} added, ${String(comparison.removed.length)} removed, ${String(comparison.changed.length)} changed.`,
          ...comparison.added.map((id) => `  + ${id}`),
          ...comparison.removed.map((id) => `  - ${id}`),
          ...comparison.changed.map((item) => `  ~ ${item.id}`),
        ] : []),
        ...(resetDetection !== undefined ? formatResetSectionHuman(resetDetection) : []),
      ];
      emitOutput(io, parsed.json, payload, humanLines, exitCode !== CLI_EXIT_CODES.SUCCESS);
      return exitCode;
    }

    // Both `verify` and `seed` reconcile against live Stellar RPC state.
    const previousCheckpoint: LedgerCheckpoint | undefined =
      parsed.checkpointPath !== undefined
        ? await readCheckpointJsonFile(parsed.checkpointPath)
        : undefined;

    const { rootSeed, missingEnvVar } = resolveRootSeedFromEnv(plan.manifest, env);
    capturedRootSeed = rootSeed;

    const { client: rpcClient, safeRpcUrl } = createSafeRpcClient(
      createRpcClient,
      plan.network,
      parsed.rpcUrl,
    );

    const addresses = deriveKnownAddressMap(plan.manifest, rootSeed);
    let offerEvidence;
    if (resolved.offers.length > 0 && parsed.evidenceStorePath !== undefined) {
      const store = createEvidenceStore(parsed.evidenceStorePath, plan.network);
      let history = await store.load();
      if ((parsed.command === "apply" || parsed.command === "seed") && !parsed.dryRun) {
        const unresolved = history.attempts.filter((attempt) => attempt.stepKind === "offer" &&
          isUnresolvedAttemptStage(attempt.stage));
        if (unresolved.length > 0) {
          if (!hasExecutorRpcCapability(rpcClient)) {
            throw new Error("Offer recovery requires the executor RPC capability.");
          }
          const observer = createExecutorTransactionPortAdapter({
            network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: store, rpcClient,
          });
          for (const attempt of unresolved) {
            const outcome = await observer.observe(attempt.txHash);
            if (outcome.outcome !== "success") break;
          }
          history = await store.load();
        }
      }
      offerEvidence = await loadOfferExecutionEvidence(plan, addresses, history, rpcClient, parsed.allowPayments);
    }

    const claimableStore = parsed.evidenceStorePath !== undefined &&
      plan.steps.some((step) => step.kind === "claimableBalance")
      ? createEvidenceStore(parsed.evidenceStorePath, plan.network) : undefined;
    const predictedForReport = await resolveClaimableIds(plan, addresses, rpcClient, claimableStore);
    let poolEvidence: PoolExecutionEvidence | undefined;
    if (resolved.poolOperations.length > 0 && parsed.evidenceStorePath !== undefined) {
      const store = createEvidenceStore(parsed.evidenceStorePath, plan.network);
      let history = await store.load();
      if ((parsed.command === "apply" || parsed.command === "seed") && !parsed.dryRun) {
        const unresolved = history.attempts.filter((attempt) => attempt.stepKind === "poolOperation" &&
          isUnresolvedAttemptStage(attempt.stage));
        if (unresolved.length > 0) {
          if (!hasExecutorRpcCapability(rpcClient)) throw new Error("Pool recovery requires executor RPC capability.");
          const observer = createExecutorTransactionPortAdapter({
            network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: store, rpcClient,
          });
          for (const attempt of unresolved) {
            const outcome = await observer.observe(attempt.txHash);
            if (outcome.outcome !== "success") break;
          }
          history = await store.load();
        }
      }
      poolEvidence = await loadPoolEvidence(plan, addresses, history, rpcClient);
    }
    let clawbackEvidence: ClawbackExecutionEvidence | undefined;
    if (resolved.clawbacks.length > 0 && parsed.evidenceStorePath !== undefined) {
      const store = createEvidenceStore(parsed.evidenceStorePath, plan.network);
      let history = await store.load();
      if ((parsed.command === "apply" || parsed.command === "seed") && !parsed.dryRun) {
        const unresolved = history.attempts.filter((attempt) => attempt.stepKind === "clawback" &&
          isUnresolvedAttemptStage(attempt.stage));
        if (unresolved.length > 0) {
          if (!hasExecutorRpcCapability(rpcClient)) throw new Error("Clawback recovery requires executor RPC capability.");
          const observer = createExecutorTransactionPortAdapter({
            network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: store, rpcClient,
          });
          for (const attempt of unresolved) {
            const outcome = await observer.observe(attempt.txHash);
            if (outcome.outcome !== "success") break;
          }
          history = await store.load();
        }
      }
      clawbackEvidence = await loadClawbackEvidence(plan, addresses, predictedForReport.ids, history, rpcClient, predictedForReport.confirmed);
    }
    let sponsorshipEvidence: SponsorshipExecutionEvidence | undefined;
    if (plan.steps.some((step) => step.sponsorship !== undefined) && parsed.evidenceStorePath !== undefined) {
      const store = createEvidenceStore(parsed.evidenceStorePath, plan.network);
      let history = await store.load();
      if ((parsed.command === "apply" || parsed.command === "seed") && !parsed.dryRun) {
        const unresolved = history.attempts.filter((attempt) => attempt.actionKind === "sponsor" &&
          isUnresolvedAttemptStage(attempt.stage));
        if (unresolved.length > 0) {
          if (!hasExecutorRpcCapability(rpcClient)) throw new Error("Sponsorship recovery requires executor RPC capability.");
          const observer = createExecutorTransactionPortAdapter({
            network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: store, rpcClient,
          });
          for (const attempt of unresolved) {
            const outcome = await observer.observe(attempt.txHash);
            if (outcome.outcome !== "success") break;
          }
          history = await store.load();
        }
      }
      sponsorshipEvidence = await loadSponsorshipEvidence(plan, addresses, history, rpcClient);
    }
    let sponsorshipRevocationEvidence: SponsorshipRevocationEvidence | undefined;
    if (plan.steps.some((step) => step.kind === "sponsorshipRevocation") &&
        sponsorshipEvidence !== undefined && parsed.evidenceStorePath !== undefined) {
      const store = createEvidenceStore(parsed.evidenceStorePath, plan.network);
      let history = await store.load();
      if ((parsed.command === "apply" || parsed.command === "seed") && !parsed.dryRun) {
        const unresolved = history.attempts.filter((attempt) => attempt.actionKind === "revokeSponsorship" &&
          isUnresolvedAttemptStage(attempt.stage));
        if (unresolved.length > 0) {
          if (!hasExecutorRpcCapability(rpcClient)) throw new Error("Revocation recovery requires executor RPC capability.");
          const observer = createExecutorTransactionPortAdapter({
            network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: store, rpcClient,
          });
          for (const attempt of unresolved) {
            const outcome = await observer.observe(attempt.txHash);
            if (outcome.outcome !== "success") break;
          }
          history = await store.load();
        }
      }
      sponsorshipRevocationEvidence = await loadSponsorshipRevocationEvidence(plan, addresses, history, sponsorshipEvidence, rpcClient);
    }
    const report = await reconcileExecutionPlan(plan, rpcClient, {
      ...(rootSeed !== undefined ? { rootSeed } : {}),
      ...(offerEvidence !== undefined ? offerEvidence : {}),
      ...(poolEvidence !== undefined ? poolEvidence : {}),
      ...(clawbackEvidence !== undefined ? clawbackEvidence : {}),
      ...(sponsorshipEvidence !== undefined ? sponsorshipEvidence : {}),
      ...(sponsorshipRevocationEvidence !== undefined ? {
        authorizedSponsorshipRevocations: new Set(sponsorshipRevocationEvidence.authorizedSponsorshipRevocations.keys()),
        completedSponsorshipRevocations: sponsorshipRevocationEvidence.completedSponsorshipRevocations } : {}),
      predictedClaimableBalanceIds: predictedForReport.ids,
      confirmedClaimableBalanceSteps: predictedForReport.confirmed,
      claimableCreationTimes: predictedForReport.creationTimes,
      ...(previousCheckpoint !== undefined ? { previousCheckpoint } : {}),
    });

    const missingEnvDiagnostic: CliStructuredDiagnostic[] =
      missingEnvVar !== undefined &&
      !report.diagnostics.some((d) => d.code === "MISSING_ROOT_SEED")
        ? [
            {
              severity: "warning",
              phase: "cli",
              code: "MISSING_ENV_ROOT_SEED",
              path: "seed.envVar",
              message: `Environment variable "${missingEnvVar}" is not set or empty.`,
            },
          ]
        : [];

    if (parsed.command === "verify" || parsed.command === "status") {
      let exitCode: CliExitCode;
      if (isResetBlockingStatus(report.resetDetection)) {
        exitCode = CLI_EXIT_CODES.RESET_DETECTED;
      } else if (hasRpcOrSeedError(report) || missingEnvVar !== undefined) {
        exitCode = CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      } else if (
        report.summary.missing > 0 ||
        report.summary.drifted > 0 ||
        report.summary.unknown > 0
      ) {
        exitCode = CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      } else {
        exitCode = CLI_EXIT_CODES.SUCCESS;
      }

      const allDiagnostics: CliStructuredDiagnostic[] = [
        ...toStructuredDiagnostics(report.diagnostics),
        ...missingEnvDiagnostic,
        ...(report.resetDetection !== undefined
          ? toStructuredDiagnostics(report.resetDetection.diagnostics)
          : []),
      ];

      let checkpointWrittenTo: string | undefined;
      if (parsed.writeCheckpointPath !== undefined) {
        const currentCheckpoint = report.currentCheckpoint;
        const unsafeOptions = report.diagnostics.some(
          (d) => d.code === "SIGNER_LOCKOUT_RISK" || d.code === "INVALID_RESULTING_ACCOUNT_FLAGS",
        );
        if (
          currentCheckpoint !== undefined &&
          !unsafeOptions &&
          !isResetBlockingStatus(report.resetDetection) &&
          !hasRpcOrSeedError(report) &&
          missingEnvVar === undefined &&
          report.summary.unknown === 0 &&
          report.resetDetection?.status !== "inconclusive"
        ) {
          await writeCheckpointJsonFile(parsed.writeCheckpointPath, currentCheckpoint);
          checkpointWrittenTo = parsed.writeCheckpointPath;
        } else {
          allDiagnostics.push({
            severity: "warning",
            phase: "cli",
            code: "CHECKPOINT_WRITE_SKIPPED",
            message: unsafeOptions
              ? "Skipped writing checkpoint because account options failed a safety check."
              : "Skipped writing checkpoint because RPC observations, reconciliation state, or reset verification was incomplete or unknown.",
          });
        }
      }

      const payload = {
        ok: exitCode === CLI_EXIT_CODES.SUCCESS,
        command: parsed.command,
        exitCode,
        signed: false,
        submitted: false,
        network: report.network,
        ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
        summary: report.summary,
        steps: report.steps.map((s) => ({
          id: s.step.id,
          kind: s.step.kind,
          path: s.step.path,
          status: s.status,
          action: s.action.kind,
          reasons: s.reasons,
          ...(s.resolvedTargetAddress !== undefined
            ? { targetAddress: s.resolvedTargetAddress }
            : {}),
        })),
        actions: report.actions,
        ...(report.currentCheckpoint !== undefined
          ? { currentCheckpoint: report.currentCheckpoint }
          : {}),
        ...(report.resetDetection !== undefined ? { resetDetection: report.resetDetection } : {}),
        ...(checkpointWrittenTo !== undefined ? { checkpointWrittenTo } : {}),
        diagnostics: allDiagnostics,
      };

      const humanLines = [
        `Verify summary (${report.network}): present=${String(report.summary.present)}, missing=${String(report.summary.missing)}, drifted=${String(report.summary.drifted)}, unknown=${String(report.summary.unknown)} (total ${String(report.summary.totalSteps)}).`,
        ...report.steps.map(
          (s) =>
            `  - ${s.step.id}: ${s.status} (action: ${s.action.kind})${s.reasons[0] !== undefined ? ` — ${s.reasons[0]}` : ""}`,
        ),
        ...(report.resetDetection !== undefined
          ? formatResetSectionHuman(report.resetDetection)
          : []),
        ...allDiagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`),
      ];
      emitOutput(
        io,
        parsed.json,
        payload,
        humanLines,
        exitCode !== CLI_EXIT_CODES.SUCCESS,
        capturedRootSeed,
      );
      return exitCode;
    }

    // Command: `apply` (canonical) / `seed` (deprecated alias) — one shared pipeline.
    const executionNoun = parsed.command === "apply" ? "Apply" : "Seed";
    const mode = parsed.dryRun ? "dry-run" : "live";
    const friendbotExecutions: FriendbotStepExecution[] = [];

    // Accepted recovery (ADR-0007 D5.2) applies only when the operator passed
    // --accept-reset AND the initial live reconciliation detected a blocking
    // reset. `inconclusive` and `not_detected` are never converted into an
    // accepted reset; all other gates keep their existing semantics.
    const acceptedReset = parsed.acceptReset && isResetBlockingStatus(report.resetDetection);
    const resetAcceptedDiagnostics: CliStructuredDiagnostic[] =
      acceptedReset && report.resetDetection !== undefined
        ? [
            {
              severity: "warning",
              phase: "cli",
              code: "RESET_ACCEPTED",
              message: `Accepted detected network reset (${report.resetDetection.status}; ${report.resetDetection.reasonCode}) and recovering against live RPC state.`,
            },
          ]
        : [];
    // The complete initial reset evidence is preserved verbatim on every
    // accepted-reset output path below. Later observations (Gate F refresh,
    // post-execution) are exposed separately and never replace it.
    const acceptedResetDetection = acceptedReset ? report.resetDetection : undefined;

    // Safe abort on blocking reset or RPC/seed errors before any Friendbot calls or unsigned tx builds.
    const blockingReset = report.resetDetection;
    if (blockingReset !== undefined && isResetBlockingStatus(blockingReset) && !acceptedReset) {
      const diagnostics = [
        ...seedDeprecationDiagnostics,
        ...toStructuredDiagnostics(report.diagnostics),
        ...toStructuredDiagnostics(blockingReset.diagnostics),
      ];
      const payload = {
        ok: false,
        command: parsed.command,
        mode,
        signed: false,
        submitted: false,
        exitCode: CLI_EXIT_CODES.RESET_DETECTED,
        network: report.network,
        resetAccepted: acceptedReset,
        ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
        summary: report.summary,
        resetDetection: blockingReset,
        diagnostics,
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          ...(seedDeprecationHumanLine !== undefined ? [seedDeprecationHumanLine] : []),
          `${executionNoun} aborted: network reset signal detected (${blockingReset.status}).`,
          ...formatResetSectionHuman(blockingReset),
        ],
        true,
        capturedRootSeed,
      );
      return CLI_EXIT_CODES.RESET_DETECTED;
    }

    if (hasRpcOrSeedError(report) || missingEnvVar !== undefined) {
      const diagnostics = [
        ...seedDeprecationDiagnostics,
        ...resetAcceptedDiagnostics,
        ...toStructuredDiagnostics(report.diagnostics),
        ...missingEnvDiagnostic,
      ];
      const payload = {
        ok: false,
        command: parsed.command,
        mode,
        signed: false,
        submitted: false,
        exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
        network: report.network,
        resetAccepted: acceptedReset,
        ...(acceptedResetDetection !== undefined
          ? { resetDetection: acceptedResetDetection }
          : {}),
        ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
        summary: report.summary,
        diagnostics,
      };
      emitOutput(
        io,
        parsed.json,
        payload,
        [
          `${executionNoun} aborted due to incomplete RPC or seed state (${report.network}).`,
          ...diagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`),
        ],
        true,
        capturedRootSeed,
      );
      return CLI_EXIT_CODES.RPC_OR_IO_ERROR;
    }

    // Live execution requires an explicit evidence-store path (no implicit
    // default or environment fallback). Checked before Friendbot funding so
    // no external mutation happens without durable evidence to record it.
    if (!parsed.dryRun && parsed.evidenceStorePath === undefined) {
      const diagnostics: CliStructuredDiagnostic[] = [
        ...seedDeprecationDiagnostics,
        ...resetAcceptedDiagnostics,
        {
          severity: "error",
          phase: "cli",
          code: "EVIDENCE_STORE_PATH_REQUIRED",
          message: "Live seed execution requires --evidence-store <path>.",
        },
      ];
      emitOutput(
        io,
        parsed.json,
        {
          ok: false,
          command: parsed.command,
          mode,
          signed: false,
          submitted: false,
          exitCode: CLI_EXIT_CODES.USAGE_ERROR,
          network: report.network,
          resetAccepted: acceptedReset,
          ...(acceptedResetDetection !== undefined
            ? { resetDetection: acceptedResetDetection }
            : {}),
          ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
          summary: report.summary,
          diagnostics,
        },
        [
          `${executionNoun} aborted: live execution requires --evidence-store <path> (${report.network}).`,
          ...diagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`),
        ],
        true,
        capturedRootSeed,
      );
      return CLI_EXIT_CODES.USAGE_ERROR;
    }

    // Build unsigned transactions via existing @reseed-labs/stellar builders (dry-run preview only).
    const unsignedTransactions: readonly BuiltUnsignedStepOutput[] = parsed.dryRun
      ? await buildPendingUnsignedTransactions(plan, report, rpcClient, addresses)
      : [];

    // Evidence-store preflight (live only): construct and load BEFORE any
    // Friendbot request or executor mutation, so a corrupt, locked, or
    // inaccessible store fails closed without external side effects. The
    // same instance is reused for composition below; load() holds the
    // store lock only for the read itself. A missing file is valid
    // first-run empty history (store-defined).
    let preflightedEvidenceStore: ExecutorEvidenceStore | undefined;
    if (!parsed.dryRun) {
      const requiredEvidencePath = parsed.evidenceStorePath;
      if (requiredEvidencePath === undefined) {
        // Unreachable given the check above; fail closed regardless.
        preflightedEvidenceStore = undefined;
      } else {
        try {
          preflightedEvidenceStore = createEvidenceStore(requiredEvidencePath, plan.network);
          let history = await preflightedEvidenceStore.load();
          if (resolved.pathPayments.length > 0 && history.attempts.some((a) => a.stepKind === "pathPayment")) {
            if (!hasExecutorRpcCapability(rpcClient)) throw new Error("Path payment verification requires transaction RPC.");
            const unresolved = history.attempts.filter((a) => a.stepKind === "pathPayment" && isUnresolvedAttemptStage(a.stage));
            if (unresolved.length > 0) {
              const observer = createExecutorTransactionPortAdapter({
                network: plan.network, plan, addresses, reconciledSteps: [], evidenceStore: preflightedEvidenceStore, rpcClient,
              });
              for (const attempt of unresolved) {
                if ((await observer.observe(attempt.txHash)).outcome !== "success") break;
              }
              history = await preflightedEvidenceStore.load();
            }
            // Verify prior intent and settlement before funding or preparing any new resource.
            await verifyPathAttempts(plan, report.steps, addresses, history.attempts, rpcClient);
          }
        } catch (error) {
          const diagnostics: CliStructuredDiagnostic[] = [
            ...seedDeprecationDiagnostics,
            ...resetAcceptedDiagnostics,
            {
              severity: "error",
              phase: "cli",
              code:
                error instanceof ExecutorEvidenceStoreError
                  ? error.code
                  : "EVIDENCE_STORE_UNAVAILABLE",
              message: sanitizeCliText(
                error instanceof Error ? error.message : "Evidence store could not be loaded.",
                capturedRootSeed,
              ),
            },
          ];
          emitOutput(
            io,
            parsed.json,
            {
              ok: false,
              command: parsed.command,
              mode,
              signed: false,
              submitted: false,
              exitCode: CLI_EXIT_CODES.RPC_OR_IO_ERROR,
              network: report.network,
              resetAccepted: acceptedReset,
              ...(acceptedResetDetection !== undefined
                ? { resetDetection: acceptedResetDetection }
                : {}),
              ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
              summary: report.summary,
              friendbotExecutions: [],
              unsignedTransactions: [],
              diagnostics,
            },
            [
              `${executionNoun} aborted: evidence store could not be loaded (${report.network}).`,
              ...diagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`),
            ],
            true,
            capturedRootSeed,
          );
          return CLI_EXIT_CODES.RPC_OR_IO_ERROR;
        }
      }
    }

    let friendbotFailure = false;
    let remainingReport = report;

    if (!parsed.dryRun && resolved.poolOperations.length > 0) {
      const blocked = report.steps.find((step) => step.step.kind === "poolOperation" &&
        (step.status === "unknown" || step.action.kind === "poolOperation" && !parsed.allowPayments));
      if (blocked !== undefined) {
        const message = blocked.status === "unknown"
          ? "Pool identity or attempt history could not be verified. No provisioning was performed."
          : "Pool execution requires --allow-payments. No provisioning was performed.";
        emitOutput(io, parsed.json, { ok: false, command: parsed.command, exitCode: CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
          diagnostics: [{ severity: "error", phase: "cli", code: "POOL_EXECUTION_BLOCKED", path: blocked.step.path, message }] },
          [message], true, capturedRootSeed);
        return CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      }
    }

    if (!parsed.dryRun && resolved.clawbacks.length > 0) {
      const blocked = report.steps.find((step) => step.step.kind === "clawback" &&
        (step.status === "unknown" || step.action.kind === "clawback" && !parsed.allowPayments));
      if (blocked !== undefined) {
        const message = blocked.status === "unknown"
          ? "Clawback identity or attempt history could not be verified. No provisioning was performed."
          : "Clawback execution requires --allow-payments. No provisioning was performed.";
        emitOutput(io, parsed.json, {
          ok: false, command: parsed.command, exitCode: CLI_EXIT_CODES.RECONCILIATION_MISMATCH,
          diagnostics: [{ severity: "error", phase: "cli", code: "CLAWBACK_EXECUTION_BLOCKED",
            path: blocked.step.path, message }],
        }, [message], true, capturedRootSeed);
        return CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      }
    }

    if (!parsed.dryRun && resolved.offers.length > 0) {
      const blockedOffer = report.steps.find((step) => step.step.kind === "offer" &&
        (step.status === "unknown" || step.action.kind === "offer" && !parsed.allowPayments));
      if (blockedOffer !== undefined) {
        const message = blockedOffer.status === "unknown"
          ? "Offer identity or attempt history could not be verified. No provisioning was performed."
          : "Offer execution requires --allow-payments. No provisioning was performed.";
        const diagnostics: CliStructuredDiagnostic[] = [{
          severity: "error", phase: "cli", code: "OFFER_EXECUTION_BLOCKED",
          path: blockedOffer.step.path, message,
        }];
        emitOutput(io, parsed.json, {
          ok: false, command: parsed.command, exitCode: CLI_EXIT_CODES.RECONCILIATION_MISMATCH, diagnostics,
        }, [message], true, capturedRootSeed);
        return CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      }
    }

    if (!parsed.dryRun) {
      const fundSteps = report.steps.filter((s) => s.status === "missing" && s.action.kind === "fund");
      if (fundSteps.length > 0) {
        const friendbotClient = createFriendbotClient(
          plan.network,
          rpcClient,
          parsed.friendbotUrl,
        );
        for (const fundStep of fundSteps) {
          const targetPk = fundStep.resolvedTargetAddress;
          const alias =
            fundStep.step.kind === "account" ? fundStep.step.account.alias : fundStep.step.id;
          if (targetPk === undefined) {
            friendbotFailure = true;
            friendbotExecutions.push({
              stepId: fundStep.step.id,
              alias,
              status: "failed",
              error: "Target account address unavailable.",
            });
            continue;
          }
          try {
            if (preflightedEvidenceStore?.beginFriendbotFunding === undefined ||
              !(await preflightedEvidenceStore.beginFriendbotFunding(targetPk, fundStep.step.id,
                acceptedReset && previousCheckpoint?.ledgerId !== undefined && /^[0-9a-f]{64}$/.test(previousCheckpoint.ledgerId)
                  ? previousCheckpoint.ledgerId : undefined))) {
              throw new Error("A prior funding intent exists or durable funding evidence is unavailable. Review the evidence before retrying.");
            }
          } catch (error) {
            friendbotFailure = true;
            friendbotExecutions.push({ stepId: fundStep.step.id, alias, status: "failed",
              error: sanitizeCliText(error instanceof Error ? error.message : "Funding intent could not be recorded.", capturedRootSeed) });
            continue;
          }
          let fbRes: FriendbotFundingResult;
          try {
            fbRes = await friendbotClient.fundAccount(targetPk);
          } catch (err) {
            friendbotFailure = true;
            const detail =
              err instanceof Error ? err.message : "Friendbot funding request failed.";
            friendbotExecutions.push({
              stepId: fundStep.step.id,
              alias,
              status: "failed",
              error: sanitizeCliText(detail, capturedRootSeed),
            });
            continue;
          }

          if (fbRes.accountId !== targetPk) {
            friendbotFailure = true;
            friendbotExecutions.push({
              stepId: fundStep.step.id,
              alias,
              status: "failed",
              endpointUrl: fbRes.endpointUrl,
              attempts: fbRes.attempts,
              ...(fbRes.transactionHash !== undefined
                ? { transactionHash: fbRes.transactionHash }
                : {}),
              error: "Friendbot response accountId did not match requested public key.",
            });
            continue;
          }

          try {
            let verifiedEntry = await rpcClient.getAccountEntry(targetPk);
            // A successful faucet response can precede RPC ingestion. Poll only reads.
            if (deps.createRpcClient === undefined) {
              const deadline = Date.now() + 45_000;
              while (verifiedEntry === null && Date.now() < deadline) {
                await new Promise<void>((resolve) => setTimeout(resolve, 1500));
                verifiedEntry = await rpcClient.getAccountEntry(targetPk);
              }
            }
            if (verifiedEntry === null || verifiedEntry.accountId !== targetPk) {
              friendbotFailure = true;
              friendbotExecutions.push({
                stepId: fundStep.step.id,
                alias,
                status: "funded_unverified",
                endpointUrl: fbRes.endpointUrl,
                attempts: fbRes.attempts,
                ...(fbRes.transactionHash !== undefined
                  ? { transactionHash: fbRes.transactionHash }
                  : {}),
                error:
                  verifiedEntry === null
                    ? "Friendbot returned success, but account was not yet observed on ledger."
                    : "Observed ledger accountId did not match requested public key.",
              });
            } else {
              if (preflightedEvidenceStore.confirmFriendbotFunding === undefined) {
                throw new Error("Funding evidence cannot be confirmed.");
              }
              await preflightedEvidenceStore.confirmFriendbotFunding(targetPk, fbRes.transactionHash);
              friendbotExecutions.push({
                stepId: fundStep.step.id,
                alias,
                status: "funded_and_verified",
                endpointUrl: fbRes.endpointUrl,
                attempts: fbRes.attempts,
                ...(fbRes.transactionHash !== undefined
                  ? { transactionHash: fbRes.transactionHash }
                  : {}),
              });
            }
          } catch (verifyErr) {
            friendbotFailure = true;
            const detail =
              verifyErr instanceof Error
                ? verifyErr.message
                : "RPC verification failed after Friendbot funding.";
            friendbotExecutions.push({
              stepId: fundStep.step.id,
              alias,
              status: "funded_unverified",
              endpointUrl: fbRes.endpointUrl,
              attempts: fbRes.attempts,
              ...(fbRes.transactionHash !== undefined
                ? { transactionHash: fbRes.transactionHash }
                : {}),
              error: `Friendbot accepted request, but RPC verification failed: ${sanitizeCliText(detail, capturedRootSeed)}`,
            });
          }
        }

        // Re-verify ledger state cleanly if any Friendbot accounts were funded.
        const predictedForRemaining = await resolveClaimableIds(plan, addresses, rpcClient, claimableStore);
        remainingReport = await reconcileExecutionPlan(plan, rpcClient, {
          ...(rootSeed !== undefined ? { rootSeed } : {}),
          ...(offerEvidence !== undefined ? offerEvidence : {}),
          ...(poolEvidence !== undefined ? poolEvidence : {}),
          ...(clawbackEvidence !== undefined ? clawbackEvidence : {}),
      ...(sponsorshipEvidence !== undefined ? sponsorshipEvidence : {}),
      ...(sponsorshipRevocationEvidence !== undefined ? {
        authorizedSponsorshipRevocations: new Set(sponsorshipRevocationEvidence.authorizedSponsorshipRevocations.keys()),
        completedSponsorshipRevocations: sponsorshipRevocationEvidence.completedSponsorshipRevocations } : {}),
          ...(predictedForRemaining.ids.size > 0
            ? { predictedClaimableBalanceIds: predictedForRemaining.ids }
            : {}),
          confirmedClaimableBalanceSteps: predictedForRemaining.confirmed,
      claimableCreationTimes: predictedForRemaining.creationTimes,
          ...(previousCheckpoint !== undefined ? { previousCheckpoint } : {}),
        });
      }
    }

    if (!parsed.dryRun) {
      // ---- Live execution pipeline (Gate F -> composition -> run -> verify) ----
      const liveDiagnostics: CliStructuredDiagnostic[] = [
        ...seedDeprecationDiagnostics,
        ...resetAcceptedDiagnostics,
        ...toStructuredDiagnostics(remainingReport.diagnostics),
        ...missingEnvDiagnostic,
        ...(remainingReport.resetDetection !== undefined
          ? toStructuredDiagnostics(remainingReport.resetDetection.diagnostics)
          : []),
      ];
      const hasPaymentSteps = plan.steps.some((s) => s.kind === "payment" || s.kind === "pathPayment");
      const emitLive = (
        exitCode: CliExitCode,
        signed: boolean,
        submitted: boolean,
        extra: Record<string, unknown>,
        humanLines: readonly string[],
      ): CliExitCode => {
        emitOutput(
          io,
          parsed.json,
          {
            ok: exitCode === CLI_EXIT_CODES.SUCCESS,
            command: parsed.command,
            mode,
            signed,
            submitted,
            exitCode,
            network: remainingReport.network,
            resetAccepted: acceptedReset,
            ...(acceptedResetDetection !== undefined
              ? { resetDetection: acceptedResetDetection }
              : {}),
            ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
            summary: remainingReport.summary,
            friendbotExecutions,
            unsignedTransactions: [],
            ...extra,
            diagnostics: liveDiagnostics,
          },
          humanLines,
          exitCode !== CLI_EXIT_CODES.SUCCESS,
          capturedRootSeed,
        );
        return exitCode;
      };
      const diagLines = (): string[] =>
        liveDiagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`);

      // Gate F, evaluated on the refreshed (post-funding) report. An accepted
      // reset (derived from the initial report against the same baseline)
      // bypasses only this reset-status check; every other Gate F rule stands.
      const refreshedReset = remainingReport.resetDetection;
      if (
        refreshedReset !== undefined &&
        isResetBlockingStatus(refreshedReset) &&
        !acceptedReset
      ) {
        return emitLive(
          CLI_EXIT_CODES.RESET_DETECTED,
          false,
          false,
          { resetDetection: refreshedReset },
          [
            `${executionNoun} aborted: network reset signal detected (${refreshedReset.status}).`,
            ...diagLines(),
          ],
        );
      }
      if (hasRpcOrSeedError(remainingReport)) {
        return emitLive(CLI_EXIT_CODES.RPC_OR_IO_ERROR, false, false, {}, [
          `${executionNoun} aborted due to incomplete RPC or seed state (${remainingReport.network}).`,
          ...diagLines(),
        ]);
      }
      if (friendbotExecutions.some((e) => e.status !== "funded_and_verified")) {
        for (const execution of friendbotExecutions.filter(
          (e) => e.status !== "funded_and_verified",
        )) {
          liveDiagnostics.push({
            severity: "error",
            phase: "cli",
            code: "FRIENDBOT_NOT_VERIFIED",
            message: `Friendbot funding for step "${execution.stepId}" is ${execution.status}; refusing to compose execution.`,
          });
        }
        return emitLive(CLI_EXIT_CODES.RPC_OR_IO_ERROR, false, false, {}, [
          `${executionNoun} aborted: Friendbot funding was not verified on-ledger for every funded account.`,
          ...diagLines(),
        ]);
      }
      const gateFBlockingSteps = remainingReport.steps.filter(
        (s) =>
          (s.status === "unknown" &&
            s.step.kind !== "payment" &&
            s.step.kind !== "pathPayment") ||
          (s.step.kind !== "asset" &&
            (s.status === "missing" || s.status === "drifted") &&
            s.action.kind === "none"),
      );
      if (gateFBlockingSteps.length > 0) {
        liveDiagnostics.push({
          severity: "error",
          phase: "cli",
          code: "BLOCKING_UNRESOLVED_RESOURCES",
          message: `${String(gateFBlockingSteps.length)} resource(s) are unknown or unactionable (missing/drifted with action=none) and cannot be resolved safely.`,
        });
        return emitLive(CLI_EXIT_CODES.RECONCILIATION_MISMATCH, false, false, {}, [
          `${executionNoun} aborted: blocking unresolved resources remain after funding.`,
          ...diagLines(),
        ]);
      }
      if (!hasExecutorRpcCapability(rpcClient)) {
        liveDiagnostics.push({
          severity: "error",
          phase: "cli",
          code: "EXECUTOR_RPC_CAPABILITY_MISSING",
          message:
            "RPC client does not expose the executor capabilities (network, account entry/summary, send, get-transaction-status); refusing to compose execution.",
        });
        return emitLive(CLI_EXIT_CODES.RPC_OR_IO_ERROR, false, false, {}, [
          `${executionNoun} aborted: RPC client lacks executor capabilities.`,
          ...diagLines(),
        ]);
      }
      if (preflightedEvidenceStore === undefined) {
        // Unreachable given the pre-funding preflight; fail closed regardless.
        liveDiagnostics.push({
          severity: "error",
          phase: "cli",
          code: "EVIDENCE_STORE_UNAVAILABLE",
          message: "Evidence store was not preflighted; refusing to compose execution.",
        });
        return emitLive(CLI_EXIT_CODES.RPC_OR_IO_ERROR, false, false, {}, [...diagLines()]);
      }

      const predictedForComposition = await resolveClaimableIds(plan, addresses, rpcClient, claimableStore);

      let composition: ExecutorComposition;
      try {
        composition = createExecutorComposition({
          plan,
          reconciliation: { network: remainingReport.network, steps: remainingReport.steps },
          addresses,
          rpcClient,
          evidenceStore: preflightedEvidenceStore,
          ...(offerEvidence !== undefined ? { offerEvidence } : {}),
          ...(poolEvidence !== undefined ? { poolEvidence } : {}),
          ...(clawbackEvidence !== undefined ? { clawbackEvidence } : {}),
          ...(sponsorshipEvidence !== undefined ? { sponsorshipEvidence } : {}),
          ...(sponsorshipRevocationEvidence !== undefined ? { sponsorshipRevocationEvidence } : {}),
          ...(rootSeed !== undefined ? { rootSeed } : {}),
          policy: {
            allowPayments: parsed.allowPayments,
            deliberatePaymentReauthorization: parsed.allowPayments,
            authorizedUnmatchedPaymentHistories: [],
          },
          ...(plan.manifest.accounts[0]?.alias !== undefined
            ? { fallbackSacSourceAlias: plan.manifest.accounts[0].alias }
            : {}),
          ...(predictedForComposition.ids.size > 0
            ? { predictedClaimableBalanceIds: predictedForComposition.ids }
            : {}),
        });
      } catch (error) {
        const code =
          error instanceof ExecutionRequestMappingError ||
          error instanceof ExecutorTransactionAdapterError ||
          error instanceof ExecutorCompositionError
            ? error.code
            : "EXECUTOR_COMPOSITION_FAILED";
        const exitCode =
          error instanceof ExecutionRequestMappingError
            ? CLI_EXIT_CODES.VALIDATION_ERROR
            : CLI_EXIT_CODES.RPC_OR_IO_ERROR;
        liveDiagnostics.push({
          severity: "error",
          phase: "cli",
          code,
          message: sanitizeCliText(
            error instanceof Error ? error.message : "Executor composition failed.",
            capturedRootSeed,
          ),
        });
        return emitLive(exitCode, false, false, {}, [
          `${executionNoun} aborted: executor composition failed.`,
          ...diagLines(),
        ]);
      }

      const runResult = await composition.run();

      let attemptsAfter: readonly TransactionAttemptEvidence[] | undefined;
      let evidenceReloadError: string | undefined;
      try {
        attemptsAfter = await composition.loadAttempts();
      } catch (error) {
        evidenceReloadError = sanitizeCliText(
          error instanceof Error ? error.message : "Evidence reload failed.",
          capturedRootSeed,
        );
      }
      let postReport: ReconciliationReport | undefined;
      let pathPayments: Awaited<ReturnType<typeof verifyPathAttempts>> = [];
      try {
        if (attemptsAfter && resolved.pathPayments.length > 0) {
          try {
            pathPayments = await verifyPathAttempts(plan, remainingReport.steps, addresses, attemptsAfter, rpcClient);
          } catch {
            evidenceReloadError = "Path settlement could not be verified. Retain the original evidence and inspect the transaction before proceeding.";
          }
        }
        const predictedForPost = await resolveClaimableIds(plan, addresses, rpcClient, claimableStore);
        const verifiedOfferResults = attemptsAfter !== undefined && plan.steps.some((step) => step.kind === "offer")
          ? await loadVerifiedOfferResults(plan, addresses, {
              version: 1,
              network: plan.network,
              networkPassphrase: getExpectedPassphrase(plan.network),
              attempts: attemptsAfter,
            }, rpcClient)
          : undefined;
        const postPoolEvidence = attemptsAfter !== undefined && resolved.poolOperations.length > 0
          ? await loadPoolEvidence(plan, addresses, {
              version: 1, network: plan.network, networkPassphrase: getExpectedPassphrase(plan.network),
              attempts: attemptsAfter,
            }, rpcClient)
          : undefined;
        const postClawbackEvidence = attemptsAfter !== undefined && resolved.clawbacks.length > 0
          ? await loadClawbackEvidence(plan, addresses, predictedForPost.ids, {
              version: 1, network: plan.network, networkPassphrase: getExpectedPassphrase(plan.network),
              attempts: attemptsAfter,
            }, rpcClient, predictedForPost.confirmed)
          : undefined;
        const postSponsorshipEvidence = attemptsAfter !== undefined && plan.steps.some((step) => step.sponsorship !== undefined)
          ? await loadSponsorshipEvidence(plan, addresses, { version: 1, network: plan.network,
              networkPassphrase: getExpectedPassphrase(plan.network), attempts: attemptsAfter }, rpcClient)
          : undefined;
        const postRevocationEvidence = attemptsAfter !== undefined && postSponsorshipEvidence !== undefined &&
          plan.steps.some((step) => step.kind === "sponsorshipRevocation")
          ? await loadSponsorshipRevocationEvidence(plan, addresses, { version: 1, network: plan.network,
              networkPassphrase: getExpectedPassphrase(plan.network), attempts: attemptsAfter }, postSponsorshipEvidence, rpcClient)
          : undefined;
        postReport = await reconcileExecutionPlan(plan, rpcClient, {
          ...(postRevocationEvidence !== undefined ? {
            authorizedSponsorshipRevocations: new Set(postRevocationEvidence.authorizedSponsorshipRevocations.keys()),
            completedSponsorshipRevocations: postRevocationEvidence.completedSponsorshipRevocations } : {}),
          ...(postSponsorshipEvidence !== undefined ? postSponsorshipEvidence : {}),
          ...(rootSeed !== undefined ? { rootSeed } : {}),
          ...(verifiedOfferResults !== undefined ? { verifiedOfferResults } : {}),
          ...(postPoolEvidence !== undefined ? postPoolEvidence : {}),
          ...(postClawbackEvidence !== undefined ? postClawbackEvidence : {}),
          ...(predictedForPost.ids.size > 0
            ? { predictedClaimableBalanceIds: predictedForPost.ids }
            : {}),
          confirmedClaimableBalanceSteps: predictedForPost.confirmed,
          claimableCreationTimes: predictedForPost.creationTimes,
          ...(previousCheckpoint !== undefined ? { previousCheckpoint } : {}),
        });
      } catch {
        postReport = undefined;
      }

      const ordinary =
        attemptsAfter !== undefined
          ? evaluatePaymentDischarge({
              plan,
              paymentIdentities: composition.paymentIdentities,
              attempts: attemptsAfter,
            })
          : undefined;
      const discharge = ordinary && resolved.pathPayments.length > 0 ? {
        applicable: true,
        discharged: (!ordinary.applicable || ordinary.discharged) && pathPayments.length === resolved.pathPayments.length &&
          pathPayments.every((payment) => payment.discharged),
        payments: [...ordinary.payments, ...pathPayments],
      } : ordinary;
      const nonPaymentPresent =
        postReport !== undefined &&
        postReport.steps
          .filter((s) => s.step.kind !== "payment" && s.step.kind !== "pathPayment")
          .every((s) => s.status === "present");
      const unresolvedAttempts =
        attemptsAfter?.some((a) => isUnresolvedAttemptStage(a.stage)) ?? false;
      const ledgerConverged =
        postReport !== undefined &&
        postReport.summary.missing === 0 &&
        postReport.summary.drifted === 0 &&
        postReport.summary.unknown === 0;
      // Factual signed/submitted derivation: a step counts as signed when
      // preparation produced a transaction for it (txHash present, a submit
      // outcome recorded, success reached, or the run halted at/after the
      // submit phase which is only reached post-prepare). Submission counts
      // only on trustworthy send evidence: a returned submit outcome, or a
      // phase-"submit" halt carrying the adapter's factual post-send outcome.
      // A bare halt phase name is never proof the send RPC was invoked
      // (authorization/evidence failures halt there before sending).
      const signedAny =
        runResult.stepResults.some(
          (r) =>
            r.txHash !== undefined ||
            r.submitOutcome !== undefined ||
            r.execution === "succeeded",
        ) ||
        runResult.halt?.phase === "submit" ||
        runResult.halt?.phase === "observe";
      const submittedAny =
        runResult.stepResults.some((r) => r.submitOutcome !== undefined) ||
        (runResult.halt?.phase === "submit" && runResult.halt.outcome !== undefined);

      let exitCode: CliExitCode;
      if (evidenceReloadError !== undefined || postReport === undefined) {
        exitCode = CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      } else if (isResetBlockingStatus(postReport.resetDetection) && !acceptedReset) {
        exitCode = CLI_EXIT_CODES.RESET_DETECTED;
      } else if (hasRpcOrSeedError(postReport)) {
        exitCode = CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      } else if (runResult.status === "aborted") {
        exitCode = CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      } else if (runResult.halted) {
        exitCode =
          runResult.halt?.code === "UNSUPPORTED_OPERATION" ||
          runResult.halt?.code === "MULTI_REQUEST_STEP"
            ? CLI_EXIT_CODES.UNSUPPORTED_EXECUTION
            : CLI_EXIT_CODES.RPC_OR_IO_ERROR;
      } else if (
        !nonPaymentPresent ||
        unresolvedAttempts ||
        (discharge?.applicable === true && !discharge.discharged)
      ) {
        exitCode = CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      } else {
        exitCode = CLI_EXIT_CODES.SUCCESS;
      }

      for (const d of runResult.diagnostics) {
        liveDiagnostics.push({
          severity: d.severity,
          phase: d.phase,
          code: d.code,
          ...(d.path !== undefined ? { path: d.path } : {}),
          message: d.message,
        });
      }
      if (runResult.halt !== undefined) {
        liveDiagnostics.push({
          severity: "error",
          phase: "executor",
          code: runResult.halt.code,
          message: runResult.halt.message,
        });
      }
      if (evidenceReloadError !== undefined) {
        liveDiagnostics.push({
          severity: "error",
          phase: "cli",
          code: "EVIDENCE_RELOAD_FAILED",
          message: evidenceReloadError,
        });
      }
      if (postReport !== undefined) {
        liveDiagnostics.push(...toStructuredDiagnostics(postReport.diagnostics));
      }

      let checkpointWrittenTo: string | undefined;
      const writePath = parsed.writeCheckpointPath;
      if (writePath !== undefined) {
        // ADR-0007 D6.4 checkpoint-promotion eligibility. Payment steps stay
        // canonically `unknown` in reconciliation; for promotion only, that
        // status is discharged when every payment step has verified terminal
        // success evidence for its exact current identity (this run or prior
        // recorded lineage, via evaluatePaymentDischarge over reloaded
        // validated attempts) and every non-payment step verifies present.
        // Exit SUCCESS already implies most conditions; each is re-checked
        // explicitly (defense in depth) before any file is touched.
        const allUnknownStepsArePayments =
          postReport !== undefined &&
          postReport.steps.every((s) => s.status !== "unknown" || s.step.kind === "payment" || s.step.kind === "pathPayment");
        const everyPaymentStepUnknown =
          postReport !== undefined &&
          hasPaymentSteps &&
          postReport.steps
            .filter((s) => s.step.kind === "payment" || s.step.kind === "pathPayment")
            .every((s) => s.status === "unknown");
        const paymentDischargeSatisfied =
          !hasPaymentSteps ||
          (everyPaymentStepUnknown && discharge?.applicable === true && discharge.discharged);
        const checkpointEligible =
          exitCode === CLI_EXIT_CODES.SUCCESS &&
          postReport !== undefined &&
          postReport.currentCheckpoint !== undefined &&
          !hasRpcOrSeedError(postReport) &&
          !(isResetBlockingStatus(postReport.resetDetection) && !acceptedReset) &&
          postReport.resetDetection?.status !== "inconclusive" &&
          nonPaymentPresent &&
          allUnknownStepsArePayments &&
          paymentDischargeSatisfied &&
          !unresolvedAttempts;
        if (checkpointEligible && postReport?.currentCheckpoint !== undefined) {
          await writeCheckpointJsonFile(writePath, postReport.currentCheckpoint);
          checkpointWrittenTo = writePath;
        } else {
          const checkpointSkipReason =
            hasPaymentSteps && discharge?.applicable === true && !discharge.discharged
              ? "payment evidence discharge is incomplete: every payment step requires verified terminal-success evidence for its exact current identity (from this run or prior recorded lineage), while canonical payment status remains 'unknown'"
              : unresolvedAttempts
                ? "unresolved transaction attempts remain after evidence reload"
                : evidenceReloadError !== undefined ||
                    postReport === undefined ||
                    postReport.currentCheckpoint === undefined
                  ? "post-execution verification or evidence reload was incomplete"
                  : postReport.resetDetection?.status === "inconclusive"
                    ? "reset verification is inconclusive"
                    : hasRpcOrSeedError(postReport)
                      ? "RPC or root-seed errors occurred during post-execution verification"
                      : isResetBlockingStatus(postReport.resetDetection) && !acceptedReset
                        ? "a blocking network reset remains unaccepted"
                        : !nonPaymentPresent || !allUnknownStepsArePayments
                          ? "non-payment resources did not all verify present after execution"
                          : "RPC observations, reconciliation state, or reset verification was incomplete or unknown";
          liveDiagnostics.push({
            severity: "warning",
            phase: "cli",
            code: "CHECKPOINT_WRITE_SKIPPED",
            message: `Skipped writing checkpoint: ${checkpointSkipReason}.`,
          });
        }
      }

      const reportForPayload = postReport ?? remainingReport;
      return emitLive(
        exitCode,
        signedAny,
        submittedAny,
        {
          summary: reportForPayload.summary,
          ...(reportForPayload.currentCheckpoint !== undefined ? { currentCheckpoint: reportForPayload.currentCheckpoint } : {}),
          execution: {
            status: runResult.status,
            halted: runResult.halted,
            stepResults: runResult.stepResults,
            recoveryObservations: runResult.recoveryObservations,
          },
          ...(runResult.halt !== undefined ? { halt: runResult.halt } : {}),
          verification: {
            nonPaymentStepsPresent: nonPaymentPresent,
            paymentEvidenceDischarge: discharge ?? {
              applicable: hasPaymentSteps,
              discharged: false,
              payments: [],
            },
            ledgerConverged,
          },
          steps: reportForPayload.steps.map((s) => ({
            id: s.step.id,
            kind: s.step.kind,
            path: s.step.path,
            status: s.status,
            action: s.action.kind,
            reasons: s.reasons,
            ...(s.resolvedTargetAddress !== undefined
              ? { targetAddress: s.resolvedTargetAddress }
              : {}),
          })),
          actions: reportForPayload.actions,
          // Accepted resets keep the initial evidence under `resetDetection`
          // (from the emitLive base payload); the later observation, when
          // present, is additive-only under its own field name.
          ...(acceptedResetDetection !== undefined
            ? postReport?.resetDetection !== undefined
              ? { postExecutionResetDetection: postReport.resetDetection }
              : {}
            : postReport?.resetDetection !== undefined
              ? { resetDetection: postReport.resetDetection }
              : {}),
          ...(checkpointWrittenTo !== undefined ? { checkpointWrittenTo } : {}),
        },
        [
          `${executionNoun} (live, signed=${String(signedAny)}, submitted=${String(submittedAny)}, network=${reportForPayload.network}): execution=${runResult.status}, present=${String(reportForPayload.summary.present)}, missing=${String(reportForPayload.summary.missing)}, drifted=${String(reportForPayload.summary.drifted)}, unknown=${String(reportForPayload.summary.unknown)}.`,
          ...(exitCode === CLI_EXIT_CODES.SUCCESS && hasPaymentSteps
            ? [
                "Execution succeeded: non-payment resources verified present and payment evidence discharged for checkpoint promotion only. Payment steps remain unknown in canonical reconciliation (balance-unverifiable) — exact transaction evidence discharges the promotion requirement, not ledger convergence.",
              ]
            : []),
          ...friendbotExecutions.map(
            (f) =>
              `  - Friendbot ${f.stepId}: ${f.status}${f.error !== undefined ? ` (${f.error})` : ""}`,
          ),
          ...diagLines(),
        ],
      );
    }

    const failedUnsignedBuilds = unsignedTransactions.filter((u) => u.status === "failed");
    const blockingUnresolvedSteps = remainingReport.steps.filter(
      (s) =>
        // Path payments are payment-family: unknown is their terminal
        // reconciled state (settlement is unprovable from balances), so
        // they never block the dry-run tail on their own.
        (s.status === "unknown" && s.step.kind !== "pathPayment") ||
        (s.step.kind !== "asset" &&
          (s.status === "missing" || s.status === "drifted") &&
          s.action.kind === "none"),
    );

    const allDiagnostics: CliStructuredDiagnostic[] = [
      ...seedDeprecationDiagnostics,
      ...toStructuredDiagnostics(remainingReport.diagnostics),
      ...missingEnvDiagnostic,
      ...(remainingReport.resetDetection !== undefined
        ? toStructuredDiagnostics(remainingReport.resetDetection.diagnostics)
        : []),
      ...failedUnsignedBuilds.map((f) => ({
        severity: "error",
        phase: "cli",
        code: "UNSIGNED_TX_BUILD_FAILED",
        path: f.path,
        message: `Unsigned transaction builder failed for "${f.stepId}": ${f.reason ?? "Unknown error"}`,
      })),
    ];

    let exitCode: CliExitCode;
    if (isResetBlockingStatus(remainingReport.resetDetection)) {
      exitCode = CLI_EXIT_CODES.RESET_DETECTED;
    } else if (friendbotFailure || hasRpcOrSeedError(remainingReport)) {
      exitCode = CLI_EXIT_CODES.RPC_OR_IO_ERROR;
    } else if (failedUnsignedBuilds.length > 0) {
      exitCode = failedUnsignedBuilds.some((f) => f.errorCode === "VALIDATION_ERROR")
        ? CLI_EXIT_CODES.VALIDATION_ERROR
        : CLI_EXIT_CODES.RPC_OR_IO_ERROR;
    } else if (blockingUnresolvedSteps.length > 0) {
      exitCode = CLI_EXIT_CODES.RECONCILIATION_MISMATCH;
      allDiagnostics.push({
        severity: "error",
        phase: "cli",
        code: "BLOCKING_UNRESOLVED_RESOURCES",
        message: `${String(blockingUnresolvedSteps.length)} resource(s) are unknown or unactionable (missing/drifted with action=none) and cannot be resolved safely.`,
      });
    } else {
      // Dry-run tail: live execution returned earlier with its own exit
      // semantics, so reaching here with no blocking condition is success.
      exitCode = CLI_EXIT_CODES.SUCCESS;
    }

    // Dry-run never writes checkpoints; a requested write is explicitly skipped.
    if (parsed.writeCheckpointPath !== undefined) {
      const hasPaymentSteps = plan.steps.some((s) => s.kind === "payment" || s.kind === "pathPayment");
      allDiagnostics.push({
        severity: "warning",
        phase: "cli",
        code: "CHECKPOINT_WRITE_SKIPPED",
        message:
          hasPaymentSteps && exitCode === CLI_EXIT_CODES.SUCCESS
            ? "Skipped writing checkpoint: dry-run mode never writes checkpoints; payment checkpoint promotion additionally requires ADR-0007 D6.4 discharge in a live run, and canonical payment status remains 'unknown'."
            : "Skipped writing checkpoint because RPC observations, reconciliation state, or reset verification was incomplete or unknown.",
      });
    }

    const preview = buildExecutionPlanPreview(plan, remainingReport.steps);
    const payload = {
      ok: exitCode === CLI_EXIT_CODES.SUCCESS,
      command: parsed.command,
      mode,
      signed: false,
      submitted: false,
      exitCode,
      network: remainingReport.network,
      ...(safeRpcUrl !== undefined ? { rpcUrl: safeRpcUrl } : {}),
      summary: remainingReport.summary,
      preview,
      friendbotExecutions,
      unsignedTransactions,
      ...(remainingReport.currentCheckpoint !== undefined
        ? { currentCheckpoint: remainingReport.currentCheckpoint }
        : {}),
      ...(remainingReport.resetDetection !== undefined
        ? { resetDetection: remainingReport.resetDetection }
        : {}),
      diagnostics: allDiagnostics,
    };

    const humanLines = [
      `${executionNoun} (${mode}, signed=false, submitted=false, network=${remainingReport.network}): present=${String(remainingReport.summary.present)}, missing=${String(remainingReport.summary.missing)}, drifted=${String(remainingReport.summary.drifted)}, unknown=${String(remainingReport.summary.unknown)}.`,
      ...formatExecutionPlanPreview(preview),
      ...friendbotExecutions.map(
        (f) =>
          `  - Friendbot ${f.stepId}: ${f.status}${f.error !== undefined ? ` (${f.error})` : ""}`,
      ),
      ...unsignedTransactions.map(
        (u) =>
          `  - Unsigned ${u.actionKind} (${u.stepId}): ${u.status} (${String(u.transactions.length)} tx)${u.reason !== undefined ? ` — ${u.reason}` : ""}`,
      ),
      ...allDiagnostics.map((d) => `  [${d.severity}:${d.code}] ${d.message}`),
    ];
    emitOutput(
      io,
      parsed.json,
      payload,
      humanLines,
      exitCode !== CLI_EXIT_CODES.SUCCESS,
      capturedRootSeed,
    );
    return exitCode;
  } catch (err) {
    const cliErr = mapCaughtErrorToCliError(err, capturedRootSeed);
    // Parser-level failures never set activeCommand; fall back to the
    // safely pre-scanned attempted command so `seed` parse rejections
    // still carry the deprecation warning. Error code/message/exit
    // code are preserved unchanged.
    const isSeedAttempt =
      activeCommand === "seed" ||
      (activeCommand === undefined && attemptedCommand === "seed");
    const payload = {
      ok: false,
      ...(activeCommand !== undefined ? { command: activeCommand } : {}),
      exitCode: cliErr.exitCode,
      error: {
        code: cliErr.errorCode,
        message: cliErr.message,
      },
      diagnostics:
        isSeedAttempt
          ? [
              {
                severity: "warning",
                phase: "cli",
                code: "SEED_DEPRECATED",
                message: "'reseed seed' is deprecated; use 'reseed apply' instead.",
              },
            ]
          : [],
    };
    emitOutput(
      io,
      jsonRequested,
      payload,
      [
        `Error [${cliErr.errorCode}]: ${cliErr.message}`,
        ...(isSeedAttempt
          ? ["  [warning:SEED_DEPRECATED] 'reseed seed' is deprecated; use 'reseed apply' instead."]
          : []),
      ],
      true,
      capturedRootSeed,
    );
    return cliErr.exitCode;
  }
}
