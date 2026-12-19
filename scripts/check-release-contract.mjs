import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { CLI_EXIT_CODES, CLI_USAGE_TEXT } from "../apps/cli/dist/index.js";
import { changedDeclarations, declarationDigest, normalizeCliHelp } from "./contract-snapshot-lib.mjs";
import { WORKSPACES } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const baselinePath = join(root, "release", "contract-snapshot.json");
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== "--write")) {
  throw new Error("Use npm run release:contract or append -- --write after reviewing changes.");
}
async function sourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) files.push(path);
  }
  return files.sort();
}
const declarations = {};
for (const workspace of WORKSPACES) {
  const src = join(root, workspace.path, "src");
  for (const file of await sourceFiles(src)) {
    const name = relative(src, file).split(/[\\/]/).join("/");
    const declaration = join(root, workspace.path, "dist", name.replace(/\.ts$/, ".d.ts"));
    declarations[`${workspace.name}/${name}`] = declarationDigest(await readFile(declaration, "utf8"));
  }
}
const current = { version: 1, declarations, cliHelp: normalizeCliHelp(CLI_USAGE_TEXT), exitCodes: CLI_EXIT_CODES };
if (args[0] === "--write") {
  await writeFile(baselinePath, JSON.stringify(current, null, 2) + "\n");
  console.log("Release contract snapshot updated. Review declaration and CLI changes before committing.");
} else {
  const expected = JSON.parse(await readFile(baselinePath, "utf8"));
  const changed = changedDeclarations(expected.declarations, current.declarations);
  if (expected.version !== current.version || changed.length ||
    expected.cliHelp !== current.cliHelp || JSON.stringify(expected.exitCodes) !== JSON.stringify(current.exitCodes)) {
    throw new Error(`Release contract changed. Review declarations and CLI behavior. Changed declarations: ${changed.join(", ") || "none"}`);
  }
  console.log("Built declarations, CLI help and exit codes match the release contract snapshot.");
}
