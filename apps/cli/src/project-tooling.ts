import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";
import type { SupportedNetwork } from "@reseed-labs/stellar";
import { CLI_EXIT_CODES } from "./exit-codes.js";
import { fixtureResources, type FixtureTemplate } from "./fixture-templates.js";
import { CliOperationError } from "./io.js";

/** Create a new project without overwriting existing files. */
export async function initializeProject(
  directory: string, network: SupportedNetwork, template: FixtureTemplate = "account",
): Promise<readonly string[]> {
  const manifest = {
    version: 1, network, seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    ...fixtureResources(template),
  };
  validateAndBuildExecutionPlan(manifest);
  const root = resolve(directory);
  try {
    await mkdir(root);
  } catch {
    throw new CliOperationError(CLI_EXIT_CODES.RPC_OR_IO_ERROR, "PROJECT_CREATE_FAILED",
      "Cannot create project directory. Choose a new directory with an existing parent.");
  }
  const project = { kind: "reseed-project", version: 1, base: "manifest.json",
    profiles: { default: { network } } };
  const manifestPath = join(root, "manifest.json");
  const projectPath = join(root, "reseed.json");
  const files = [manifestPath, projectPath];
  try {
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    await writeFile(projectPath, JSON.stringify(project, null, 2) + "\n", { flag: "wx" });
  } catch {
    throw new CliOperationError(CLI_EXIT_CODES.RPC_OR_IO_ERROR, "PROJECT_WRITE_FAILED",
      "Project creation was incomplete. Inspect the new directory before retrying.");
  }
  return files;
}

export function checkRuntime(version: string = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.split(".").map(Number);
  return major > 22 || (major === 22 && minor >= 12);
}
