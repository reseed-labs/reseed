import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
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

test("hosted Testnet cannot target a missing or unprotected caller environment", () => {
  const workflow = readFileSync(new URL("../../workflows/reseed-testnet.yml", import.meta.url), "utf8");
  const [preflight, apply] = workflow.split("\n  apply:\n");
  assert.match(preflight, /preflight:\s+if: inputs.execute/);
  assert.match(preflight, /set -euo pipefail/);
  assert.match(preflight, /gh api "repos\/\$CALLER\/environments\/reseed-testnet"/);
  assert.doesNotMatch(preflight.split("jobs:")[1], /checkout@|secrets\.|environment:/);
  assert.match(apply, /^ {4}needs: preflight\s+if: inputs.execute/);
  assert.match(apply, /environment: reseed-testnet/);
  const predicate = /jq -e '([^']+)' > \/dev\/null/.exec(preflight)?.[1];
  assert.ok(predicate);
  const rule = { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { id: 17 } }] };
  const approved = { name: "reseed-testnet", protection_rules: [rule],
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } };
  // Exercise the exact hosted predicate with synthetic API responses.
  const check = (value) => spawnSync("jq", ["-e", predicate], { input: JSON.stringify(value) }).status;
  assert.equal(check(approved), 0);
  assert.equal(check({ ...approved, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ ...rule, reviewers: [{ type: "Team", reviewer: { id: 9 } }] }] }), 0);
  for (const invalid of [null, {}, { message: "Not Found" }, { ...approved, name: "other" },
    { ...approved, deployment_branch_policy: null },
    { ...approved, deployment_branch_policy: { protected_branches: false, custom_branch_policies: false } },
    { ...approved, protection_rules: [] }, { ...approved, protection_rules: [{ type: "wait_timer" }] },
    { ...approved, protection_rules: [{ ...rule, reviewers: [] }] },
    { ...approved, protection_rules: [{ ...rule, reviewers: [{ type: "User" }] }] }]) {
    assert.notEqual(check(invalid), 0);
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
