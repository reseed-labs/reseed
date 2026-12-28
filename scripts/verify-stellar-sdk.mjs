import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { auditLockfile } from "./security-lib.mjs";
import { requireSdkArchive, verifySdkStage } from "./stellar-distribution.mjs";

const root = new URL("../", import.meta.url);
const read = async (path) => JSON.parse(await readFile(new URL(path, root), "utf8"));
const lock = await read("package-lock.json");
const issues = auditLockfile(lock);
if (issues.length) throw new Error(issues.join("\n"));
verifySdkStage(lock, await read("release/stellar-sdk-stage-lock.json"));
await requireSdkArchive(fileURLToPath(root));
console.log("Fetch SDK integrity, origins, staging closure, and Axios absence verified.");
