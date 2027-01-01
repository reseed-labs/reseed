import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "./npm-stage.test.mjs";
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
  assert.match(apply, /^ {4}needs: preflight\s+if: inputs\.execute && github\.run_attempt == '1'$/m);
  assert.match(apply, /environment: reseed-testnet/);
  const predicate = /jq -e '([^']+)' > \/dev\/null/.exec(preflight)?.[1];
  assert.ok(predicate);
  const rule = { type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { id: 17 } }] };
  const approved = { name: "reseed-testnet", can_admins_bypass: false, protection_rules: [rule],
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } };
  // Exercise the exact hosted predicate with synthetic API responses.
  const check = (value) => spawnSync("jq", ["-e", predicate], { input: JSON.stringify(value) }).status;
  assert.equal(check(approved), 0);
  assert.equal(check({ ...approved, deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
    protection_rules: [{ ...rule, reviewers: [{ type: "Team", reviewer: { id: 9 } }] }] }), 0);
  for (const invalid of [null, {}, { message: "Not Found" }, { ...approved, name: "other" },
    { ...approved, can_admins_bypass: true }, { ...approved, can_admins_bypass: undefined },
    { ...approved, deployment_branch_policy: null },
    { ...approved, deployment_branch_policy: { protected_branches: false, custom_branch_policies: false } },
    { ...approved, protection_rules: [{ ...rule, prevent_self_review: false }] },
    { ...approved, protection_rules: [{ ...rule, prevent_self_review: undefined }] },
    { ...approved, protection_rules: [] }, { ...approved, protection_rules: [{ type: "wait_timer" }] },
    { ...approved, protection_rules: [{ ...rule, reviewers: [] }] },
    { ...approved, protection_rules: [{ ...rule, reviewers: [{ type: "User" }] }] }]) {
    assert.notEqual(check(invalid), 0);
  }
});

test("Testnet evidence may come only from the same completed manual workflow", () => {
  const source = readFileSync(new URL("../../workflows/reseed-testnet.yml", import.meta.url), "utf8");
  const body = /run: \|\n([\s\S]+?)\n {2}apply:/.exec(source)?.[1];
  assert.ok(body);
  const rule = { type: "required_reviewers", prevent_self_review: true,
    reviewers: [{ type: "User", reviewer: { id: 17 } }] };
  const environment = { name: "reseed-testnet", can_admins_bypass: false, protection_rules: [rule],
    deployment_branch_policy: { protected_branches: true, custom_branch_policies: false } };
  const repo = { full_name: "owner/example" };
  const prior = { workflow_id: 42, event: "workflow_dispatch", status: "completed",
    repository: repo, head_repository: repo, head_branch: "main" };
  // Run the checked-in shell and jq with an offline substitute for the three API reads.
  const mock = [
    "gh() {", 'case "$2" in',
    '*/actions/runs/10) echo 42 ;;',
    '*/actions/runs/9) echo "$PRIOR" ;;',
    '*/environments/reseed-testnet) echo "$PROTECTION" ;;',
    '*) return 2 ;;', "esac", "}",
  ].join("\n");
  const check = (overrides = {}, previous = prior) => spawnSync("bash", ["-c", mock + "\n" + body], {
    env: { PATH: process.env.PATH, CALLER: repo.full_name, DEFAULT_BRANCH: "main", GITHUB_RUN_ID: "10",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_REF_PROTECTED: "true",
      GITHUB_REF: "refs/heads/main", RESEED_REF: "a".repeat(40), RUN_ID: "9", INITIALIZE: "false",
      PRIOR: JSON.stringify(previous), PROTECTION: JSON.stringify(environment), ...overrides },
  }).status;
  assert.equal(check(), 0);
  assert.equal(check({ INITIALIZE: "true", RUN_ID: "" }), 0);
  for (const override of [{ GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_REF: "refs/heads/feature" }, { RESEED_REF: "main" },
    { INITIALIZE: "true" }, { RUN_ID: "" }, { RUN_ID: "10" }, { RUN_ID: "0" }, { RUN_ID: "bad" },
    { PROTECTION: "{}" }]) assert.notEqual(check(override), 0, JSON.stringify(override));
  for (const invalid of [{ event: "pull_request" }, { status: "in_progress" }, { workflow_id: 43 },
    { head_branch: "other" }, { repository: {} }, { head_repository: {} }]) {
    assert.notEqual(check({}, { ...prior, ...invalid }), 0);
  }
});

