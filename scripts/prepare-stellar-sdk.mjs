import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { integrity, requireSdkArchive, sdk, sdkArchive, sdkFilename } from "./stellar-distribution.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const [flag, local, ...extra] = process.argv.slice(2);
if (flag && (flag !== "--upstream-tarball" || !local || extra.length)) {
  throw new Error("Use npm run sdk:prepare [-- --upstream-tarball <official-archive>].");
}
const npm = process.env.npm_execpath;
if (!npm) throw new Error("Run through npm run sdk:prepare.");
const scratch = await mkdtemp(join(tmpdir(), "reseed-sdk-source-"));

async function removePrefix(directory, prefix) {
  for (const file of await readdir(directory, { withFileTypes: true })) {
    if (file.isFile() && file.name.startsWith(prefix)) await rm(join(directory, file.name));
  }
}

try {
  let fetched;
  if (!local) {
    const response = await fetch(sdk.upstreamUrl, { redirect: "error", signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error("Official SDK registry request failed.");
    fetched = new Uint8Array(await response.arrayBuffer());
  }
  const input = local ? await readFile(local) : fetched;
  if (integrity(input) !== sdk.upstreamIntegrity) throw new Error("Official Stellar SDK integrity mismatch.");
  const upstream = join(scratch, "official.tgz");
  await writeFile(upstream, input, { flag: "wx" });
  execFileSync("tar", ["-xzf", upstream, "-C", scratch], { timeout: 30_000, stdio: "ignore" });
  const source = join(scratch, "package");
  const manifestPath = join(source, "package.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (manifest.name !== sdk.name || manifest.version !== sdk.upstreamVersion || manifest.license !== "Apache-2.0" ||
      manifest.dependencies.axios !== "1.20.0") throw new Error("Unexpected upstream SDK package identity.");

  manifest.private = true;
  manifest.version = sdk.version;
  delete manifest.scripts;
  delete manifest.devDependencies;
  delete manifest.dependencies.axios;
  for (const name of Object.keys(manifest.exports)) {
    if (name.split("/").includes("axios")) delete manifest.exports[name];
  }
  await rm(join(source, "lib", "axios"), { recursive: true });
  for (const format of ["cjs", "esm"]) {
    await removePrefix(join(source, "lib", format, "http-client"), "axios");
    await removePrefix(join(source, "lib", format), "browser-axios.");
  }
  // The default RPC and root barrels reference historically named shims whose
  // implementation uses Fetch. They remain byte-identical to upstream.
  await removePrefix(join(source, "dist"), "stellar-sdk-axios");
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  const notice = ["Reseed-maintained Fetch-only derivative, not an official Stellar SDK release.",
    `Upstream ${sdk.name} ${sdk.upstreamVersion} at commit ${sdk.upstreamCommit}.`,
    `Source archive ${sdk.upstreamUrl}`, `Original archive integrity ${sdk.upstreamIntegrity}`,
    "Changes to package.json: version, private status, removal of scripts, dev dependencies, Axios dependency and alternate exports.",
    "Removed the alternate Axios distribution and bundles. Retained upstream default Fetch, protocol, and signing code.",
    "Transform source: scripts/prepare-stellar-sdk.mjs in https://github.com/reseed-labs/reseed.", ""];
  await writeFile(join(source, "RESEED-MODIFICATIONS.txt"), notice.join("\n"), { flag: "wx" });
  // Upstream uses an npm files allowlist. Include the derivative's notice.
  if (Array.isArray(manifest.files)) {
    manifest.files.push("RESEED-MODIFICATIONS.txt");
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  }
  for (const bin of Object.values(manifest.bin ?? {})) await chmod(join(source, bin), 0o755);
  execFileSync(process.execPath, [npm, "pack", source, "--ignore-scripts", "--pack-destination", scratch],
    { timeout: 60_000, stdio: "ignore" });
  const packed = join(scratch, sdkFilename);
  const derived = integrity(await readFile(packed));
  if (derived !== sdk.integrity) throw new Error(`Generated SDK integrity differs from the reviewed pin (${derived}).`);
  await mkdir(dirname(join(root, sdkArchive)), { recursive: true });
  try {
    await copyFile(packed, join(root, sdkArchive), constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  await requireSdkArchive(root);
  console.log(`Verified ${sdk.name} ${sdk.version}.`);
} finally {
  await rm(scratch, { recursive: true, force: true });
}
