import { readFile } from "node:fs/promises";
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";

const path = process.argv[2];
if (!path) {
  console.error("Usage: node examples/integrations/plan.mjs <manifest.json>");
  process.exitCode = 2;
} else {
  try {
    const manifest = JSON.parse(await readFile(path, "utf8"));
    const plan = validateAndBuildExecutionPlan(manifest);
    console.log(JSON.stringify({ network: plan.network, waves: plan.waveCount,
      steps: plan.steps.map(({ id, kind, wave }) => ({ id, kind, wave })) }, null, 2));
  } catch {
    console.error("Unable to validate or plan the manifest.");
    process.exitCode = 3;
  }
}
