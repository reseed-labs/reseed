import assert from "node:assert/strict";
import test from "node:test";
import { auditLockfile, matchReleaseArtifacts, productionSbom, validateSbom } from "./security-lib.mjs";

test("lock auditing rejects unexpected origins, integrity and production licenses", () => {
  const valid = { resolved: "https://registry.npmjs.org/example/-/example.tgz", integrity: "sha512-" + Buffer.alloc(64).toString("base64"), license: "MIT" };
  const lock = (entry) => ({ lockfileVersion: 3, packages: { "node_modules/example": entry } });
  assert.deepEqual(auditLockfile(lock(valid)), []);
  assert.equal(auditLockfile(lock({ ...valid, resolved: "https://example.invalid/pkg" })).length, 1);
  assert.equal(auditLockfile(lock({ ...valid, integrity: "" })).length, 1);
  assert.equal(auditLockfile(lock({ ...valid, license: "UNKNOWN" })).length, 1);
  assert.equal(auditLockfile({}).length, 1);
});

test("SBOM validation requires the expected format and SDK", () => {
  assert.equal(validateSbom({ bomFormat: "CycloneDX", components: [{ name: "@stellar/stellar-sdk", version: "17.5.0" }] }), true);
  assert.equal(validateSbom({ bomFormat: "CycloneDX", components: [] }), false);
});

test("production inventory retains shared transitive dependencies and rejects incomplete graphs", () => {
  const pin = "17.5.0";
  const sdk = "@stellar/stellar-sdk@" + pin;
  const lock = { name: "repo", version: "1", packages: {
    "packages/stellar": { name: "@reseed/stellar", version: "1", dependencies: { "@stellar/stellar-sdk": pin } },
    "node_modules/@stellar/stellar-sdk": { version: pin },
    "node_modules/@reseed/stellar": { link: true },
    "node_modules/devtool": { dev: true, version: "1" },
    "node_modules/debug": { version: "4" },
  } };
  const full = {
    bomFormat: "CycloneDX", metadata: { component: { "bom-ref": "repo@1" } },
    components: [
      { name: "stellar", version: "1", "bom-ref": "@reseed/stellar@1" },
      { name: "@stellar/stellar-sdk", version: pin, "bom-ref": sdk },
      { name: "debug", version: "4", "bom-ref": "debug@4" },
      { name: "devtool", version: "1", "bom-ref": "devtool@1" },
    ],
    dependencies: [
      { ref: "repo@1", dependsOn: ["@reseed/stellar@1", "devtool@1"] },
      { ref: "@reseed/stellar@1", dependsOn: [sdk] },
      { ref: sdk, dependsOn: ["debug@4"] },
      { ref: "devtool@1", dependsOn: ["debug@4"] },
    ],
  };
  const result = productionSbom(full, lock);
  assert.deepEqual(result.components.map((item) => item.name), ["stellar", "@stellar/stellar-sdk", "debug"]);
  assert.deepEqual(result.dependencies[0].dependsOn, ["@reseed/stellar@1"]);
  assert.throws(() => productionSbom({ ...full, components: full.components.slice(0, 2) }, lock), /missing/);
  assert.throws(() => productionSbom({ ...full, dependencies: full.dependencies.slice(0, 2) }, lock), /Disconnected/);
  const mismatched = structuredClone(lock);
  mismatched.packages["packages/stellar"].dependencies["@stellar/stellar-sdk"] = "17.4.0";
  assert.throws(() => productionSbom(full, mismatched), /SDK pin/);
});

test("release metadata must match the rebuilt version, name, filename and digest", () => {
  const version = "1.0.0-rc.1";
  const reference = { version, artifacts: ["cli", "core", "stellar"].map((name, index) => ({
    name: "@reseed/" + name, version, filename: "reseed-" + name + "-" + version + ".tgz",
    sha256: String(index).repeat(64),
  })) };
  assert.doesNotThrow(() => matchReleaseArtifacts(structuredClone(reference), reference, version));
  assert.throws(() => matchReleaseArtifacts(reference, reference, "1.0.0"));
  for (const change of [{ version: "1.0.0" }, { name: "@reseed/core" }, { filename: "../outside.tgz" },
    { filename: reference.artifacts[1].filename }, { sha256: "d".repeat(64) }]) {
    const manifest = structuredClone(reference);
    Object.assign(manifest.artifacts[0], change);
    assert.throws(() => matchReleaseArtifacts(manifest, reference, version), /identity/);
  }
});
