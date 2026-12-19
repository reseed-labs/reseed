import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { WORKSPACES } from "./release-lib.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const baseline = join(root, "release", "public-api.json");
const config = ts.readConfigFile(join(root, "tsconfig.base.json"), ts.sys.readFile);
const options = ts.parseJsonConfigFileContent(config.config, ts.sys, root).options;
const files = WORKSPACES.map((item) => join(root, item.path, "src", "index.ts"));
const program = ts.createProgram(files, options);
const checker = program.getTypeChecker();
const surface = {};
for (const [index, file] of files.entries()) {
  const source = program.getSourceFile(file);
  const symbol = source && checker.getSymbolAtLocation(source);
  if (!symbol) throw new Error("Cannot inspect package exports.");
  surface[WORKSPACES[index].name] = checker.getExportsOfModule(symbol).map((item) => item.name).sort();
}
if (process.argv.includes("--write")) {
  await writeFile(baseline, JSON.stringify(surface, null, 2) + "\n");
} else {
  const prior = JSON.parse(await readFile(baseline, "utf8"));
  const removed = Object.entries(prior).flatMap(([name, exports]) =>
    exports.filter((key) => !surface[name]?.includes(key)).map((key) => `${name}: ${key}`));
  if (removed.length) throw new Error(`Public exports removed: ${removed.join(", ")}`);
  console.log("Public export names remain compatible with the recorded baseline.");
}
