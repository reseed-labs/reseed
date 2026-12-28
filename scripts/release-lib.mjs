import { spawnSync } from "node:child_process";
import { chmod, readdir } from "node:fs/promises";
import { join } from "node:path";

// Run only inside the private packaging stage. A prior npm install can make
// an existing workspace bin executable while a clean TypeScript build does not.
export async function normalizeArchiveModes(stage, bins = {}) {
  const executables = new Set(Object.values(bins).map((path) => join(stage, path)));
  for (const entry of await readdir(stage, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    await chmod(file, executables.has(file) ? 0o755 : 0o644);
  }
}

export const WORKSPACES = [
  { path: "packages/stellar", name: "@reseed-labs/stellar", readme: "stellar" },
  { path: "packages/core", name: "@reseed-labs/core", readme: "core" },
  { path: "apps/cli", name: "@reseed-labs/cli", readme: "cli" },
];

// Derive filenames from the fixed allowlist, never from a downloaded manifest.
export function archiveName(workspace, version) {
  return workspace.name.slice(1).replace("/", "-") + "-" + version + ".tgz";
}

export function consumerInstallArgs(archives) {
  // A locked workspace install can succeed while cached registry metadata omits a pinned version.
  return ["install", "--package-lock-only", "--omit=dev", "--no-prefer-offline", "--prefer-online", "--ignore-scripts", "--no-audit", "--no-fund", ...archives];
}

// npm diagnostics can contain private registry URLs. Use a fixed operation
// label and never include command arguments or child output in failures.
function runPrivate(label, args, cwd, timeout, spawn) {
  const result = spawn(process.execPath, args, {
    cwd, encoding: "utf8", timeout, killSignal: "SIGKILL", maxBuffer: 10 * 1024 * 1024,
  });
  if (result.error?.code === "ETIMEDOUT") throw new Error(`${label} timed out.`);
  if (result.error || result.signal || result.status === null) throw new Error(`${label} did not complete.`);
  return result;
}

export function runReleaseStep(label, args, cwd, spawn = spawnSync) {
  const result = runPrivate(label, args, cwd, 300_000, spawn);
  if (result.status !== 0) throw new Error(`${label} failed (exit ${result.status}).`);
  return result.stdout.trim();
}

// Root overrides do not travel with tarballs. Audit the actual consumer graph
// before executing any of its code. Never echo npm output or registry URLs.
export function auditConsumer(npm, cwd, spawn = spawnSync, requiredProduction = WORKSPACES.length) {
  const run = (...args) => runPrivate("Consumer audit", [npm, ...args], cwd, 60_000, spawn);
  // npm can report zero advisories with exit code 0 in offline mode.
  const offline = run("config", "get", "offline");
  if (offline.status !== 0 || offline.stdout.trim() !== "false") {
    throw new Error("Consumer audit requires an online npm registry.");
  }
  const result = run("audit", "--omit=dev", "--audit-level=high", "--json");
  let report;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    throw new Error("Consumer audit returned no readable report.");
  }
  const counts = report?.metadata?.vulnerabilities;
  const production = report?.metadata?.dependencies?.prod;
  if (report?.auditReportVersion !== 2 || report.error || !Number.isSafeInteger(production) ||
      production < requiredProduction || !Number.isSafeInteger(counts?.high) || counts.high < 0 ||
      !Number.isSafeInteger(counts.critical) || counts.critical < 0 ||
      !Number.isSafeInteger(counts.total) || counts.total < counts.high + counts.critical) {
    throw new Error("Consumer audit report is incomplete.");
  }
  if (result.status !== 0 || counts.total !== 0) {
    throw new Error(`Consumer audit failed (${counts.high} high, ${counts.critical} critical, ${counts.total} total). Review the isolated install before release.`);
  }
}

function assertDependency(name, dependency, version) {
  if (name.startsWith("@reseed/") || /^npm:@reseed(-labs)?\//.test(dependency)) {
    throw new Error("Unexpected legacy or aliased Reseed dependency.");
  }
  if (!name.startsWith("@reseed-labs/")) return;
  if (!WORKSPACES.some((item) => item.name === name) || dependency !== version) {
    throw new Error("Internal dependencies must pin a release workspace at the release version.");
  }
}

export function assertReleaseVersions(root, manifests, cliVersion) {
  const version = root.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("Release version must be a valid version.");
  }
  for (const manifest of manifests) {
    if (manifest.version !== version) throw new Error("Workspace versions must match the root.");
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, dependency] of Object.entries(manifest[field] ?? {})) {
        assertDependency(name, dependency, version);
      }
    }
  }
  if (cliVersion !== version) throw new Error("CLI version must match the release version.");
  return version;
}

export function changelogEntries(log) {
  const sections = new Map([["feat", "Features"], ["fix", "Fixes"], ["perf", "Performance"], ["refactor", "Refactoring"],
    ["docs", "Documentation"], ["test", "Tests"], ["build", "Build"], ["ci", "CI"], ["chore", "Maintenance"]]);
  const groups = new Map();
  for (const line of log.split("\n")) {
    const match = /^([0-9a-f]+)\t([a-z]+)(?:\(([^)]+)\))?(!)?: (.+)$/.exec(line);
    if (!match || !sections.has(match[2])) continue;
    const section = match[4] ? "Breaking changes" : sections.get(match[2]);
    const entries = groups.get(section) ?? [];
    entries.push(`- ${match[5]} (${match[1].slice(0, 8)})`);
    groups.set(section, entries);
  }
  return [...groups].map(([title, entries]) => `## ${title}\n\n${entries.join("\n")}`).join("\n\n");
}
