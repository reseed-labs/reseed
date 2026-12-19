import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { assertReleaseVersions, changelogEntries, normalizeArchiveModes } from "./release-lib.mjs";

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

test("staged modes depend only on declared bin paths, regardless of prior installs", async () => {
  const stage = await mkdtemp(join(tmpdir(), "reseed-modes-"));
  try {
    await mkdir(join(stage, "dist"));
    const bin = join(stage, "dist", "bin.js");
    const library = join(stage, "dist", "index.js");
    const metadata = join(stage, "package.json");
    await writeFile(bin, "cli");
    await writeFile(library, "module");
    await writeFile(metadata, "{}");
    for (const mode of [0o600, 0o755]) {
      for (const file of [bin, library, metadata]) await chmod(file, mode);
      await normalizeArchiveModes(stage, { reseed: "./dist/bin.js" });
      assert.equal(await readFile(bin, "utf8"), "cli");
      assert.equal(await readFile(library, "utf8"), "module");
      // Windows exposes only the writable bit through chmod.
      if (process.platform !== "win32") {
        assert.equal((await stat(bin)).mode & 0o777, 0o755);
        assert.equal((await stat(library)).mode & 0o777, 0o644);
        assert.equal((await stat(metadata)).mode & 0o777, 0o644);
      }
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
