import { execFileSync } from "node:child_process";
import { changelogEntries } from "./release-lib.mjs";

const ref = process.argv[2];
if (process.argv.length !== 3 || !ref || ref.startsWith("-")) throw new Error("Use npm run release:changelog -- <base-ref>.");
const sha = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { encoding: "utf8" }).trim();
if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error("Invalid base revision.");
const log = execFileSync("git", ["log", "--format=%H%x09%s", `${sha}..HEAD`], { encoding: "utf8" });
console.log(changelogEntries(log) || "No conventional commits in this range.");
