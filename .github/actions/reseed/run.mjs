import { spawnSync } from "node:child_process";
import { appendFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export async function resolveWorkspaceManifest(workspace, manifest) {
  if (!manifest || isAbsolute(manifest) || manifest.split(/[\\/]/).includes("..")) {
    throw new Error("Manifest must be a workspace-relative file.");
  }
  const root = await realpath(workspace);
  const target = await realpath(join(root, manifest));
  const local = relative(root, target);
  if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local) || !(await stat(target)).isFile()) {
    throw new Error("Manifest must be a file within the workspace.");
  }
  return target;
}

export function runValidation({ manifest, command, profile, cliPath }) {
  if (!["validate", "plan"].includes(command)) throw new Error("Command must be validate or plan.");
  const args = [cliPath, command, manifest, "--json"];
  if (profile) args.push("--profile", profile);
  const result = spawnSync(process.execPath, args, { encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  let payload;
  try { payload = JSON.parse(result.stdout); } catch { payload = {}; }
  const exitCode = result.status ?? 1;
  const codes = Array.isArray(payload.diagnostics)
    ? payload.diagnostics.map((item) => item?.code).filter((code) => typeof code === "string" && /^[A-Z0-9_]+$/.test(code))
    : [];
  return { exitCode, command, codes };
}

async function main() {
  const { GITHUB_WORKSPACE, RUNNER_TEMP, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (!GITHUB_WORKSPACE || !RUNNER_TEMP || !GITHUB_OUTPUT) throw new Error("GitHub Actions environment is required.");
  const manifest = await resolveWorkspaceManifest(GITHUB_WORKSPACE, process.env.RESEED_MANIFEST);
  const result = runValidation({ manifest, command: process.env.RESEED_COMMAND ?? "validate",
    profile: process.env.RESEED_PROFILE, cliPath: fileURLToPath(new URL("../../../apps/cli/dist/bin.js", import.meta.url)) });
  const diagnostics = join(RUNNER_TEMP, "reseed-diagnostics.json");
  await writeFile(diagnostics, JSON.stringify(result, null, 2) + "\n");
  await appendFile(GITHUB_OUTPUT, `exit-code=${result.exitCode}\ndiagnostics-path=${diagnostics}\n`);
  if (GITHUB_STEP_SUMMARY) await appendFile(GITHUB_STEP_SUMMARY,
    `### Reseed ${result.command}\n\nResult: ${result.exitCode === 0 ? "PASS" : "FAIL"}\n\nCodes: ${result.codes.join(", ") || "none"}\n`);
  process.exitCode = result.exitCode === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("Reseed validation configuration failed."); process.exitCode = 1; });
}
