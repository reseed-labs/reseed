import { describe, expect, it } from "vitest";
import { resolveProjectProfile, resolveProjectReference } from "../src/index.js";

const project = {
  kind: "reseed-project", version: 1, base: "manifests/base.json",
  variables: { CODE: "USD" },
  profiles: { local: { network: "quickstart", overlay: "env/local.json", variables: { CODE: "TEST" } } },
};
const documents: Record<string, unknown> = {
  "manifests/base.json": { version: 1, imports: ["shared.json"], seed: { mode: "env", envVar: "TEST_SEED", testOnly: true } },
  "manifests/shared.json": { accounts: [{ alias: "issuer", source: "derived" }],
    assets: [{ alias: "usd", code: "${CODE}", issuer: "issuer" }] },
  "env/local.json": { trustlines: [{ account: "holder", asset: "usd" }] },
};
const read = (path: string) => Promise.resolve(documents[path]);

describe("project profiles", () => {
  it("inherits overlays and variables in order without changing network", async () => {
    const inherited = { ...project, profiles: {
      ...project.profiles,
      testing: { extends: "local", variables: { CODE: "TESTING" }, overlay: "env/testing.json" },
    } };
    const files: Record<string, unknown> = {
      ...documents, "env/testing.json": { trustlines: [] },
    };
    const result = await resolveProjectProfile(inherited, "testing", (path) => Promise.resolve(files[path]));
    expect(result).toMatchObject({ network: "quickstart", manifest: {
      assets: [{ alias: "usd", code: "TESTING", issuer: "issuer" }], trustlines: [],
    } });
  });

  it("rejects unknown, cyclic and cross-network parents even in unselected profiles", async () => {
    for (const [profiles, code] of [
      [{ local: { extends: "missing" } }, "PROJECT_PROFILE_UNKNOWN"],
      [{ local: { extends: "other" }, other: { extends: "local" } }, "PROJECT_PROFILE_CYCLE"],
      [{ local: { network: "quickstart" }, other: { extends: "local", network: "testnet" } }, "PROJECT_NETWORK_CONFLICT"],
      [{ local: {} }, "PROJECT_NETWORK_INVALID"],
    ] as const) {
      await expect(resolveProjectProfile({ ...project, profiles }, "local", read)).rejects.toMatchObject({ code });
    }
  });
  it("resolves ordered imports, explicit network, overlay and public variables", async () => {
    const result = await resolveProjectProfile(project, "local", read);
    expect(result).toMatchObject({ profile: "local", network: "quickstart", manifest: {
      version: 1, network: "quickstart", assets: [{ alias: "usd", code: "TEST", issuer: "issuer" }],
      accounts: [{ alias: "issuer", source: "derived" }], trustlines: [{ account: "holder", asset: "usd" }],
    } });
    expect(await resolveProjectProfile(project, "local", read)).toEqual(result);
  });

  it("requires a profile and rejects mainnet in any profile", async () => {
    await expect(resolveProjectProfile(project, undefined, read)).rejects.toMatchObject({ code: "PROJECT_PROFILE_REQUIRED" });
    await expect(resolveProjectProfile(project, "absent", read)).rejects.toMatchObject({ code: "PROJECT_PROFILE_UNKNOWN" });
    await expect(resolveProjectProfile({ ...project, profiles: {
      ...project.profiles, unsafe: { network: "mainnet" },
    } }, "local", read)).rejects.toMatchObject({ code: "PROJECT_NETWORK_INVALID" });
  });

  it("rejects cycles, conflicting imports and network overrides", async () => {
    for (const [overrides, code] of [
      [{ "manifests/shared.json": { imports: ["base.json"] } }, "PROJECT_IMPORT_CYCLE"],
      [{ "manifests/shared.json": { version: 2 } }, "PROJECT_IMPORT_CONFLICT"],
      [{ "env/local.json": { network: "testnet" } }, "PROJECT_NETWORK_CONFLICT"],
      [{ "env/local.json": { version: 2 } }, "PROJECT_VERSION_CONFLICT"],
    ] as const) {
      await expect(resolveProjectProfile(project, "local", (path) =>
        Promise.resolve(({ ...documents, ...overrides } as Record<string, unknown>)[path]),
      )).rejects.toMatchObject({ code });
    }
  });

  it("refuses secret substitution, inline seeds and undefined variables", async () => {
    for (const [fragment, code] of [
      [{ seed: { mode: "inlineTestSeed", value: "test" } }, "PROJECT_SECRET_REFUSED"],
      [{ seed: { mode: "env", envVar: "${CODE}", testOnly: true } }, "PROJECT_SEED_SUBSTITUTION"],
      [{ accounts: [{ alias: "${MISSING}" }] }, "PROJECT_VARIABLE_UNDEFINED"],
      [{ accounts: [{ publicKey: "S" + "A".repeat(55) }] }, "PROJECT_SECRET_REFUSED"],
    ] as const) {
      await expect(resolveProjectProfile(project, "local", (path) =>
        Promise.resolve(path === "manifests/base.json" ? fragment : documents[path]),
      )).rejects.toMatchObject({ code });
    }
  });

  it("replaces overlay arrays and preserves import order", async () => {
    const files: Record<string, unknown> = {
      ...documents,
      "manifests/base.json": { version: 1, imports: ["one.json", "two.json"] },
      "manifests/one.json": { accounts: [{ alias: "first" }] },
      "manifests/two.json": { accounts: [{ alias: "second" }], assets: [] },
      "env/local.json": { accounts: [{ alias: "replacement" }] },
    };
    const result = await resolveProjectProfile(project, "local", (path) => Promise.resolve(files[path]));
    expect(result.manifest).toMatchObject({ accounts: [{ alias: "replacement" }], assets: [] });
    const noOverlay = await resolveProjectProfile({
      ...project, profiles: { local: { network: "quickstart" } },
    }, "local", (path) => Promise.resolve(files[path]));
    expect(noOverlay.manifest).toMatchObject({ accounts: [{ alias: "first" }, { alias: "second" }] });
  });

  it("confines references to the project root", () => {
    expect(resolveProjectReference("manifests/base.json", "../shared.json")).toBe("shared.json");
    for (const path of ["../../outside.json", "/etc/passwd", "C:\\outside.json", "bad\0path"]) {
      expect(() => resolveProjectReference("manifests/base.json", path)).toThrow();
    }
  });
});
