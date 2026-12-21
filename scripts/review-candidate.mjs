// Review a downloaded candidate without installing or executing its contents.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { archiveName, WORKSPACES } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const repository = "reseed-labs/reseed";
const predicate = "https://slsa.dev/provenance/v1";

export function attestationArgs(file, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Full approved source SHA required.");
  return ["attestation", "verify", file, "--repo", repository, "--deny-self-hosted-runners",
    "--signer-workflow", repository + "/.github/workflows/attest-candidate.yml", "--signer-digest", commit,
    "--source-ref", "refs/heads/main", "--source-digest", commit, "--predicate-type", predicate, "--format", "json"];
}

// https://cli.github.com/manual/gh_attestation_verify
// The certificate carries GitHub's invocation identity. A workflow can choose
// its own predicate fields, so a predicate URL cannot establish that identity.
export function approvedInvocation(run) {
  if (typeof run !== "string" || !/^[1-9][0-9]*$/.test(run)) throw new Error("Approved signing run ID required.");
  return "https://github.com/" + repository + "/actions/runs/" + run + "/attempts/1";
}

export function requireCandidateStatement(results, invocation, expected) {
  if (expected.size !== 6 || !Array.isArray(results)) throw new Error("Expected six signed candidate files.");
  // Identical archives can have multiple valid attestations. One verified
  // statement must cover this entire build, with no missing or extra files.
  const matches = results.some((entry) => {
    const result = entry?.verificationResult;
    if (result?.signature?.certificate?.runInvocationURI !== invocation ||
        result?.statement?.predicateType !== predicate) return false;
    const subjects = result.statement.subject;
    if (!Array.isArray(subjects) || subjects.length !== expected.size) return false;
    const remaining = new Map(expected);
    for (const subject of subjects) {
      if (!remaining.has(subject?.name) || remaining.get(subject.name) !== subject.digest?.sha256) return false;
      remaining.delete(subject.name);
    }
    return remaining.size === 0;
  });
  if (!matches) throw new Error("No complete candidate statement for the approved signing run and first attempt.");
}

async function exactFiles(directory, names) {
  if (!(await lstat(directory)).isDirectory()) throw new Error("Expected a regular candidate directory.");
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length !== names.length || entries.some((file) => !file.isFile() || !names.includes(file.name))) {
    throw new Error("Unexpected, missing or non-regular candidate file.");
  }
}

// Only serial and timestamp are generated anew by npm. Bind all remaining
// fields, including the root, dependency edges, licenses and component hashes.
export function compareProof({ supplied, rebuilt, sbom, inventory, bytes, commit }) {
  if (supplied.sourceRevision !== commit || rebuilt.sourceRevision !== commit ||
      supplied.workingTreeClean !== true || rebuilt.workingTreeClean !== true ||
      supplied.signed !== false || supplied.sbomSha256 !== sha256(bytes) ||
      !isDeepStrictEqual(supplied, { ...rebuilt, sbomSha256: supplied.sbomSha256 })) {
    throw new Error("Build inputs differ from the approved revision, toolchain or artifacts.");
  }
  const normalize = ({ serialNumber: _serial, metadata: { timestamp: _time, ...metadata }, ...rest }) =>
    ({ ...rest, metadata });
  if (!isDeepStrictEqual(normalize(sbom), normalize(inventory))) throw new Error("SBOM differs from the rebuilt inventory.");
}

async function main() {
  const [packages, security, commit, mode, run, ...extra] = process.argv.slice(2);
  if (!packages || !security || !/^[a-f0-9]{40}$/.test(commit ?? "") ||
      !["--unsigned", "--signed"].includes(mode) || (mode === "--unsigned" && run !== undefined) ||
      extra.length || !process.env.npm_execpath) {
    throw new Error("Use npm run security:review -- <packages> <security> <approved-source-sha> (--signed <approved-run-id> | --unsigned)");
  }
  const invocation = mode === "--signed" ? approvedInvocation(run) : undefined;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (git("rev-parse", "HEAD") !== commit || git("status", "--porcelain")) {
    throw new Error("A clean checkout at the approved source SHA is required.");
  }
  const archives = resolve(packages);
  const proofs = resolve(security);
  const { version } = await readJson(join(root, "package.json"));
  const files = ["release-manifest.json", ...WORKSPACES.map((item) => archiveName(item, version))];
  const metadata = ["sbom.cdx.json", "build-inputs.json"];
  await exactFiles(archives, files);
  await exactFiles(proofs, metadata);
  if (invocation) {
    const paths = [...files.map((name) => join(archives, name)), ...metadata.map((name) => join(proofs, name))];
    const expected = new Map();
    for (const file of paths) expected.set(basename(file), sha256(await readFile(file)));
    for (const file of paths) {
      const json = execFileSync("gh", attestationArgs(file, commit), {
        cwd: root, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "inherit"],
      });
      requireCandidateStatement(JSON.parse(json), invocation, expected);
    }
  }
  const scratch = await mkdtemp(join(tmpdir(), "reseed-detached-review-"));
  try {
    execFileSync(process.execPath, [process.env.npm_execpath, "run", "security:verify", "--",
      "--release", archives, "--output", scratch], { cwd: root, stdio: "inherit" });
    const bytes = await readFile(join(proofs, metadata[0]));
    compareProof({ supplied: await readJson(join(proofs, metadata[1])), rebuilt: await readJson(join(scratch, metadata[1])),
      sbom: JSON.parse(bytes.toString("utf8")), inventory: await readJson(join(scratch, metadata[0])), bytes, commit });
    if (git("status", "--porcelain") || git("rev-parse", "HEAD") !== commit) throw new Error("Source changed during review.");
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  console.log(invocation ? "Verified all six subjects and rebuilt candidate for " + invocation :
    "Verified rebuilt candidate only. No attestation verified.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
