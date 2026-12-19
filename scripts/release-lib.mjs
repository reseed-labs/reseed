export const WORKSPACES = [
  { path: "packages/stellar", name: "@reseed/stellar", readme: "stellar" },
  { path: "packages/core", name: "@reseed/core", readme: "core" },
  { path: "apps/cli", name: "@reseed/cli", readme: "cli" },
];

export function assertReleaseVersions(root, manifests, cliVersion) {
  const version = root.version;
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error("Release version must be a valid version.");
  }
  for (const manifest of manifests) {
    if (manifest.version !== version) throw new Error("Workspace versions must match the root.");
    for (const [name, dependency] of Object.entries(manifest.dependencies ?? {})) {
      if (name.startsWith("@reseed/") && dependency !== version) throw new Error("Internal dependencies must pin the release version.");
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
