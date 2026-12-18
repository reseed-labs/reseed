import { spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { auditLockfile, validateSbom } from "./security-lib.mjs";
import { WORKSPACES } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
if (args.length && (args.length !== 2 || args[0] !== "--release" || !args[1])) {
  throw new Error("Use --release <archive-directory> or no arguments.");
}
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run security:verify.");
const digest = (data) => createHash("sha256").update(data).digest("hex");
const lockBytes = await readFile(join(root, "package-lock.json"));
const issues = auditLockfile(JSON.parse(lockBytes));
if (issues.length) throw new Error(issues.join("\n"));
const result = spawnSync(process.execPath, [npm, "sbom", "--sbom-format=cyclonedx", "--omit=dev", "--package-lock-only"],
  { cwd: root, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 });
if (result.status !== 0) throw new Error("npm SBOM generation failed.");
const sbom = JSON.parse(result.stdout);
if (!validateSbom(sbom)) throw new Error("SBOM is missing the expected Stellar SDK.");
const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const revision = git(["rev-parse", "HEAD"]);
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid source revision.");
const report = { sourceRevision: revision, workingTreeClean: git(["status", "--porcelain"]) === "",
  lockfileSha256: digest(lockBytes), sbomSha256: digest(result.stdout), signed: false };
if (args.length) {
  const directory = resolve(args[1]);
  const manifest = JSON.parse(await readFile(join(directory, "release-manifest.json"), "utf8"));
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== WORKSPACES.length ||
    WORKSPACES.some((workspace) => !manifest.artifacts.some((item) => item.name === workspace.name))) {
    throw new Error("Release archive set does not match the package allowlist.");
  }
  for (const item of manifest.artifacts) {
    if (!/^[a-z0-9.-]+\.tgz$/.test(item.filename) ||
      digest(await readFile(join(directory, item.filename))) !== item.sha256) throw new Error("Release archive checksum mismatch.");
  }
  report.releaseArtifacts = manifest.artifacts.map(({ name, filename, sha256 }) => ({ name, filename, sha256 }));
}
const output = join(root, "artifacts", "security");
await mkdir(output, { recursive: true });
await writeFile(join(output, "sbom.cdx.json"), result.stdout, { flag: "wx" });
await writeFile(join(output, "build-inputs.json"), JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
console.log("Production lockfile, licenses, SBOM and build inputs verified.");
