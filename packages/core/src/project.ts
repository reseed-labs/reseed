import { posix } from "node:path";
import { isSupportedNetworkName, type SupportedNetwork } from "@reseed-labs/stellar";

export class ProjectResolutionError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "ProjectResolutionError";
  }
}

type JsonObject = Record<string, unknown>;
export type ProjectDocumentReader = (path: string) => Promise<unknown>;

const RESOURCE_KEYS = new Set([
  "accounts", "assets", "trustlines", "payments", "sacs", "dataEntries",
  "clawbacks", "sponsorships", "sponsorshipRevocations", "liquidityPools", "poolShareTrustlines", "poolOperations",
  "claimableBalances", "claimableClaims", "bumpSequences", "trustlineFlags", "pathPayments", "offers",
]);
const SAFE_NAME = /^[a-z][a-z0-9-]{0,63}$/;
const VARIABLE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const SECRET_SHAPE = /S[A-Z2-7]{55}/;
const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function fail(code: string, message: string): never {
  throw new ProjectResolutionError(code, message);
}

function object(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function keys(value: JsonObject, allowed: readonly string[]): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail("PROJECT_INVALID", "Unexpected project field.");
}

function checkPublic(value: unknown, depth = 0): void {
  if (depth > 64) fail("PROJECT_INVALID", "Project document nesting exceeds the limit.");
  if (typeof value === "string") {
    if (SECRET_SHAPE.test(value) || value === "inlineTestSeed") {
      fail("PROJECT_SECRET_REFUSED", "Project documents cannot contain secret material or inline seeds.");
    }
  } else if (Array.isArray(value)) {
    for (const item of value) checkPublic(item, depth + 1);
  } else if (object(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key) || SECRET_SHAPE.test(key)) fail("PROJECT_INVALID", "Invalid project field.");
      checkPublic(item, depth + 1);
    }
  }
}

/** Resolve a document reference within the project root. Paths use forward slashes. */
export function resolveProjectReference(from: string, reference: unknown): string {
  if (typeof reference !== "string" || reference.length === 0 || reference.includes("\\") || reference.includes("${") ||
      reference.includes("\0") || posix.isAbsolute(reference) || /^[A-Za-z]:/.test(reference)) {
    return fail("PROJECT_PATH_INVALID", "Project references must be relative paths.");
  }
  const result = posix.normalize(posix.join(posix.dirname(from), reference));
  if (result === ".." || result.startsWith("../") || result === ".") {
    return fail("PROJECT_PATH_INVALID", "Project references must stay within the project root.");
  }
  return result;
}

function variables(value: unknown): Readonly<Record<string, string>> {
  if (value === undefined) return {};
  if (!object(value)) return fail("PROJECT_VARIABLES_INVALID", "Project variables must be an object of public strings.");
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [name, entry] of Object.entries(value)) {
    if (!VARIABLE_NAME.test(name) || typeof entry !== "string" || entry.includes("${") || SECRET_SHAPE.test(entry)) {
      return fail("PROJECT_VARIABLES_INVALID", "Variables must have uppercase names and public literal values.");
    }
    result[name] = entry;
  }
  return result;
}

function substitute(value: unknown, vars: Readonly<Record<string, string>>, budget: { remaining: number }, inSeed = false): unknown {
  if (typeof value === "string") {
    if (inSeed && value.includes("${")) return fail("PROJECT_SEED_SUBSTITUTION", "Seed configuration cannot use variables.");
    const replaced = value.replace(/\$\{([A-Z][A-Z0-9_]{0,63})\}/g, (_, name: string) => {
      const replacement = vars[name];
      if (replacement === undefined) return fail("PROJECT_VARIABLE_UNDEFINED", "A project variable is undefined.");
      budget.remaining -= replacement.length;
      if (budget.remaining < 0) return fail("PROJECT_VARIABLES_INVALID", "Variable expansion exceeds the project limit.");
      return replacement;
    });
    if (replaced.includes("${") || SECRET_SHAPE.test(replaced)) return fail("PROJECT_VARIABLES_INVALID", "Invalid substitution.");
    return replaced;
  }
  if (Array.isArray(value)) return value.map((entry) => substitute(entry, vars, budget, inSeed));
  if (object(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
      if (key.includes("${")) return fail("PROJECT_VARIABLES_INVALID", "Variable substitution in keys is unsupported.");
      return [key, substitute(entry, vars, budget, inSeed || key === "seed")];
    }));
  }
  return value;
}

