import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { archiveName, assertReleaseVersions, auditConsumer, changelogEntries, consumerInstallArgs, normalizeArchiveModes, runReleaseStep, WORKSPACES } from "./release-lib.mjs";

test("release steps bound execution and suppress both output streams on failure", () => {
  const install = (result) => runReleaseStep("Consumer install", ["private argument"], "scratch", (_, args, options) => {
    assert.equal(options.timeout, 300_000);
    assert.equal(options.killSignal, "SIGKILL");
    assert.deepEqual(args, ["private argument"]);
    return { stdout: "private output", stderr: "private diagnostic", ...result };
  });
  assert.throws(() => install({ status: 17 }), { message: "Consumer install failed (exit 17)." });
  assert.throws(() => install({ status: null, error: { code: "ETIMEDOUT" } }), { message: "Consumer install timed out." });
  assert.throws(() => install({ status: null, signal: "SIGTERM" }), { message: "Consumer install did not complete." });
  assert.equal(install({ status: 0, stdout: "1.0.0-rc.1\n" }), "1.0.0-rc.1");
});

test("consumer audit checks the isolated production graph before accepting the install", () => {
  const calls = [];
  const spawn = (command, args, options) => {
    assert.equal(command, process.execPath);
    assert.equal(options.cwd, "consumer");
    assert.equal(options.timeout, 60_000);
    assert.equal(options.killSignal, "SIGKILL");
    calls.push(args);
    return { status: 0, stdout: args[1] === "config" ? "false\n" : JSON.stringify({
      auditReportVersion: 2, metadata: { dependencies: { prod: 45 }, vulnerabilities: { total: 0, high: 0, critical: 0 } },
    }) };
  };
  auditConsumer("npm-cli.js", "consumer", spawn);
  assert.deepEqual(calls, [
    ["npm-cli.js", "config", "get", "offline"],
    ["npm-cli.js", "audit", "--omit=dev", "--audit-level=high", "--json"],
  ]);
  const args = consumerInstallArgs(["example.tgz"]);
  assert.ok(args.includes("--ignore-scripts") && args.includes("--package-lock-only"));
});

test("consumer audit rejects offline mode, missing coverage and failed or unsafe reports without leaking output", () => {
  const report = (high, critical, prod = 45) => JSON.stringify({
    auditReportVersion: 2, metadata: { vulnerabilities: { high, critical, total: Number(high) + Number(critical) }, dependencies: { prod } },
  });
  for (const [offline, status, stdout, error] of [
    ["true", 0, report(0, 0), /online npm registry/],
    ["false", 0, "not JSON", /no readable report/],
    ["false", 0, "{}", /incomplete/],
    ["false", 0, report(0, 0, 0), /incomplete/],
    ["false", 0, report("0", 0), /incomplete/],
    ["false", 0, report(-1, 0), /incomplete/],
    ["false", 0, report(0, -1), /incomplete/],
    ["false", 0, JSON.stringify({ ...JSON.parse(report(0, 0)), error: "private diagnostic" }), /incomplete/],
    ["false", null, report(0, 0), /did not complete/],
    ["false", 1, report(0, 0), /audit failed/],
    ["false", 0, report(1, 0), /1 high/],
    ["false", 0, report(0, 2), /2 critical/],
    ["false", 0, JSON.stringify({ auditReportVersion: 2, metadata: {
      vulnerabilities: { high: 0, critical: 0, total: 1 }, dependencies: { prod: 45 },
    } }), /1 total/],
  ]) {
    const spawn = (_, args) => args[1] === "config" ? { status: 0, stdout: offline } :
      { status, stdout, stderr: "private diagnostic" };
    assert.throws(() => auditConsumer("npm-cli.js", "consumer", spawn),
      (err) => error.test(err.message) && !err.message.includes("private diagnostic"));
  }
});

test("consumer audit stops if the offline check fails or the registry times out", () => {
  const failed = () => ({ status: 1, stdout: "false", stderr: "private diagnostic" });
  assert.throws(() => auditConsumer("npm", "consumer", failed), /online npm registry/);
  const timeout = (_, args) => args[1] === "config" ? { status: 0, stdout: "false" } :
    { status: null, error: { code: "ETIMEDOUT" }, stderr: "private diagnostic" };
  assert.throws(() => auditConsumer("npm", "consumer", timeout), { message: "Consumer audit timed out." });
});

test("release inputs retain LF bytes when Git converts other text to CRLF", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reseed-checkout-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (...args) => promisify(execFile)("git", ["-c", "core.autocrlf=true", ...args], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1", GIT_ATTR_NOSYSTEM: "1" },
  });
  await git("init", "--quiet");
  await writeFile(join(root, ".gitattributes"), await readFile(new URL("../.gitattributes", import.meta.url)));
  const inputs = ["LICENSE", "package-lock.json", ...WORKSPACES.flatMap(({ path, readme }) => [
    path + "/src/index.ts", path + "/src/nested/helper.ts", "release/readmes/" + readme + ".md",
  ])];
  for (const file of [...inputs, "unrelated.txt"]) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), "one\ntwo\n");
  }
  await git("add", ".");
  await git("checkout-index", "--all", "--prefix=replay/");
  const replay = (file) => readFile(join(root, "replay", file), "utf8");
  assert.equal(await replay("unrelated.txt"), "one\r\ntwo\r\n");
  for (const file of inputs) assert.equal(await replay(file), "one\ntwo\n", file);
});

test("consumer verification refreshes cached metadata and still rejects missing versions", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "reseed-registry-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const name = "reseed-metadata-fixture";
  const versions = {};
  const server = createServer((req, res) => {
    if (req.url !== "/" + name) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json", "cache-control": "public, max-age=3600", vary: "Accept" });
    res.end(JSON.stringify({ name, versions, "dist-tags": { latest: Object.keys(versions).at(-1) } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const registry = "http://127.0.0.1:" + server.address().port;
  const npm = process.env.npm_execpath;
  const command = npm ? process.execPath : "npm";
  const run = async (args) => {
    const cwd = await mkdtemp(join(root, "consumer-"));
    await writeFile(join(cwd, "package.json"), '{"name":"consumer","private":true}');
    return promisify(execFile)(command, [
      ...(npm ? [npm] : []), ...args, "--registry=" + registry, "--cache=" + join(root, "cache"), "--fetch-retries=0",
    ], { cwd, timeout: 15_000, env: { PATH: process.env.PATH, HOME: root, npm_config_prefer_offline: "true" } });
  };
  const install = (version) => run([...consumerInstallArgs([name + "@" + version]), "--package-lock-only"]);
  // Warm both npm metadata formats, then make a new exact version available on loopback only.
  versions["1.0.0"] = { name, version: "1.0.0", dist: { tarball: registry + "/old.tgz" } };
  await install("1.0.0");
  await run(["view", name, "version"]);
  versions["1.0.1"] = { name, version: "1.0.1", dist: { tarball: registry + "/new.tgz" } };
  await install("1.0.1");
  await assert.rejects(install("2.0.0"), (error) => /\bETARGET\b/.test(error.stderr));
});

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
