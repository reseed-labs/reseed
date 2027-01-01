import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const template = readFileSync(new URL("../../workflows/npm-stage.yml", import.meta.url), "utf8");
const [review, stage] = template.split("\n  stage:\n");
const sha = "a".repeat(40);
const repo = "reseed-labs/reseed";
const version = "1.0.0-rc.1";
const zipDigest = "sha256:" + "d".repeat(64);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("npm staging is manual and only the protected, checkout-free job can request OIDC", () => {
  assert.match(template, /on:\n {2}workflow_dispatch:/);
  assert.doesNotMatch(template, /\n {2}(push|pull_request|schedule|workflow_call):/);
  assert.equal(template.match(/id-token: write/g)?.length, 1);
  assert.doesNotMatch(review, /id-token: write|npm stage/);
  const verification = review.split("      - name: Require the authorized RC manifest")[1];
  assert.ok(verification.includes("PRODUCER: ${{ inputs.signed-run }}"));
  assert.match(verification, /npm run security:review .* "\$GITHUB_SHA" --signed "\$PRODUCER"/);
  assert.match(review, /artifact-ids: \$\{\{ steps.source.outputs.artifact-id \}\}/);
  assert.match(stage, /artifact-ids: \$\{\{ needs.review.outputs.artifact-id \}\}/);
  assert.equal(template.match(/digest-mismatch: error/g)?.length, 2);
  assert.match(stage, /needs: review[\s\S]*?if: github\.run_attempt == '1' && needs.review.outputs.artifact-id != ''/);
  assert.match(stage, /environment: reseed-npm/);
  assert.match(stage, /id-token: write/);
  assert.doesNotMatch(stage, /checkout@|npm (ci|run|install)|cache: true/);
  assert.doesNotMatch(template, /npm publish|npm stage approve|npm dist-tag|contents: write/);
  assert.match(template, /first-publication:[\s\S]*?type: boolean\s+default: false/);
  const [checks, staging] = stage.split("      - name: Stage the verified RC for separate npm approval");
  assert.doesNotMatch(review + checks, /secrets\.|NODE_AUTH_TOKEN/);
  assert.match(staging, /inputs\.first-publication && secrets\.NPM_STAGE_BOOTSTRAP_TOKEN \|\| ''/);
  assert.equal(template.match(/secrets\./g)?.length, 1);
  assert.equal(template.match(/npm stage publish/g)?.length, 1);
  assert.match(staging, /npm stage publish "\.\/\$FILE" --userconfig "\$config" --ignore-scripts/);
  assert.match(staging, /--registry=https:\/\/registry.npmjs.org\/ --access public --provenance --tag rc --json/);
});

const run = { id: 15, event: "workflow_dispatch", path: ".github/workflows/attest-candidate.yml",
  status: "completed", conclusion: "success", head_sha: sha, head_branch: "main", run_attempt: 1,
  head_repository: { full_name: repo } };
const archive = { id: 23, name: "reviewed-candidate", expired: false, digest: zipDigest,
  workflow_run: { id: 15, head_sha: sha, head_branch: "main" } };
const rule = { type: "required_reviewers", prevent_self_review: true, reviewers: [{ type: "User", reviewer: { id: 7 } }] };
const deployment = { name: "reseed-npm", can_admins_bypass: false, protection_rules: [rule],
  deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };

// Execute only the validation shells with a minimal environment and synthetic API replies.
function check(shell, overrides, cwd) {
  const result = spawnSync("bash", ["-c", shell], {
    cwd, encoding: "utf8", timeout: 10000,
    env: { PATH: process.env.PATH, GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: sha, ...overrides },
  });
  assert.ifError(result.error);
  return result.status === 0 ? result.stdout.trim() : null;
}

