import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { archiveName, assertReleaseVersions, normalizeArchiveModes, WORKSPACES } from "./release-lib.mjs";
import { requireSdkArchive, sdk, sdkStageFilename, verifySdkStage } from "./stellar-distribution.mjs";
import { auditLockfile } from "./security-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--output" || !args[1])) throw new Error("Use --output <new-directory>.");
const output = resolve(args[1] ?? join(root, "artifacts", "packages"));
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run this script through npm run release:pack.");
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const manifests = await Promise.all(WORKSPACES.map((item) => json(join(root, item.path, "package.json"))));
const cliSource = await readFile(join(root, "apps/cli/src/parser.ts"), "utf8");
const cliVersion = /CLI_VERSION = "([^"]+)"/.exec(cliSource)?.[1];
const version = assertReleaseVersions(await json(join(root, "package.json")), manifests, cliVersion);
const workspaceLock = await json(join(root, "package-lock.json"));
const issues = auditLockfile(workspaceLock);
if (issues.length) throw new Error(issues.join("\n"));
const sdkArchive = await requireSdkArchive(root);
const sdkStageLockPath = join(root, "release", "stellar-sdk-stage-lock.json");
const sdkStageLock = await json(sdkStageLockPath);
verifySdkStage(workspaceLock, sdkStageLock);
for (let i = 0; i < manifests.length; i++) {
  if (manifests[i].name !== WORKSPACES[i].name || manifests[i].private !== true) {
    throw new Error("Source packages must remain private and match the release allowlist.");
  }
}
await mkdir(dirname(output), { recursive: true });
await mkdir(output); // Refuse to overwrite an earlier release.
const staging = await mkdtemp(join(tmpdir(), "reseed-release-"));
const artifacts = [];
async function copyTree(source, target) {
  await mkdir(target, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.isDirectory()) await copyTree(join(source, entry.name), join(target, entry.name));
    else if (entry.isFile() && entry.name.endsWith(".ts")) {
      await copyFile(join(source, entry.name), join(target, entry.name));
    }
  }
}
async function sourceFiles(dir, prefix = "") {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) result.push(...await sourceFiles(join(dir, entry.name), name));
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) result.push(name);
  }
  return result;
}
try {
  for (const [index, item] of WORKSPACES.entries()) {
    const source = join(root, item.path);
    const stage = join(staging, item.readme);
    await mkdir(stage);
    await copyTree(join(source, "src"), join(stage, "src"));
    for (const file of await sourceFiles(join(source, "src"))) {
      const stem = file.slice(0, -3);
      for (const suffix of [".js", ".d.ts", ".js.map", ".d.ts.map"]) {
        const target = join(stage, "dist", stem + suffix);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(source, "dist", stem + suffix), target);
      }
    }
    const { private: _private, ...manifest } = manifests[index];
    const publishManifest = { ...manifest, files: ["dist", "src", "LICENSE", "README.md"],
      engines: { node: ">=22.12.0" },
      repository: { type: "git", url: "https://github.com/reseed-labs/reseed.git", directory: item.path } };
    if (item.name === "@reseed-labs/stellar") {
      await copyFile(sdkArchive, join(stage, sdkStageFilename));
      await copyFile(sdkStageLockPath, join(stage, "package-lock.json"));
      await writeFile(join(stage, "package.json"), JSON.stringify(sdkStageLock.packages[""]));
      const installed = spawnSync(process.execPath, [npm, "ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
        { cwd: stage, stdio: "ignore", timeout: 120_000 });
      if (installed.status !== 0) throw new Error("Verified Stellar SDK bundle staging failed.");
      publishManifest.dependencies = { ...publishManifest.dependencies, [sdk.name]: sdk.version };
      publishManifest.bundleDependencies = [sdk.name];
      await rm(join(stage, sdkStageFilename));
      await rm(join(stage, "package-lock.json"));
    }
    await writeFile(join(stage, "package.json"), JSON.stringify(publishManifest, null, 2) + "\n");
    await copyFile(join(root, "LICENSE"), join(stage, "LICENSE"));
    await copyFile(join(root, "release/readmes", item.readme + ".md"), join(stage, "README.md"));
    await normalizeArchiveModes(stage, publishManifest.bin);
    const packed = spawnSync(process.execPath, [npm, "pack", "--ignore-scripts", "--json", "--pack-destination", output],
      { cwd: stage, encoding: "utf8" });
    if (packed.status !== 0) throw new Error(`npm pack failed for ${item.name} (exit ${String(packed.status)}). Check npm cache permissions.`);
    const filename = JSON.parse(packed.stdout)[0]?.filename;
    if (filename !== archiveName(item, version) || !/^[a-z0-9.-]+\.tgz$/.test(filename)) throw new Error("Unexpected archive name.");
    const sha256 = createHash("sha256").update(await readFile(join(output, filename))).digest("hex");
    artifacts.push({ name: item.name, version, filename, sha256 });
  }
  await writeFile(join(output, "release-manifest.json"), JSON.stringify({ version, artifacts }, null, 2) + "\n");
  console.log(`Prepared ${artifacts.length} private-review release archives in ${output}.`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
