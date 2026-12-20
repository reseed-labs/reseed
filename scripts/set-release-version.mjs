import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assertReleaseVersions, WORKSPACES } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const version = process.argv[2];
if (process.argv.length !== 3 || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version ?? "")) {
  throw new Error("Use npm run release:version -- <version>.");
}
const paths = ["package.json", ...WORKSPACES.map((item) => join(item.path, "package.json"))];
const manifests = await Promise.all(paths.map(async (path) => JSON.parse(await readFile(join(root, path), "utf8"))));
const cliPath = join(root, "apps/cli/src/parser.ts");
const cli = await readFile(cliPath, "utf8");
const oldCli = /CLI_VERSION = "([^"]+)"/.exec(cli)?.[1];
assertReleaseVersions(manifests[0], manifests.slice(1), oldCli);
const lockPath = join(root, "package-lock.json");
const lock = JSON.parse(await readFile(lockPath, "utf8"));
for (const manifest of manifests) {
  manifest.version = version;
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (name.startsWith("@reseed-labs/")) manifest.dependencies[name] = version;
  }
}
lock.version = version;
for (const path of ["", ...WORKSPACES.map((item) => item.path)]) {
  const entry = lock.packages[path];
  if (!entry) throw new Error("Workspace lock entry missing.");
  entry.version = version;
  for (const name of Object.keys(entry.dependencies ?? {})) {
    if (name.startsWith("@reseed-labs/")) entry.dependencies[name] = version;
  }
}
for (const [index, path] of paths.entries()) await writeFile(join(root, path), JSON.stringify(manifests[index], null, 2) + "\n");
await writeFile(lockPath, JSON.stringify(lock, null, 2) + "\n");
await writeFile(cliPath, cli.replace(/CLI_VERSION = "[^"]+"/, `CLI_VERSION = "${version}"`));
console.log(`Updated workspace versions to ${version}. Review the diff and run release verification.`);
