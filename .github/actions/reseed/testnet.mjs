import { spawnSync } from "node:child_process";
import { appendFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveWorkspaceManifest } from "./run.mjs";

export function assertSafeTestnetPlan(exported, plan) {
  if (exported?.manifest?.network !== "testnet" || exported.manifest.seed?.mode !== "env" ||
    exported.manifest.seed?.envVar !== "RESEED_TEST_SEED" || exported.manifest.seed?.testOnly !== true ||
    !Array.isArray(exported.manifest.accounts) ||
    exported.manifest.accounts.some((account) => account.funding && account.funding.method !== "friendbot") ||
    plan?.network !== "testnet" || !Array.isArray(plan.steps) ||
    plan.steps.some((step) => !["account", "asset", "trustline", "dataEntry"].includes(step.kind))) {
    throw new Error("Testnet CI permits only environment-seeded account, asset, trustline and data fixtures.");
  }
}

async function main() {
  const { GITHUB_WORKSPACE, RESEED_MANIFEST, RESEED_PROFILE, RESEED_TEST_SEED, RESEED_EVIDENCE } = process.env;
  if (!GITHUB_WORKSPACE || !RESEED_TEST_SEED || !RESEED_EVIDENCE) throw new Error("Missing testnet configuration.");
  const manifest = await resolveWorkspaceManifest(GITHUB_WORKSPACE, RESEED_MANIFEST);
  const cli = fileURLToPath(new URL("../../../apps/cli/dist/bin.js", import.meta.url));
  const profile = RESEED_PROFILE ? ["--profile", RESEED_PROFILE] : [];
  const publicEnv = { ...process.env };
  delete publicEnv.RESEED_TEST_SEED;
  const read = (command) => {
    const result = spawnSync(process.execPath, [cli, command, manifest, ...profile, "--json"],
      { encoding: "utf8", env: publicEnv, maxBuffer: 10 * 1024 * 1024 });
    if (result.status !== 0) throw new Error("Fixture validation failed.");
    return JSON.parse(result.stdout);
  };
  assertSafeTestnetPlan(read("export"), read("plan"));
  const result = spawnSync(process.execPath, [cli, "apply", manifest, ...profile,
    "--evidence-store", RESEED_EVIDENCE, "--json"], { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  let codes = [];
  try {
    const payload = JSON.parse(result.stdout);
    codes = Array.isArray(payload.diagnostics) ? payload.diagnostics.map((item) => item?.code)
      .filter((code) => typeof code === "string" && /^[A-Z0-9_]+$/.test(code)) : [];
  } catch { /* No structured output was available. */ }
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY,
      `### Reseed testnet fixture

Exit code: ${String(result.status ?? 1)}

Diagnostic codes: ${codes.join(", ") || "none"}
`);
  }
  console.log(`Reseed apply exit code ${String(result.status ?? 1)}. Retain the evidence artifact.`);
  process.exitCode = result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Testnet fixture configuration or validation failed."); process.exitCode = 1; });
}
