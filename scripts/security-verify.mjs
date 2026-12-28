import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditLockfile, matchReleaseArtifacts, productionSbom } from "./security-lib.mjs";
import { WORKSPACES } from "./release-lib.mjs";
import { requireSdkArchive, sdk, verifySdkStage } from "./stellar-distribution.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
const options = new Map();
for (let index = 0; index < args.length; index += 2) {
  const flag = args[index];
  const value = args[index + 1];
  if (!["--release", "--output"].includes(flag) || !value || value.startsWith("--") || options.has(flag)) {
    throw new Error("Use [--release <archive-directory>] [--output <new-directory>].");
  }
  options.set(flag, value);
}
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run security:verify.");
const digest = (data) => createHash("sha256").update(data).digest("hex");
const lockBytes = await readFile(join(root, "package-lock.json"));
const lock = JSON.parse(lockBytes);
const issues = auditLockfile(lock);
if (issues.length) throw new Error(issues.join("\n"));
verifySdkStage(lock, JSON.parse(await readFile(join(root, "release/stellar-sdk-stage-lock.json"), "utf8")));
await requireSdkArchive(root);
const result = spawnSync(process.execPath, [npm, "sbom", "--sbom-format=cyclonedx", "--include=dev", "--package-lock-only"],
  { cwd: root, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
if (result.status !== 0) throw new Error("npm SBOM generation failed.");
const sbom = productionSbom(JSON.parse(result.stdout), lock);
const sbomBytes = JSON.stringify(sbom, null, 2) + "\n";
const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const revision = git(["rev-parse", "HEAD"]);
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid source revision.");
const report = { sourceRevision: revision, workingTreeClean: git(["status", "--porcelain"]) === "",
  lockfileSha256: digest(lockBytes), sbomSha256: digest(sbomBytes), signed: false,
  stellarSdk: { version: sdk.version, integrity: sdk.integrity, upstreamCommit: sdk.upstreamCommit, upstreamIntegrity: sdk.upstreamIntegrity },
  componentCount: sbom.components.length, node: process.version,
  npm: execFileSync(process.execPath, [npm, "--version"], { encoding: "utf8" }).trim() };
if (options.has("--release")) {
  const directory = resolve(options.get("--release"));
  const manifestPath = join(directory, "release-manifest.json");
  if (!(await lstat(manifestPath)).isFile()) throw new Error("Expected a regular manifest file.");
  const manifestBytes = await readFile(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  report.releaseManifestSha256 = digest(manifestBytes);
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== WORKSPACES.length ||
    WORKSPACES.some((workspace) => !manifest.artifacts.some((item) => item.name === workspace.name))) {
    throw new Error("Release archive set does not match the package allowlist.");
  }
  // A manifest and its archives can agree with one another yet belong to a
  // different checkout. Compare them with an independent pack of this tree.
  const temporary = await mkdtemp(join(tmpdir(), "reseed-rebuild-"));
  try {
    const output = join(temporary, "packages");
    execFileSync(process.execPath, [npm, "run", "release:pack", "--", "--output", output],
      { cwd: root, stdio: "ignore" });
    const rebuilt = JSON.parse(await readFile(join(output, "release-manifest.json"), "utf8"));
    matchReleaseArtifacts(manifest, rebuilt, lock.version);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  for (const item of manifest.artifacts) {
    if (!/^[a-z0-9.-]+\.tgz$/.test(item.filename) ||
      !(await lstat(join(directory, item.filename))).isFile() ||
      digest(await readFile(join(directory, item.filename))) !== item.sha256) throw new Error("Release archive checksum mismatch.");
  }
  report.releaseArtifacts = manifest.artifacts.map(({ name, filename, sha256 }) => ({ name, filename, sha256 }));
}
const output = options.has("--output") ? resolve(options.get("--output")) : join(root, "artifacts", "security");
await mkdir(output, { recursive: true });
await writeFile(join(output, "sbom.cdx.json"), sbomBytes, { flag: "wx" });
await writeFile(join(output, "build-inputs.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log("Production lockfile, licenses, SBOM and build inputs verified.");
