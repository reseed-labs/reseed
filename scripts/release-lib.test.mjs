import assert from "node:assert/strict";
import test from "node:test";
import { assertReleaseVersions, changelogEntries } from "./release-lib.mjs";

test("release versions and internal pins must agree", () => {
  const root = { version: "0.1.0" };
  assert.equal(assertReleaseVersions(root, [{ version: "0.1.0", dependencies: { "@reseed/core": "0.1.0" } }], "0.1.0"), "0.1.0");
  assert.throws(() => assertReleaseVersions(root, [{ version: "0.2.0" }], "0.1.0"));
  assert.throws(() => assertReleaseVersions(root, [{ version: "0.1.0", dependencies: { "@reseed/core": "^0.1.0" } }], "0.1.0"));
  assert.throws(() => assertReleaseVersions(root, [], "0.2.0"));
});

test("changelog groups conventional commits and marks breaking changes", () => {
  const text = changelogEntries("abc12345\tfeat(cli): add command\ndef12345\tfix!: remove old API\n12345678\tUnstructured");
  assert.match(text, /Features/);
  assert.match(text, /Breaking changes/);
  assert.doesNotMatch(text, /Unstructured/);
});
