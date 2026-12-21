import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { archiveName, assertReleaseVersions, changelogEntries, normalizeArchiveModes, WORKSPACES } from "./release-lib.mjs";

test("release versions and internal pins must agree", () => {
  const root = { version: "0.1.0" };
  assert.equal(assertReleaseVersions(root, [{ version: "0.1.0", dependencies: { "@reseed-labs/core": "0.1.0" } }], "0.1.0"), "0.1.0");
  assert.throws(() => assertReleaseVersions(root, [{ version: "0.2.0" }], "0.1.0"));
  assert.throws(() => assertReleaseVersions(root, [{ version: "0.1.0", dependencies: { "@reseed-labs/core": "^0.1.0" } }], "0.1.0"));
  assert.throws(() => assertReleaseVersions(root, [], "0.2.0"));
});

test("release preparation rejects dependencies on the former scope and unlisted siblings", () => {
  const version = "1.0.0-rc.1";
  for (const dependencies of [
    { "@reseed/core": version },
    { "@reseed-labs/unlisted": version },
    { "@reseed-labs/core": "npm:@reseed/core@" + version },
    { "legacy-core": "npm:@reseed/core@" + version },
    { "aliased-core": "npm:@reseed-labs/core@" + version },
  ]) {
    for (const field of ["dependencies", "optionalDependencies", "peerDependencies"]) {
      assert.throws(() => assertReleaseVersions({ version }, [{ version, [field]: dependencies }], version), /dependency|dependencies/);
    }
  }
});

test("packing and detached review expect the same scoped npm filenames", () => {
  assert.deepEqual(WORKSPACES.map((item) => archiveName(item, "1.0.0-rc.1")), [
    "reseed-labs-stellar-1.0.0-rc.1.tgz",
    "reseed-labs-core-1.0.0-rc.1.tgz",
    "reseed-labs-cli-1.0.0-rc.1.tgz",
  ]);
});

test("the lockfile links all three private workspaces and pins the intended package graph", async () => {
  const json = async (path) => JSON.parse(await readFile(new URL("../" + path, import.meta.url), "utf8"));
  const lock = await json("package-lock.json");
  const { version } = lock;
  const graph = {
    "@reseed-labs/stellar": [],
    "@reseed-labs/core": ["@reseed-labs/stellar"],
    "@reseed-labs/cli": ["@reseed-labs/core", "@reseed-labs/stellar"],
  };
  assert.deepEqual(WORKSPACES.map(({ name }) => name), Object.keys(graph));
  for (const { name, path } of WORKSPACES) {
    const manifest = await json(path + "/package.json");
    assert.equal(manifest.name, name);
    assert.equal(manifest.private, true);
    assert.equal(manifest.version, version);
    assert.deepEqual(lock.packages["node_modules/" + name], { resolved: path, link: true });
    assert.equal(lock.packages[path].name, name);
    assert.deepEqual(lock.packages[path].dependencies, manifest.dependencies);
    const internal = Object.keys(manifest.dependencies).filter((dep) => dep.startsWith("@reseed-labs/"));
    assert.deepEqual(internal.sort(), graph[name]);
    for (const dep of internal) assert.equal(manifest.dependencies[dep], version);
  }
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
