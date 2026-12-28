import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

export const sdk = Object.freeze(JSON.parse(await readFile(new URL("../release/stellar-sdk.json", import.meta.url), "utf8")));
export const sdkFilename = `stellar-stellar-sdk-${sdk.version}.tgz`;
export const sdkArchive = `artifacts/stellar-sdk/${sdkFilename}`;
export const sdkWorkspaceSpec = `file:../../${sdkArchive}`;
export const sdkWorkspacePath = "packages/stellar/node_modules/@stellar/stellar-sdk";
export const sdkStageFilename = "stellar-sdk.tgz";

export function integrity(bytes) {
  return "sha512-" + createHash("sha512").update(bytes).digest("base64");
}

export function requireAxiosFree(lock) {
  if (lock?.lockfileVersion !== 3 || !lock.packages?.[""]) throw new Error("Expected a complete version 3 lockfile.");
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === "node_modules/axios" || path.endsWith("/node_modules/axios") || entry.name === "axios" ||
        /^https:\/\/registry\.npmjs\.org\/axios\//.test(entry.resolved ?? "")) {
      throw new Error("Axios is forbidden in the Fetch-only dependency graph.");
    }
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      for (const [name, spec] of Object.entries(entry[field] ?? {})) {
        if (name === "axios" || /^npm:axios(?:@|$)/.test(spec)) throw new Error("Axios dependency edges are forbidden.");
      }
    }
  }
}

export function isGovernedSdk(lock, path, entry) {
  return path === sdkWorkspacePath && entry.version === sdk.version && entry.integrity === sdk.integrity &&
    entry.license === "Apache-2.0" && entry.resolved === `file:${sdkArchive}` &&
    lock.packages["packages/stellar"]?.dependencies?.[sdk.name] === sdkWorkspaceSpec;
}

export function requireWorkspaceSdkLock(lock) {
  requireAxiosFree(lock);
  const locations = Object.keys(lock.packages).filter((path) => path.endsWith(`/node_modules/${sdk.name}`) ||
    path === `node_modules/${sdk.name}` || lock.packages[path].name === sdk.name);
  if (locations.length !== 1 || locations[0] !== sdkWorkspacePath ||
      !isGovernedSdk(lock, sdkWorkspacePath, lock.packages[sdkWorkspacePath])) {
    throw new Error("Expected exactly the governed Stellar SDK workspace resolution.");
  }
}

export async function requireSdkArchive(root) {
  const file = join(root, sdkArchive);
  if (!(await lstat(file)).isFile() || integrity(await readFile(file)) !== sdk.integrity) {
    throw new Error("Fetch SDK archive differs from the reviewed integrity pin.");
  }
  return file;
}

export function registryOrigin(entry) {
  return typeof entry.resolved === "string" && /^https:\/\/registry\.npmjs\.org\//.test(entry.resolved) &&
    typeof entry.integrity === "string" && /^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity) &&
    Buffer.from(entry.integrity.slice(7), "base64").length === 64;
}

export function verifySdkStage(workspace, stage) {
  requireWorkspaceSdkLock(workspace);
  requireAxiosFree(stage);
  const source = workspace.packages[sdkWorkspacePath];
  const candidate = stage.packages[`node_modules/${sdk.name}`];
  if (!source || !isGovernedSdk(workspace, sdkWorkspacePath, source) ||
      !candidate || candidate.version !== sdk.version || candidate.integrity !== sdk.integrity ||
      candidate.resolved !== `file:${sdkStageFilename}` || candidate.license !== source.license ||
      !["dependencies", "optionalDependencies", "peerDependencies"].every((key) =>
        isDeepStrictEqual(source[key], candidate[key])) ||
      stage.packages[""].dependencies?.[sdk.name] !== `file:${sdkStageFilename}`) {
    throw new Error("SDK staging lock differs from the governed archive pin.");
  }
  for (const [path, entry] of Object.entries(stage.packages)) {
    if (!path || path === `node_modules/${sdk.name}`) continue;
    const original = workspace.packages[path];
    if (!path.startsWith("node_modules/") || entry.link || !registryOrigin(entry) || !original ||
        original.dev || !["version", "license", "integrity", "resolved", "dependencies", "optionalDependencies",
          "peerDependencies", "peerDependenciesMeta"].every((key) => isDeepStrictEqual(original[key], entry[key]))) {
      throw new Error(`SDK staging dependency differs from the reviewed workspace lock at ${path}.`);
    }
  }
  const reachable = new Set([`node_modules/${sdk.name}`]);
  for (const path of reachable) {
    const entry = stage.packages[path];
    if (!entry) throw new Error(`Missing SDK staging dependency at ${path}.`);
    for (const name of Object.keys(entry.dependencies ?? {})) reachable.add(`node_modules/${name}`);
    for (const name of Object.keys(entry.peerDependencies ?? {})) {
      if (!entry.peerDependenciesMeta?.[name]?.optional) reachable.add(`node_modules/${name}`);
    }
    for (const name of Object.keys(entry.optionalDependencies ?? {})) {
      if (stage.packages[`node_modules/${name}`]) reachable.add(`node_modules/${name}`);
    }
  }
  if (reachable.size !== Object.keys(stage.packages).length - 1) throw new Error("Unexpected SDK staging dependencies.");
}

export function verifySdkConsumer(lock, stage) {
  requireAxiosFree(lock);
  const owner = "node_modules/@reseed-labs/stellar";
  const pin = lock.packages[owner]?.dependencies?.[sdk.name];
  const bundled = Object.entries(lock.packages).filter(([, entry]) => entry.inBundle);
  if (pin !== sdk.version || bundled.length !== Object.keys(stage.packages).length - 1) {
    throw new Error("Consumer is missing the exact bundled SDK closure.");
  }
  for (const [path, entry] of bundled) {
    const staged = path.startsWith(`${owner}/`) && stage.packages[path.slice(owner.length + 1)];
    if (!staged || entry.version !== staged.version || entry.resolved || entry.link) {
      throw new Error(`Unexpected consumer bundle resolution at ${path}.`);
    }
  }
  const allSdks = Object.keys(lock.packages).filter((path) => path === `node_modules/${sdk.name}` ||
    path.endsWith(`/node_modules/${sdk.name}`) || lock.packages[path].name === sdk.name);
  if (allSdks.length !== 1 || allSdks[0] !== `${owner}/node_modules/${sdk.name}`) {
    throw new Error("Unexpected external Stellar SDK resolution in consumer lock.");
  }
}