function mergeImports(parts: readonly JsonObject[]): JsonObject {
  const result: JsonObject = Object.create(null) as JsonObject;
  for (const part of parts) {
    for (const [key, value] of Object.entries(part)) {
      const prior = result[key];
      if (prior === undefined) result[key] = value;
      else if (RESOURCE_KEYS.has(key) && Array.isArray(prior) && Array.isArray(value)) {
        const previousItems: readonly unknown[] = prior;
        const currentItems: readonly unknown[] = value;
        result[key] = [...previousItems, ...currentItems];
      }
      else if (JSON.stringify(prior) !== JSON.stringify(value)) {
        return fail("PROJECT_IMPORT_CONFLICT", "Imported documents define conflicting fields.");
      }
    }
  }
  return result;
}

export interface ResolvedProject {
  readonly profile: string;
  readonly network: SupportedNetwork;
  readonly manifest: unknown;
}

/** Resolve a selected profile using an injected document reader. No environment variables are read. */
export async function resolveProjectProfile(
  project: unknown,
  profile: string | undefined,
  readDocument: ProjectDocumentReader,
): Promise<ResolvedProject> {
  if (!object(project) || project["kind"] !== "reseed-project" || project["version"] !== 1) {
    return fail("PROJECT_INVALID", "Expected a version 1 reseed project.");
  }
  checkPublic(project);
  keys(project, ["kind", "version", "base", "profiles", "variables"]);
  if (profile === undefined || !SAFE_NAME.test(profile) || !object(project["profiles"])) {
    return fail("PROJECT_PROFILE_REQUIRED", "Select an explicit project profile.");
  }
  const profiles = project["profiles"];
  for (const [name, candidate] of Object.entries(profiles)) {
    if (!SAFE_NAME.test(name) || !object(candidate)) return fail("PROJECT_INVALID", "Invalid project profile.");
    keys(candidate, ["network", "overlay", "variables", "extends"]);
    if (candidate["network"] !== undefined &&
      (typeof candidate["network"] !== "string" || !isSupportedNetworkName(candidate["network"]))) {
      return fail("PROJECT_NETWORK_INVALID", "Every profile must select a supported non-mainnet network.");
    }
    if (candidate["extends"] !== undefined &&
      (typeof candidate["extends"] !== "string" || !SAFE_NAME.test(candidate["extends"]))) {
      return fail("PROJECT_PROFILE_INVALID", "Profile parents must be valid profile names.");
    }
    if (candidate["overlay"] !== undefined) resolveProjectReference("reseed.json", candidate["overlay"]);
    variables(candidate["variables"]);
  }
  const chains = new Map<string, readonly JsonObject[]>();
  const chainFor = (name: string, visiting: Set<string>): readonly JsonObject[] => {
    const cached = chains.get(name);
    if (cached !== undefined) {
      if (visiting.size + cached.length > 32) return fail("PROJECT_PROFILE_LIMIT", "Profile inheritance exceeds the depth limit.");
      return cached;
    }
    if (visiting.has(name)) return fail("PROJECT_PROFILE_CYCLE", "Profile inheritance contains a cycle.");
    if (visiting.size >= 32) return fail("PROJECT_PROFILE_LIMIT", "Profile inheritance exceeds the depth limit.");
    const candidate = profiles[name];
    if (!object(candidate)) return fail("PROJECT_PROFILE_UNKNOWN", "A selected or inherited profile does not exist.");
    visiting.add(name);
    try {
      const parent = candidate["extends"];
      const ancestors = typeof parent === "string" ? chainFor(parent, visiting) : [];
      const inheritedNetwork = ancestors[0]?.["network"];
      const ownNetwork = candidate["network"];
      if (ancestors.length === 0 && (typeof ownNetwork !== "string" || !isSupportedNetworkName(ownNetwork))) {
        return fail("PROJECT_NETWORK_INVALID", "A root profile must select a supported non-mainnet network.");
      }
      if (ownNetwork !== undefined && inheritedNetwork !== undefined && ownNetwork !== inheritedNetwork) {
        return fail("PROJECT_NETWORK_CONFLICT", "An inherited profile cannot change its network.");
      }
      const chain = [...ancestors, candidate];
      chains.set(name, chain);
      return chain;
    } finally {
      visiting.delete(name);
    }
  };
  for (const name of Object.keys(profiles)) chainFor(name, new Set());
  const chain = chainFor(profile, new Set());
  const network = chain[0]?.["network"];
  if (typeof network !== "string" || !isSupportedNetworkName(network)) {
    return fail("PROJECT_NETWORK_INVALID", "The profile must select a supported non-mainnet network.");
  }
  const vars = Object.assign({}, variables(project["variables"]), ...chain.map((item) => variables(item["variables"]))) as Record<string, string>;
  const active = new Set<string>();
  // Cache reads only. Each occurrence consumes the same traversal budget,
  // including repeated references to subtrees shared with an overlay.
  const documents = new Map<string, JsonObject>();
  let visits = 0;
  const load = async (path: string): Promise<JsonObject> => {
    if (active.has(path)) return fail("PROJECT_IMPORT_CYCLE", "Project imports contain a cycle.");
    if (active.size >= 32 || ++visits > 256) return fail("PROJECT_IMPORT_LIMIT", "Project import limits exceeded.");
    active.add(path);
    try {
      let raw = documents.get(path);
      if (raw === undefined) {
        const document = await readDocument(path);
        if (!object(document)) return fail("PROJECT_INVALID", "Project documents must be JSON objects.");
        checkPublic(document);
        documents.set(path, document);
        raw = document;
      }
      const imports = raw["imports"] ?? [];
      if (!Array.isArray(imports)) return fail("PROJECT_INVALID", "Document imports must be an array.");
      const imported: JsonObject[] = [];
      for (const reference of imports) imported.push(await load(resolveProjectReference(path, reference)));
      const own = Object.fromEntries(Object.entries(raw).filter(([key]) => key !== "imports"));
      return mergeImports([...imported, own]);
    } finally {
      active.delete(path);
    }
  };
  const base = await load(resolveProjectReference("reseed.json", project["base"]));
  if (base["network"] !== undefined && base["network"] !== network) {
    return fail("PROJECT_NETWORK_CONFLICT", "Document network conflicts with the selected profile.");
  }
  let manifest = { ...base };
  for (const item of chain) {
    if (item["overlay"] === undefined) continue;
    const overlay = await load(resolveProjectReference("reseed.json", item["overlay"]));
    if (overlay["network"] !== undefined && overlay["network"] !== network) {
      return fail("PROJECT_NETWORK_CONFLICT", "Document network conflicts with the selected profile.");
    }
    if (manifest["version"] !== undefined && overlay["version"] !== undefined && manifest["version"] !== overlay["version"]) {
      return fail("PROJECT_VERSION_CONFLICT", "The overlay cannot change the base manifest version.");
    }
    manifest = { ...manifest, ...overlay };
  }
  const resolved = substitute({ ...manifest, network }, vars, { remaining: 8 * 1024 * 1024 });
  checkPublic(resolved);
  return { profile, network, manifest: resolved };
}
