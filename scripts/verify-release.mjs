import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { consumerInstallArgs } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run release:verify.");
const scratch = await mkdtemp(join(tmpdir(), "reseed-verify-"));
const output = join(scratch, "archives");
function run(args, cwd = root) {
  const result = spawnSync(process.execPath, args, { cwd, encoding: "utf8", maxBuffer: 10 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`Release verification failed: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}
try {
  run([npm, "run", "release:pack", "--", "--output", output]);
  const manifest = JSON.parse(await readFile(join(output, "release-manifest.json"), "utf8"));
  const repeat = join(scratch, "repeat");
  run([npm, "run", "release:pack", "--", "--output", repeat]);
  const second = JSON.parse(await readFile(join(repeat, "release-manifest.json"), "utf8"));
  if (JSON.stringify(manifest) !== JSON.stringify(second)) throw new Error("Repeated archive hashes differ.");
  for (const item of manifest.artifacts) {
    const hash = createHash("sha256").update(await readFile(join(output, item.filename))).digest("hex");
    if (hash !== item.sha256) throw new Error("Archive checksum mismatch.");
  }
  const archives = manifest.artifacts.map((item) => join(output, item.filename));
  run([npm, ...consumerInstallArgs(archives)], scratch);
  const license = await readFile(join(root, "LICENSE"), "utf8");
  if (!/^ +Copyright 2026 Reseed Labs\s*$/m.test(license)) throw new Error("Unconfirmed license attribution.");
  for (const item of manifest.artifacts) {
    const directory = join(scratch, "node_modules", item.name);
    const installed = JSON.parse(await readFile(join(directory, "package.json"), "utf8"));
    if (installed.name !== item.name || installed.version !== manifest.version || installed.license !== "Apache-2.0" ||
        await readFile(join(directory, "LICENSE"), "utf8") !== license) {
      throw new Error("Installed archive identity or license differs from the release source.");
    }
  }
  const cli = join(scratch, "node_modules/@reseed-labs/cli/dist/bin.js");
  if (run([cli, "--version"], scratch) !== manifest.version) throw new Error("CLI version mismatch.");
  await writeFile(join(scratch, "manifest.json"), JSON.stringify({ version: 1, network: "quickstart",
    seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [{ alias: "alice", source: "derived" }] }));
  run([cli, "validate", join(scratch, "manifest.json"), "--json"], scratch);
  run([cli, "init", "fixture", "--network", "quickstart", "--template", "trustline", "--json"], scratch);
  const generatedPlan = JSON.parse(run([cli, "plan", "fixture/reseed.json", "--profile", "default", "--json"], scratch));
  if (!generatedPlan.steps.some((step) => step.kind === "trustline")) {
    throw new Error("Installed CLI did not plan the generated trustline fixture.");
  }
  await writeFile(join(scratch, "consumer.mts"), `import { CLI_EXIT_CODES } from "@reseed-labs/cli";
import { validateAndBuildExecutionPlan } from "@reseed-labs/core";
import { getExpectedPassphrase, StellarRpcClient, type RpcAccountInspection } from "@reseed-labs/stellar";
const rpc = new StellarRpcClient("quickstart");
const inspect: (account: string) => Promise<RpcAccountInspection> = rpc.inspectAccount.bind(rpc);
if (typeof CLI_EXIT_CODES !== "object" || typeof validateAndBuildExecutionPlan !== "function" ||
    typeof getExpectedPassphrase !== "function" || typeof inspect !== "function") throw new Error("Unexpected package exports.");
`);
  // Keep ambient types from the workspace or a parent directory out of the consumer.
  await writeFile(join(scratch, "tsconfig.json"), JSON.stringify({
    compilerOptions: {
      strict: true, skipLibCheck: false, noEmitOnError: true, types: [],
      module: "NodeNext", moduleResolution: "NodeNext", target: "ES2022",
    },
    files: ["consumer.mts"],
  }));
  run([join(root, "node_modules/typescript/bin/tsc"), "--project", "tsconfig.json"], scratch);
  run([join(scratch, "consumer.mjs")], scratch);
  console.log("Release archives, isolated install, CLI and TypeScript consumer verified.");
} finally {
  await rm(scratch, { recursive: true, force: true });
}
