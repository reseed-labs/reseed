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
  return ["install", "--no-prefer-offline", "--prefer-online", "--ignore-scripts", "--no-audit", "--no-fund", ...archives];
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
