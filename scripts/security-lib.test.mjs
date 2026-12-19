import assert from "node:assert/strict";
import test from "node:test";
import { auditLockfile, validateSbom } from "./security-lib.mjs";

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
