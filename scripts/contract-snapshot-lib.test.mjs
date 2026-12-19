import assert from "node:assert/strict";
import test from "node:test";
import { changedDeclarations, declarationDigest, normalizeCliHelp } from "./contract-snapshot-lib.mjs";

test("declaration hashes ignore line endings and source map locations", () => {
  assert.equal(declarationDigest("export type A = string;\r\n//# sourceMappingURL=a.map"),
    declarationDigest("export type A = string;\n//# sourceMappingURL=b.map"));
  assert.notEqual(declarationDigest("export type A = string;"), declarationDigest("export type A = number;"));
});
test("contract comparison detects added, removed and changed declarations", () => {
  assert.deepEqual(changedDeclarations({ a: "1", b: "2", c: "3" }, { a: "2", c: "3", d: "4" }), ["a", "b", "d"]);
});
test("help normalization ignores only the leading version", () => {
  assert.equal(normalizeCliHelp("Reseed CLI (1.0.0) — help"), "Reseed CLI (<version>) — help");
  assert.notEqual(normalizeCliHelp("Reseed CLI (1.0.0) — help"), normalizeCliHelp("Reseed CLI (1.0.0) — changed"));
});
