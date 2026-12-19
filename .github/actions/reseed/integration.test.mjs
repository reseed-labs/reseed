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
  const commands = ["npm ci", "npm audit --audit-level=high", "npm run release:check", "npm run release:pack",
    "npm run security:verify -- --release artifacts/packages", "uses: actions/upload-artifact@"];
  let previous = -1;
  for (const command of commands) {
    const current = workflow.indexOf(command);
    assert.ok(current > previous, `Missing or out of order: ${command}`);
    previous = current;
  }
  assert.doesNotMatch(workflow, /npm publish|contents: write|id-token: write/);
  const pkg = JSON.parse(await readFile(new URL("../../../package.json", import.meta.url), "utf8"));
  for (const gate of ["npm run check", "npm run validate:examples", "node scripts/check-docs-drift.mjs",
    "npm run release:test", "npm run release:api", "npm run release:contract", "npm run release:contract:test",
    "npm run release:verify", "npm run security:test"]) {
    assert.ok(pkg.scripts["release:check"].split(" && ").includes(gate), `Candidate gate missing: ${gate}`);
  }
});