test("smoke workflow defaults to validation with no automatic public trigger", () => {
  const caller = readFileSync(new URL("../../workflows/testnet-smoke.yml", import.meta.url), "utf8");
  assert.match(caller, /on:\n {2}workflow_dispatch:/);
  assert.doesNotMatch(caller, /pull_request|push:|schedule:|secrets: inherit/);
  assert.match(caller, /default: validate/);
  assert.match(caller, /needs: validate\s+if: inputs.mode == 'initialize' \|\| inputs.mode == 'resume'/);
  assert.match(caller, /reseed-ref: \$\{\{ github.sha \}\}/);
  assert.match(caller, /"\$EXPECTED" == "\$GITHUB_SHA"/);
  const fixture = JSON.parse(readFileSync(new URL("../../../examples/tutorials/hosted-testnet.json", import.meta.url), "utf8"));
  assertSafeTestnetPlan({ manifest: fixture }, { network: "testnet", steps: [{ kind: "account" }, { kind: "dataEntry" }] });
  assert.deepEqual(Object.keys(fixture), ["version", "network", "seed", "accounts", "dataEntries"]);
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

test("main CI does not persist checkout credentials", () => {
  const workflow = readFileSync(new URL("../../workflows/ci.yml", import.meta.url), "utf8");
  assert.match(workflow, /uses: actions\/checkout@[^\n]+\n\s+with:\n\s+persist-credentials: false/);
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

test("each preparation consumer audits its own install before CLI execution and keeps diagnostics private", async (t) => {
  const workflow = readFileSync(new URL("../../workflows/prepare-release.yml", import.meta.url), "utf8");
  const step = workflow.split("      - name: Install and audit the actual archives before running the CLI")[1];
  assert.match(step, /timeout-minutes: 8/);
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}\n\s+path: reviewed-source\n\s+persist-credentials: false/);
  assert.match(workflow, /npm audit --omit=dev --audit-level=info\n\s+- run: npm run release:check/);
  const script = step.split("run: |\n")[1].replace(/^ {10}/gm, "");
  const root = await mkdtemp(join(tmpdir(), "reseed-consumer-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packages = join(root, "candidate/packages");
  await mkdir(packages, { recursive: true });
  await writeFile(join(packages, "release-manifest.json"), '{"version":"test"}');
  const source = fileURLToPath(new URL("../../../", import.meta.url));
  await symlink(source, join(root, "reviewed-source"), "dir");
  const stage = JSON.parse(readFileSync(join(source, "release/stellar-sdk-stage-lock.json"), "utf8"));
  const sdk = JSON.parse(readFileSync(join(source, "release/stellar-sdk.json"), "utf8"));
  const owner = "node_modules/@reseed-labs/stellar";
  const cleanLock = { lockfileVersion: 3, packages: { "": {},
    [owner]: { dependencies: { [sdk.name]: sdk.version } },
    "node_modules/@reseed-labs/core": {}, "node_modules/@reseed-labs/cli": {},
  } };
  for (const [path, entry] of Object.entries(stage.packages)) {
    if (path) cleanLock.packages[`${owner}/${path}`] = { version: entry.version, inBundle: true };
  }
  const productionCount = Object.keys(cleanLock.packages).length - 1;
  // Stub npm and the installed CLI. Only jq, Bash and local filesystem tools run.
  await writeFile(join(root, "npm"), `#!/bin/bash
set -eu
echo "private diagnostic" >&2
case "$1" in
  install)
    [[ "$*" == "install --ignore-scripts --package-lock-only --omit=dev --no-prefer-offline --prefer-online --no-audit --no-fund "* ]] || exit 2
    [[ "$CASE" != install-failure ]] || exit 1
    echo resolve >> "$TRACE"
    printf '%s\\n' "$LOCK" > package-lock.json ;;
  ci)
    [[ "$*" == "ci --omit=dev --ignore-scripts --no-audit --no-fund" && -f package-lock.json ]] || exit 2
    echo install >> "$TRACE"
    [[ "$CASE" != ci-failure ]] || exit 1
    mkdir -p node_modules/.bin
    printf '%s\\n' '#!/bin/bash' 'echo "CLI $1" >> "$TRACE"' 'echo test' > node_modules/.bin/reseed
    chmod +x node_modules/.bin/reseed ;;
  config)
    [[ "$*" == "config get offline" ]] || exit 2
    if [[ "$CASE" == config-failure ]]; then echo "private diagnostic"; exit 1; fi
    if [[ "$CASE" == offline ]]; then echo true; else echo false; fi ;;
  audit)
    [[ "$*" == "audit --omit=dev --audit-level=high --json" && -f package-lock.json ]] || exit 2
    echo audit >> "$TRACE"
    echo "$REPORT"
    [[ "$CASE" != audit-failure ]] ;;
  *) exit 2 ;;
esac`, { mode: 0o700 });
  const report = (high = 0, critical = 0, prod = productionCount, total = high + critical) => JSON.stringify({ auditReportVersion: 2,
    metadata: { dependencies: { prod, total: productionCount, dev: 0 }, vulnerabilities: { high, critical, total } } });
  for (const [name, data] of [
    ["clean", report()], ["root-counted", report(0, 0, productionCount + 1)], ["offline", report()], ["install-failure", report()], ["audit-failure", report()],
    ["high", report(1)], ["critical", report(0, 1)], ["moderate", report(0, 0, productionCount, 1)],
    ["axios", report()], ["wrong-sdk", report()], ["missing-bundle", report()], ["ci-failure", report()], ["short", report(0, 0, productionCount - 1)], ["extra", report(0, 0, productionCount + 2)], ["malformed", "private diagnostic"],
    ["empty", ""], ["multiple", report() + "\n" + report()], ["incomplete", "{}"],
    ["config-failure", report()], ["invalid-count", report(0, 0, 3.5)],
    ["error", JSON.stringify({ ...JSON.parse(report()), error: "private diagnostic" })],
  ]) {
    const bundlePath = `${owner}/node_modules/${sdk.name}`;
    const { [bundlePath]: sdkEntry, ...otherPackages } = cleanLock.packages;
    const packages = name === "missing-bundle" ? otherPackages : {
      ...otherPackages,
      [bundlePath]: name === "wrong-sdk" ? { ...sdkEntry, version: "0.0.0-reseed-fetch.1" } : sdkEntry,
    };
    if (name === "axios") packages["node_modules/axios"] = {};
    const lock = { ...cleanLock, packages };
    const trace = join(root, name);
    await writeFile(trace, "");
    const result = spawnSync("bash", ["-c", script], { cwd: root, encoding: "utf8", timeout: 10_000,
      env: { PATH: root + ":" + process.env.PATH, TMPDIR: root, GITHUB_WORKSPACE: root, TRACE: trace, CASE: name, REPORT: data, LOCK: JSON.stringify(lock) } });
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, /private diagnostic/);
    if (name === "config-failure") {
      assert.equal(result.status, 1);
      assert.equal(result.stderr.trim(), "Consumer npm configuration check failed.");
    }
    assert.equal(result.status === 0, ["clean", "root-counted"].includes(name), name);
    const expected = ["clean", "root-counted"].includes(name) ? "resolve\naudit\ninstall\nCLI --version\nCLI --help\nCLI validate\nCLI plan\n" :
      name === "ci-failure" ? "resolve\naudit\ninstall\n" : name === "install-failure" ? "" :
        ["offline", "config-failure", "axios", "wrong-sdk", "missing-bundle"].includes(name) ? "resolve\n" : "resolve\naudit\n";
    assert.equal(readFileSync(trace, "utf8"), expected, name);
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

const provenanceSha = "a".repeat(40);
const approvalRule = {
  type: "required_reviewers", prevent_self_review: true,
  reviewers: [{ type: "User", reviewer: { id: 42 } }],
};
const protectedEnvironment = {
  name: "reseed-provenance", can_admins_bypass: false,
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  protection_rules: [approvalRule],
};
const mainBranch = { type: "branch", name: "main" };

// Exercise the workflow's actual pre-checkout shell with only synthetic API responses.
function provenancePreflight(overrides = {}) {
  const workflow = readFileSync(new URL("../../workflows/attest-candidate.yml", import.meta.url), "utf8");
  const guard = /run: \|\n([\s\S]+?)\n {6}- uses: actions\/checkout@/.exec(workflow)?.[1];
  assert.ok(guard);
  const mock = [
    "gh() {",
    '  [[ "$1" == api ]] || return 1',
    '  case "$2" in',
    '    repos/reseed-labs/reseed/environments/reseed-provenance) echo "$ENV_JSON" ;;',
    '    repos/reseed-labs/reseed/environments/reseed-provenance/deployment-branch-policies) echo "$RULES_JSON" ;;',
    '    *) return 1 ;;',
    '  esac',
    '}',
  ].join("\n");
  const result = spawnSync("bash", ["-c", mock + "\n" + guard], {
    env: { PATH: process.env.PATH, GITHUB_REPOSITORY: "reseed-labs/reseed", GITHUB_REF: "refs/heads/main",
      GITHUB_WORKFLOW_REF: "reseed-labs/reseed/.github/workflows/attest-candidate.yml@refs/heads/main",
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_RUN_ATTEMPT: "1", GITHUB_REF_PROTECTED: "true",
      GITHUB_ACTOR_ID: "7", APPROVED: provenanceSha, GITHUB_SHA: provenanceSha, GITHUB_WORKFLOW_SHA: provenanceSha,
      ENV_JSON: JSON.stringify(protectedEnvironment),
      RULES_JSON: JSON.stringify({ total_count: 1, branch_policies: [mainBranch] }), ...overrides },
  });
  assert.ifError(result.error);
  return result.status;
}

test("provenance requires a fresh protected main dispatch at the reviewed workflow revision", () => {
  assert.equal(provenancePreflight(), 0);
  for (const change of [
    { GITHUB_REPOSITORY: "other/reseed" }, { GITHUB_REF: "refs/tags/main" }, { GITHUB_REF_PROTECTED: "false" },
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_RUN_ATTEMPT: "2" }, { GITHUB_WORKFLOW_SHA: "b".repeat(40) },
    { GITHUB_WORKFLOW_REF: "other/reseed/.github/workflows/attest-candidate.yml@refs/heads/main" },
    { APPROVED: "b".repeat(40) }, { APPROVED: "main", GITHUB_SHA: "main", GITHUB_WORKFLOW_SHA: "main" },
  ]) assert.notEqual(provenancePreflight(change), 0, JSON.stringify(change));
});

test("provenance refuses bypass, missing protection and an initiator-only reviewer list", () => {
  const check = (env) => provenancePreflight({ ENV_JSON: JSON.stringify({ ...protectedEnvironment, ...env }) });
  const withRule = (change) => check({ protection_rules: [{ ...approvalRule, ...change }] });
  assert.equal(withRule({ reviewers: [{ type: "Team", reviewer: { id: 12 } }] }), 0);
  for (const change of [
    { name: "other" }, { can_admins_bypass: true }, { can_admins_bypass: undefined },
    { deployment_branch_policy: null }, { deployment_branch_policy: { protected_branches: true } },
    { protection_rules: [] }, { protection_rules: [approvalRule, approvalRule] },
  ]) assert.notEqual(check(change), 0, JSON.stringify(change));
  for (const change of [
    { prevent_self_review: false }, { reviewers: [] }, { reviewers: [{}] },
    { reviewers: [{ type: "User", reviewer: { id: 7 } }] },
    { reviewers: [{ type: "Team", reviewer: { id: 0 } }] },
  ]) assert.notEqual(withRule(change), 0, JSON.stringify(change));
  for (const value of ["", "null", "{"]) assert.notEqual(provenancePreflight({ ENV_JSON: value }), 0);
});

test("provenance requires exactly one deployment rule for the literal main branch", () => {
  for (const rules of [
    [], [mainBranch, { type: "tag", name: "release" }], [{ type: "tag", name: "main" }],
    [{ name: "main" }], [{ type: "branch", name: "main*" }], [{ type: "branch", name: "topic" }],
  ]) {
    const RULES_JSON = JSON.stringify({ total_count: rules.length, branch_policies: rules });
    assert.notEqual(provenancePreflight({ RULES_JSON }), 0, RULES_JSON);
  }
  for (const value of ["", "null", "{", JSON.stringify({ total_count: 2, branch_policies: [mainBranch] })]) {
    assert.notEqual(provenancePreflight({ RULES_JSON: value }), 0);
  }
});

test("provenance fails closed on ambiguous environment or branch responses", () => {
  const env = JSON.stringify(protectedEnvironment);
  const policies = JSON.stringify({ total_count: 1, branch_policies: [mainBranch] });
  assert.notEqual(provenancePreflight({ ENV_JSON: `{}\n${env}` }), 0);
  assert.notEqual(provenancePreflight({ RULES_JSON: `{}\n${policies}` }), 0);
});