function preflight(changes = {}) {
  const code = review.split("run: |\n")[1].split("\n      - uses:")[0];
  assert.doesNotMatch(code, /npm |curl |checkout@/);
  const directory = mkdtempSync(join(tmpdir(), "reseed-stage-source-"));
  try {
    return check(`gh() {
      [[ "$1" == api ]] || return 1
      case "$2" in
        repos/reseed-labs/reseed/environments/reseed-npm) echo "$ENV_META" ;;
        repos/reseed-labs/reseed/environments/reseed-npm/deployment-branch-policies) echo "$POLICY" ;;
        repos/reseed-labs/reseed/actions/runs/15) echo "$RUN_META" ;;
        repos/reseed-labs/reseed/actions/runs/15/artifacts) echo "$ARTIFACTS" ;;
        *) return 1 ;;
      esac
    }\n` + code + '\ncat "$GITHUB_OUTPUT"', {
      GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_WORKFLOW_REF: repo + "/.github/workflows/npm-stage.yml@refs/heads/main",
      GITHUB_WORKFLOW_SHA: sha, GITHUB_REPOSITORY: repo, GITHUB_REF: "refs/heads/main", GITHUB_REF_PROTECTED: "true",
      GITHUB_ACTOR_ID: "1", APPROVED: sha, PRODUCER: "15", MANIFEST: "b".repeat(64), GITHUB_OUTPUT: "output",
      ARTIFACT: "23", ARTIFACT_DIGEST: zipDigest, ARCHIVE: "c".repeat(64),
      ENV_META: JSON.stringify(deployment), RUN_META: JSON.stringify(run),
      ARTIFACTS: JSON.stringify({ total_count: 1, artifacts: [archive] }),
      POLICY: JSON.stringify({ total_count: 1, branch_policies: [{ type: "branch", name: "main" }] }), ...changes,
    }, directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test("npm preflight rejects retries, bypass, self-review, broad branch policies and substituted runs", () => {
  assert.equal(preflight(), "artifact-id=23");
  for (const change of [
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_REF_PROTECTED: "false" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_WORKFLOW_SHA: "f".repeat(40) }, { GITHUB_WORKFLOW_REF: "other" }, { GITHUB_ACTOR_ID: "7" },
    { PRODUCER: "15/other" }, { APPROVED: "main" }, { MANIFEST: "invalid" },
    { ARTIFACT: "24" }, { ARTIFACT_DIGEST: "sha256:" + "e".repeat(64) }, { ARCHIVE: "invalid" },
    { ENV_META: JSON.stringify({ ...deployment, can_admins_bypass: true }) },
    { ENV_META: JSON.stringify({ ...deployment, protection_rules: [{ ...rule, prevent_self_review: false }] }) },
    { ENV_META: JSON.stringify({ ...deployment, protection_rules: [{ ...rule,
      reviewers: [...rule.reviewers, { type: "User", reviewer: { id: 8 } }] }] }) },
    { POLICY: JSON.stringify({ total_count: 1, branch_policies: [{ type: "branch", name: "*" }] }) },
    ...[{ run_attempt: 2 }, { conclusion: "failure" }, { head_sha: "wrong" }, { head_branch: "topic" },
      { path: ".github/workflows/prepare-release.yml" }].map((item) => ({ RUN_META: JSON.stringify({ ...run, ...item }) })),
    ...[{ id: "bad" }, { name: "other" }, { expired: true }, { workflow_run: { id: 2, head_sha: sha, head_branch: "main" } }]
      .map((item) => ({ ARTIFACTS: JSON.stringify({ total_count: 1, artifacts: [{ ...archive, ...item }] }) })),
  ]) assert.equal(preflight(change), null, JSON.stringify(change));
});

test("a changed main after approval blocks staging", () => {
  const code = stage.split("run: |\n")[1].split("\n      - id: select")[0];
  const checkHead = (head) => check(`gh() {
    [[ "$1" == api && "$2" == repos/reseed-labs/reseed/commits/main ]] || return 1
    echo "$HEAD_JSON"
  }\n` + code, { GITHUB_REPOSITORY: repo, HEAD_JSON: JSON.stringify({ sha: head }) });
  assert.equal(checkHead(sha), "");
  assert.equal(checkHead("f".repeat(40)), null);
  assert.equal(checkHead(undefined), null);
});

test("only the authorized credential path can stage the approved RC and return a stage ID", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "reseed-stage-auth-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "candidate", "packages");
  await mkdir(path, { recursive: true });
  const filename = `reseed-labs-stellar-${version}.tgz`;
  const bytes = "inert archive fixture";
  await writeFile(join(path, filename), bytes);
  const shell = stage.split("      - name: Stage the verified RC for separate npm approval")[1].split("run: |\n")[1];
  const output = JSON.stringify({ "@reseed-labs/stellar": { name: "@reseed-labs/stellar", version, stageId: "stage-123" } });
  const mock = [
    "npm() {",
    '  if [[ "$*" == --version ]]; then echo 11.17.0; return; fi',
    '  [[ "$1 $2 $3 $4" == "stage publish ./$FILE --userconfig" ]] || return 2',
    '  [[ "$*" == *"--provenance --tag rc --json --fetch-retries=0 --logs-max=0" ]] || return 2',
    '  if [[ "$FIRST_PUBLICATION" == true ]]; then',
    '    grep -Fxq \'//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\' "$5" || return 2',
    '  else',
    '    [[ ! -s "$5" ]] || return 2',
    '  fi',
    '  echo "$RESPONSE"',
    '  [[ "$RESULT" == success ]]',
    '}',
  ].join("\n");
  const attempt = (overrides = {}) => check(mock + "\n" + shell, {
    FILE: filename, PACKAGE: "stellar", ARCHIVE: hash(bytes), NODE_AUTH_TOKEN: "", FIRST_PUBLICATION: "false",
    RESPONSE: output, RESULT: "success", ...overrides,
  }, directory);
  assert.match(attempt(), /Stage ID stage-123$/);
  assert.match(attempt({ FIRST_PUBLICATION: "true", NODE_AUTH_TOKEN: "inert-test-token" }), /Stage ID stage-123$/);
  for (const overrides of [
    { FIRST_PUBLICATION: "true" }, { NODE_AUTH_TOKEN: "inert-test-token" }, { GITHUB_RUN_ATTEMPT: "2" },
    { ARCHIVE: "0".repeat(64) }, { FILE: "other.tgz" }, { RESPONSE: "{}" },
    { RESPONSE: `${output}\n${output}` }, { RESULT: "failure" },
  ]) assert.equal(attempt(overrides), null);
});

test("npm selects approved RC bytes and requires matching published predecessors or explicit first use", async () => {
  const directory = await mkdtemp(join(tmpdir(), "reseed-stage-"));
  try {
    const path = join(directory, "candidate", "packages");
    await mkdir(path, { recursive: true });
    const artifacts = [];
    const meta = {};
    for (const name of ["stellar", "core", "cli"]) {
      const filename = `reseed-labs-${name}-${version}.tgz`;
      const raw = Buffer.from("inert test fixture " + name);
      await writeFile(join(path, filename), raw);
      artifacts.push({ name: "@reseed-labs/" + name, version, filename, sha256: hash(raw) });
      const integrity = "sha512-" + createHash("sha512").update(raw).digest("base64");
      meta[name] = { name: "@reseed-labs/" + name, "dist-tags": { rc: version },
        versions: { [version]: { dist: { integrity, attestations: { url: "https://registry.npmjs.org/fixture" } } } } };
    }
    const save = async (version) => {
      const manifest = JSON.stringify({ version, artifacts });
      await writeFile(join(path, "release-manifest.json"), manifest);
      return hash(manifest);
    };
    const digest = await save(version);
    const guard = stage.split("      - id: select\n")[1].split("run: |\n")[1].split("\n      - name:")[0];
    assert.doesNotMatch(guard, /\bnpm (stage|publish)|\bgh api/);
    const select = (pkg, changes = {}, vars = {}) => check(`curl() {
      case "\${!#}" in
        https://registry.npmjs.org/@reseed-labs%2fstellar) echo "$STELLAR" > "$5"; echo "$STELLAR_STATUS" ;;
        https://registry.npmjs.org/@reseed-labs%2fcore) echo "$CORE" > "$5"; echo "$CORE_STATUS" ;;
        https://registry.npmjs.org/@reseed-labs%2fcli) echo "$CLI" > "$5"; echo "$CLI_STATUS" ;;
        *) return 1 ;;
      esac
    }\n` + guard + '\ncat "$GITHUB_OUTPUT"', {
      GITHUB_OUTPUT: join(directory, "output"), PACKAGE: pkg, MANIFEST: digest, FIRST_PUBLICATION: "false",
      STELLAR_STATUS: "200", CORE_STATUS: "200", CLI_STATUS: "200",
      ARCHIVE: artifacts.find((item) => item.name === `@reseed-labs/${pkg}`)?.sha256,
      ...Object.fromEntries(Object.entries({
        ...meta, [pkg]: { name: "@reseed-labs/" + pkg, versions: { "0.0.0-stage": {} } }, ...changes,
      }).map(([key, value]) => [key.toUpperCase(), JSON.stringify(value)])), ...vars,
    }, directory);
    for (const pkg of ["stellar", "core", "cli"]) {
      assert.ok(select(pkg)?.endsWith(`filename=reseed-labs-${pkg}-${version}.tgz`));
      assert.equal(select(pkg, { [pkg]: {} }), null);
      assert.equal(select(pkg, { [pkg]: meta[pkg] }), null);
      assert.equal(select(pkg, {}, { FIRST_PUBLICATION: "true" }), null);
      assert.equal(select(pkg, {}, { [pkg.toUpperCase() + "_STATUS"]: "404" }), null);
      assert.ok(select(pkg, {}, { FIRST_PUBLICATION: "true", [pkg.toUpperCase() + "_STATUS"]: "404" }));
      assert.equal(select(pkg, {}, { FIRST_PUBLICATION: "true", [pkg.toUpperCase() + "_STATUS"]: "403" }), null);
    }
    assert.equal(select("other"), null);
    assert.equal(select("cli", {}, { GITHUB_RUN_ATTEMPT: "2" }), null);
    assert.equal(select("cli", {}, { MANIFEST: "0".repeat(64) }), null);
    assert.equal(select("cli", {}, { ARCHIVE: "0".repeat(64) }), null);
    assert.equal(select("cli", { core: { ...meta.core, versions: { [version]: { dist: { integrity: "wrong" } } } } }), null);
    assert.equal(select("cli", { core: { ...meta.core, "dist-tags": { latest: version } } }), null);
    assert.equal(select("cli", { core: { ...meta.core, versions: { [version]: {
      dist: { integrity: meta.core.versions[version].dist.integrity } } } } }), null);
    assert.equal(select("core", { stellar: {} }), null);
    assert.equal(select("core", {}, { FIRST_PUBLICATION: "true", STELLAR_STATUS: "404", CORE_STATUS: "404" }), null);
    assert.equal(select("cli", {}, { MANIFEST: await save("1.0.0") }), null);
    await save(version);
    const file = join(path, artifacts[2].filename);
    await writeFile(file, "altered");
    assert.equal(select("cli"), null);
    await rm(file);
    await symlink(artifacts[0].filename, file);
    assert.equal(select("cli"), null);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
