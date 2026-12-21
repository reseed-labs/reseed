import { createHash } from "node:crypto";
import { validateAttemptHistory, type ExecutionPlan, type ExecutionPlanStep,
  type ExecutorAttemptHistory } from "@reseed-labs/core";
import { deriveLiquidityPoolIdentity, parseStellarAmountString, verifyPoolOperationEvidence, type ClassicAssetRef, type PoolOperationInput,
  type TransactionObservationResult } from "@reseed-labs/stellar";

export interface PoolExecutionEvidence {
  readonly authorizedPoolSteps: ReadonlySet<string>;
  readonly completedPoolSteps: ReadonlySet<string>;
}
export function resolvePoolIntent(step: Extract<ExecutionPlanStep, { kind: "poolOperation" }> , addresses: ReadonlyMap<string, string>):
  { account: string; operation: PoolOperationInput } | undefined {
  const account = addresses.get(step.operation.account);
  const asset = (ref: typeof step.operation.resolvedPool.firstAsset): ClassicAssetRef | undefined => {
    if (ref.kind === "native") return { type: "native" };
    const issuer = addresses.get(ref.asset.issuer);
    return issuer === undefined ? undefined : { type: "issued", code: ref.asset.code, issuer };
  };
  const first = asset(step.operation.resolvedPool.firstAsset), second = asset(step.operation.resolvedPool.secondAsset);
  if (account === undefined || first === undefined || second === undefined) return undefined;
  const { poolId } = deriveLiquidityPoolIdentity(first, second);
  const op = step.operation;
  return { account, operation: op.type === "deposit"
    ? { kind: "liquidityPoolDeposit", poolId, maxAmountA: op.maxAmountA, maxAmountB: op.maxAmountB,
      minPrice: { n: Number(op.minPrice.numerator), d: Number(op.minPrice.denominator) },
      maxPrice: { n: Number(op.maxPrice.numerator), d: Number(op.maxPrice.denominator) } }
    : { kind: "liquidityPoolWithdraw", poolId, amount: op.amount, minAmountA: op.minAmountA, minAmountB: op.minAmountB } };
}
export function poolFingerprint(network: ExecutionPlan["network"], alias: string, account: string, operation: PoolOperationInput): string {
  const amount = (value: string): string => {
    const [whole = "0", fraction = ""] = parseStellarAmountString(value, { allowZero: true, label: "Pool amount" }).split(".");
    return (BigInt(whole) * 10_000_000n + BigInt(fraction.padEnd(7, "0"))).toString();
  };
  const terms = operation.kind === "liquidityPoolDeposit"
    ? [amount(operation.maxAmountA), amount(operation.maxAmountB), operation.minPrice.n, operation.minPrice.d, operation.maxPrice.n, operation.maxPrice.d]
    : [amount(operation.amount), amount(operation.minAmountA), amount(operation.minAmountB)];
  return createHash("sha256").update(JSON.stringify(["reseed-pool-v1", network, alias, account, operation.kind, operation.poolId, ...terms])).digest("hex");
}
export async function loadPoolEvidence(plan: ExecutionPlan, addresses: ReadonlyMap<string, string>, history: ExecutorAttemptHistory,
  rpc: { getTransactionStatus(hash: string): Promise<TransactionObservationResult> }): Promise<PoolExecutionEvidence> {
  const checked = validateAttemptHistory(history, plan.network);
  if (!checked.ok) throw new Error("Pool evidence history is invalid.");
  const attempts = checked.history.attempts.filter((attempt) => attempt.stepKind === "poolOperation");
  const ids = new Set(plan.steps.filter((step) => step.kind === "poolOperation").map((step) => step.id));
  const authorizedPoolSteps = new Set<string>(), completedPoolSteps = new Set<string>();
  for (const step of plan.steps) {
    if (step.kind !== "poolOperation") continue;
    const intent = resolvePoolIntent(step, addresses);
    if (intent === undefined) continue;
    const fingerprint = poolFingerprint(plan.network, step.operation.alias, intent.account, intent.operation);
    const prior = attempts.filter((attempt) => attempt.stepId === step.id);
    if (prior.length === 0) {
      if (!attempts.some((attempt) => attempt.sourceAccount === intent.account && !ids.has(attempt.stepId))) authorizedPoolSteps.add(step.id);
      continue;
    }
    const attempt = prior[0];
    if (prior.length !== 1 || attempt === undefined || attempt.sourceAccount !== intent.account ||
        attempt.payloadFingerprint !== fingerprint || attempt.actionKind !== "poolOperation" ||
        attempt.stage !== "success" || attempt.outcome !== "success" || attempt.getStatus !== "SUCCESS" ||
        attempt.resultCode !== "txSuccess" || attempt.operationTypes.length !== 1 || attempt.operationTypes[0] !== intent.operation.kind) continue;
    const observation = await rpc.getTransactionStatus(attempt.txHash);
    if (observation.network !== plan.network || observation.outcome !== "success" || observation.getStatus !== "SUCCESS" ||
        observation.resultCode !== "txSuccess" || observation.envelopeXdr === undefined || observation.resultXdr === undefined) continue;
    try {
      await verifyPoolOperationEvidence({ network: plan.network, account: intent.account, txHash: attempt.txHash,
        operation: intent.operation, observation: { txHash: observation.txHash, getStatus: observation.getStatus,
          envelopeXdr: observation.envelopeXdr, resultXdr: observation.resultXdr } });
      completedPoolSteps.add(step.id);
    } catch {
      // Unverified evidence cannot authorize another value-moving operation.
    }
  }
  return { authorizedPoolSteps, completedPoolSteps };
}
