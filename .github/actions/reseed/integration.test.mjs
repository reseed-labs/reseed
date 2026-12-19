import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveWorkspaceManifest, runValidation } from "./run.mjs";
import { assertSafeTestnetPlan } from "./testnet.mjs";

test("workspace paths stay within the checkout", async () => {
  const root = await mkdtemp(join(tmpdir(), "reseed-action-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    await writeFile(join(workspace, "manifest.json"), "{}");
    await writeFile(join(root, "outside.json"), "{}");
    await symlink(join(root, "outside.json"), join(workspace, "link.json"));
    assert.equal(await resolveWorkspaceManifest(workspace, "manifest.json"), await realpath(join(workspace, "manifest.json")));
    for (const path of ["../outside.json", "link.json", join(root, "outside.json"), "."]) {
      await assert.rejects(resolveWorkspaceManifest(workspace, path));
    }
    assert.throws(() => runValidation({ manifest: "x", command: "apply", cliPath: "unused" }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("testnet execution permits only the declared fixture scope", () => {
  const exported = { manifest: { network: "testnet", seed: { mode: "env", envVar: "RESEED_TEST_SEED", testOnly: true },
    accounts: [{ alias: "alice", funding: { method: "friendbot" } }] } };
  const plan = { network: "testnet", steps: [{ kind: "account" }, { kind: "trustline" }] };
  assert.doesNotThrow(() => assertSafeTestnetPlan(exported, plan));
  assert.throws(() => assertSafeTestnetPlan(exported, { ...plan, steps: [{ kind: "payment" }] }));
  assert.throws(() => assertSafeTestnetPlan({ ...exported, manifest: { ...exported.manifest, network: "quickstart" } }, plan));
  assert.throws(() => assertSafeTestnetPlan({ ...exported, manifest: { ...exported.manifest,
    accounts: [{ funding: { method: "createAccount" } }] } }, plan));
});

test("candidate preparation verifies contracts before packaging and security evidence before upload", async () => {
  const { readFile } = await import("node:fs/promises");
  const workflow = await readFile(new URL("../../workflows/prepare-release.yml", import.meta.url), "utf8");
  const commands = ["Require the reviewed main revision", "uses: actions/checkout@", "npm ci", "npm audit --audit-level=high", "npm run release:check", "npm run release:pack",
    "npm run security:verify -- --release artifacts/packages", ".sourceRevision == $sha", "uses: actions/upload-artifact@"];
  let previous = -1;
  for (const command of commands) {
    const current = workflow.indexOf(command);
    assert.ok(current > previous, `Missing or out of order: ${command}`);
    previous = current;
  }
  assert.doesNotMatch(workflow, /npm (stage )?publish|contents: write|id-token: write/);
  assert.match(workflow, /needs: prepare/);
  assert.match(workflow, /node: \["22.12.0", "24", "26"\]/);
  assert.match(workflow, /npm install --ignore-scripts/);
  assert.match(workflow, /\.workingTreeClean == true/);
  const pkg = JSON.parse(await readFile(new URL("../../../package.json", import.meta.url), "utf8"));
  for (const gate of ["npm run check", "npm run validate:examples", "node scripts/check-docs-drift.mjs",
    "npm run release:test", "npm run release:api", "npm run release:contract", "npm run release:contract:test",
    "npm run release:verify", "npm run security:test"]) {
    assert.ok(pkg.scripts["release:check"].split(" && ").includes(gate), `Candidate gate missing: ${gate}`);
  }
});

test("preparation fails before checkout for an unreviewed source", async () => {
  const { readFile } = await import("node:fs/promises");
  const { spawnSync: runShell } = await import("node:child_process");
  const workflow = await readFile(new URL("../../workflows/prepare-release.yml", import.meta.url), "utf8");
  const guard = /run: \|\n([\s\S]+?)\n {6}- uses: actions\/checkout@/.exec(workflow)?.[1];
  assert.ok(guard);
  const sha = "a".repeat(40);
  const check = (env) => runShell("bash", ["-c", guard], {
    env: { PATH: process.env.PATH, GITHUB_SHA: sha, APPROVED: sha, GITHUB_REF: "refs/heads/main",
      GITHUB_REF_PROTECTED: "true", ...env },
  }).status;
  assert.equal(check({}), 0);
  for (const change of [{ GITHUB_REF: "refs/heads/topic" }, { GITHUB_REF_PROTECTED: "false" },
    { APPROVED: "" }, { APPROVED: "b".repeat(40) }, { APPROVED: "main", GITHUB_SHA: "main" }]) {
    assert.notEqual(check(change), 0);
  }
});
