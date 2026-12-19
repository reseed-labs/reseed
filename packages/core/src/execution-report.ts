export interface ExecutionReportStep {
  readonly id: string;
  readonly kind?: string;
  readonly status?: string;
  readonly execution?: string;
  readonly transactionHash?: string;
}

export interface ExecutionReport {
  readonly version: 1;
  readonly command: "apply" | "seed";
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly exitCode: number;
  readonly network?: string;
  readonly mode?: string;
  readonly signed?: boolean;
  readonly submitted?: boolean;
  readonly ledger?: { readonly sequence?: number; readonly protocolVersion?: string; readonly closeTime?: string };
  readonly steps: readonly ExecutionReportStep[];
  readonly diagnosticCodes: readonly string[];
  readonly funding: readonly { readonly stepId: string; readonly status: string; readonly transactionHash?: string }[];
  readonly recovery: readonly { readonly transactionHash: string; readonly outcome: string }[];
  readonly halt?: { readonly phase?: string; readonly code?: string; readonly stepId?: string };
}

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function token(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value) ? value : undefined;
}

/** Produce a public report from CLI results using an explicit field allowlist. */
export function buildExecutionReport(input: {
  readonly command: "apply" | "seed";
  readonly payload: unknown;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationMs: number;
  readonly exitCode: number;
}): ExecutionReport {
  const data = object(input.payload);
  const observed = Array.isArray(data["steps"]) ? data["steps"] : [];
  const execution = object(data["execution"]);
  const results = Array.isArray(execution["stepResults"]) ? execution["stepResults"] : [];
  const byId = new Map(results.map((item: unknown) => [object(item)["stepId"], object(item)]));
  const ids = new Set<unknown>([...observed.map((item: unknown) => object(item)["id"]), ...byId.keys()]);
  const steps: ExecutionReportStep[] = [];
  for (const id of ids) {
    const safeId = token(id);
    if (safeId === undefined) continue;
    const state = object(observed.find((item: unknown) => object(item)["id"] === id));
    const result = byId.get(id) ?? {};
    const kind = token(state["kind"] ?? result["stepKind"]);
    const status = token(state["status"]);
    const executionStatus = token(result["execution"]);
    const hash = result["txHash"];
    steps.push({ id: safeId, ...(kind ? { kind } : {}), ...(status ? { status } : {}),
      ...(executionStatus ? { execution: executionStatus } : {}),
      ...(typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? { transactionHash: hash } : {}) });
  }
  const diagnostics = Array.isArray(data["diagnostics"]) ? data["diagnostics"] : [];
  const codes = diagnostics.map((item: unknown) => object(item)["code"])
    .filter((code): code is string => typeof code === "string" && /^[A-Z0-9_]+$/.test(code));
  const errorCode = object(data["error"])["code"];
  if (typeof errorCode === "string" && /^[A-Z0-9_]+$/.test(errorCode)) codes.push(errorCode);
  const checkpoint = object(data["currentCheckpoint"]);
  const sequence = checkpoint["ledgerSequence"];
  const protocol = checkpoint["protocolVersion"];
  const closeTime = checkpoint["closeTime"];
  const ledger = {
    ...(typeof sequence === "number" && Number.isSafeInteger(sequence) ? { sequence } : {}),
    ...(typeof protocol === "string" && /^\d+$/.test(protocol) ? { protocolVersion: protocol } : {}),
    ...(typeof closeTime === "string" && /^\d+$/.test(closeTime) ? { closeTime } : {}),
  };
  const funding: ExecutionReport["funding"][number][] = [];
  for (const item of Array.isArray(data["friendbotExecutions"]) ? data["friendbotExecutions"] : []) {
    const entry = object(item);
    const stepId = token(entry["stepId"]);
    const status = token(entry["status"]);
    const hash = entry["transactionHash"];
    if (stepId && status) funding.push({ stepId, status,
      ...(typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) ? { transactionHash: hash } : {}) });
  }
  const recovery: ExecutionReport["recovery"][number][] = [];
  for (const item of Array.isArray(execution["recoveryObservations"]) ? execution["recoveryObservations"] : []) {
    const entry = object(item);
    const hash = entry["txHash"];
    const outcome = token(entry["outcome"]);
    if (typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) && outcome) recovery.push({ transactionHash: hash, outcome });
  }
  const halt = object(data["halt"]);
  const phase = token(halt["phase"]);
  const code = token(halt["code"]);
  const stepId = token(halt["stepId"]);
  const network = token(data["network"]);
  const mode = token(data["mode"]);
  return { version: 1, command: input.command, startedAt: input.startedAt, completedAt: input.completedAt,
    durationMs: Math.max(0, Math.round(input.durationMs)), exitCode: input.exitCode,
    ...(network ? { network } : {}), ...(mode ? { mode } : {}),
    ...(typeof data["signed"] === "boolean" ? { signed: data["signed"] } : {}),
    ...(typeof data["submitted"] === "boolean" ? { submitted: data["submitted"] } : {}),
    ...(Object.keys(ledger).length ? { ledger } : {}), steps, funding, recovery, diagnosticCodes: [...new Set(codes)],
    ...(phase || code || stepId ? { halt: { ...(phase ? { phase } : {}), ...(code ? { code } : {}), ...(stepId ? { stepId } : {}) } } : {}) };
}
