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
