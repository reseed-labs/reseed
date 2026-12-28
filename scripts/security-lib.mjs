import { isGovernedSdk, registryOrigin, sdk, sdkArchive, sdkWorkspacePath, sdkWorkspaceSpec } from "./stellar-distribution.mjs";

const APPROVED_PRODUCTION_LICENSES = new Set(["Apache-2.0", "MIT", "BSD-3-Clause"]);

export function auditLockfile(lock) {
  const issues = [];
  if (lock?.lockfileVersion !== 3 || !lock.packages || typeof lock.packages !== "object") {
    return ["Expected a version 3 package lock."];
  }
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.link || !/(^|\/)node_modules\//.test(path)) continue;
    if (path === sdkWorkspacePath ? !isGovernedSdk(lock, path, entry) : !registryOrigin(entry)) {
      issues.push(`${path}: registry origin or SHA-512 integrity requires review.`);
    }
    if (!entry.dev && !APPROVED_PRODUCTION_LICENSES.has(entry.license)) {
      issues.push(`${path}: production license requires review.`);
    }
  }
  return issues;
}
export function validateSbom(sbom) {
  return sbom?.bomFormat === "CycloneDX" && Array.isArray(sbom.components) &&
    sbom.components.some((item) => item.name === "@stellar/stellar-sdk" && typeof item.version === "string");
}

/** npm can omit dependencies shared by production and dev tools when using
 * --omit=dev. Start from the complete npm inventory and retain the exact
 * production lockfile references, including scoped workspace packages.
 * https://docs.npmjs.com/cli/npm-sbom/
 */
export function productionSbom(full, lock) {
  if (!validateSbom(full) || !Array.isArray(full.dependencies)) throw new Error("Invalid npm inventory.");
  const root = full.metadata?.component?.["bom-ref"];
  if (!root || root !== lock.name + "@" + lock.version || full.metadata.component.version !== lock.version) {
    throw new Error("Unexpected SBOM root.");
  }
  // npm can use the checkout directory for the root display name. Bind the
  // generated inventory to the lockfile before hashing or comparing evidence.
  const metadata = { ...full.metadata, component: { ...full.metadata.component, name: lock.name } };
  const required = new Set();
  const names = new Map();
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (!path || entry.dev || entry.link) continue;
    const name = entry.name ?? path.split("node_modules/").at(-1);
    const ref = name + "@" + entry.version;
    required.add(ref);
    // npm uses the unscoped name for a workspace component.
    names.set(ref, path.includes("node_modules/") ? name : name.split("/").at(-1));
  }
  const components = full.components.filter((item) => required.has(item["bom-ref"]));
  const present = new Set(components.map((component) => component["bom-ref"]));
  if (present.size !== required.size || components.length !== required.size ||
      components.some((item) => !item["bom-ref"].endsWith("@" + item.version) ||
        (item.name !== names.get(item["bom-ref"]) && item["bom-ref"] !== item.name + "@" + item.version))) {
    throw new Error("SBOM is missing or duplicating a production package.");
  }
  const pin = lock.packages["packages/stellar"]?.dependencies?.[sdk.name];
  const sdkVersion = pin === sdkWorkspaceSpec ? sdk.version : pin;
  if (!components.some((item) => item.name === "@stellar/stellar-sdk" &&
      item.version === sdkVersion && item["bom-ref"] === "@stellar/stellar-sdk@" + sdkVersion)) {
    throw new Error("SBOM does not include the exact SDK pin.");
  }
  const dependencies = full.dependencies.filter(({ ref }) => ref === root || required.has(ref))
    .map(({ ref, dependsOn }) => ({ ref, dependsOn: (dependsOn ?? []).filter((id) => required.has(id)) }));
  const graph = new Map(dependencies.map((node) => [node.ref, node.dependsOn]));
  if (graph.size !== dependencies.length) throw new Error("Duplicate dependency graph reference.");
  const reachable = new Set([root]);
  for (const ref of reachable) for (const child of graph.get(ref) ?? []) reachable.add(child);
  if (reachable.size !== required.size + 1) throw new Error("Disconnected production SBOM.");
  if (graph.size !== required.size + 1) throw new Error("Missing dependency graph entry.");
  const portableComponents = components.map((item) => {
    if (item.name !== sdk.name || pin !== sdkWorkspaceSpec) return item;
    const refs = item.externalReferences;
    const local = refs?.filter(({ url }) => typeof url === "string" && url.startsWith("file:"));
    if (local?.length !== 1 || !local[0].url.replaceAll("\\", "/").endsWith(`/${sdkArchive}`)) {
      throw new Error("Expected exactly one governed SDK archive location in the SBOM.");
    }
    return { ...item, externalReferences: refs.map((ref) => ref === local[0]
      ? { ...ref, url: `file:${sdkArchive}` } : ref) };
  });
  return { ...full, metadata, components: portableComponents, dependencies };
}

export function matchReleaseArtifacts(manifest, rebuilt, version) {
  if (!version || manifest?.version !== version || rebuilt?.version !== version ||
      !Array.isArray(manifest.artifacts) || manifest.artifacts.length !== rebuilt.artifacts.length) {
    throw new Error("Release version or archive count differs from the current build.");
  }
  const filenames = new Set();
  for (const expected of rebuilt.artifacts) {
    const entry = manifest.artifacts.find((item) => item?.name === expected.name);
    if (!entry || expected.version !== version || entry.version !== version ||
        !/^[a-z0-9.-]+\.tgz$/.test(expected.filename) || filenames.has(expected.filename) ||
        entry.filename !== expected.filename || !/^[a-f0-9]{64}$/.test(entry.sha256) ||
        entry.sha256 !== expected.sha256) throw new Error("Archive identity differs from the current build.");
    filenames.add(expected.filename);
  }
}
