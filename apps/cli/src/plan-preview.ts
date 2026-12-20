import type { ExecutionPlanPreview } from "@reseed-labs/core";

/** Render the same preview DTO exposed in JSON. */
export function formatExecutionPlanPreview(preview: ExecutionPlanPreview): readonly string[] {
  const { summary } = preview;
  return [
    ...preview.steps.map((step) =>
      `  [wave ${String(step.wave)}] ${step.id} (${step.kind}) ${step.description} [${step.disposition}, ${step.risk} risk]` +
      `\n    Before ${step.before}. After ${step.after.summary}. ${step.riskReason}` +
      (step.observationSummary.length > 0 ? `\n    ${step.observationSummary.join(" ")}` : "") +
      (step.dependencies.length > 0 ? `\n    Depends on ${step.dependencies.map((dep) => `${dep.id} (${dep.reason})`).join(", ")}` : "")),
    `Transaction upper bound: ${String(summary.transactionUpperBound)}`,
    `Operation upper bound: ${summary.operationCountUpperBound === null ? "depends on account state" : String(summary.operationCountUpperBound)}`,
    `Known classic base-fee estimate: ${summary.inclusionFeeEstimate.knownOperationsStroops} stroops${summary.inclusionFeeEstimate.incomplete ? " (incomplete)" : ""}. ${summary.inclusionFeeEstimate.note}`,
    ...preview.operationGroups.map((group) => `  ${group.kind} (${String(group.stepIds.length)} step(s))`),
    ...preview.duplicateActions.map((group) => `Warning: repeated ${group.kind} intent: ${group.stepIds.join(", ")}. Review before execution.`),
    `Risk steps: ${String(summary.riskSteps.low)} low, ${String(summary.riskSteps.medium)} medium, ${String(summary.riskSteps.high)} high.`,
    ...summary.requestedAccountFunding.map((funding) =>
      `  Account funding from ${funding.source}: ${funding.nativeAmount} XLM`),
    ...(summary.friendbotAccounts.length > 0 ? [`  Friendbot: ${summary.friendbotAccounts.join(", ")}`] : []),
    summary.fundingNote,
  ];
}
