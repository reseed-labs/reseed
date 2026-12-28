import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { auditLockfile, matchReleaseArtifacts, productionSbom, validateSbom } from "./security-lib.mjs";
import { requireWorkspaceSdkLock, sdk, sdkWorkspacePath, verifySdkConsumer, verifySdkStage } from "./stellar-distribution.mjs";

const json = async (relative) => JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8"));

test("the governed SDK origin requires the exact archive, version, location and integrity", async () => {
  const lock = await json("../package-lock.json");
  assert.deepEqual(auditLockfile(lock), []);
  requireWorkspaceSdkLock(lock);
  for (const change of [{ resolved: "file:other.tgz" }, { version: sdk.upstreamVersion }, { integrity: "sha512-wrong" }]) {
    const wrong = structuredClone(lock);
    Object.assign(wrong.packages[sdkWorkspacePath], change);
    assert.equal(auditLockfile(wrong).length, 1);
    assert.throws(() => requireWorkspaceSdkLock(wrong), /governed/);
  }
  const duplicate = structuredClone(lock);
  duplicate.packages[`node_modules/${sdk.name}`] = duplicate.packages[sdkWorkspacePath];
  assert.throws(() => requireWorkspaceSdkLock(duplicate), /governed/);
  const dependency = structuredClone(lock);
  dependency.packages[""].dependencies = { alias: "npm:axios@1.20.0" };
  assert.throws(() => requireWorkspaceSdkLock(dependency), /Axios/);
});

test("SDK bundling rejects altered staging and consumer dependency closures", async () => {
  const workspace = await json("../package-lock.json");
  const stage = await json("../release/stellar-sdk-stage-lock.json");
  verifySdkStage(workspace, stage);
  const missing = structuredClone(stage);
  delete missing.packages["node_modules/@stellar/js-xdr"];
  assert.throws(() => verifySdkStage(workspace, missing), /Missing/);
  const unverified = structuredClone(stage);
  unverified.packages["node_modules/@stellar/js-xdr"].integrity = "sha512-wrong";
  assert.throws(() => verifySdkStage(workspace, unverified), /reviewed workspace/);

  const stellar = "node_modules/@reseed-labs/stellar";
  const consumer = { lockfileVersion: 3, packages: {
    "": {}, [stellar]: { dependencies: { [sdk.name]: sdk.version } },
    ...Object.fromEntries(Object.entries(stage.packages).filter(([path]) => path).map(([path, entry]) =>
      [`${stellar}/${path}`, { version: entry.version, inBundle: true }])),
  } };
  verifySdkConsumer(consumer, stage);
  const affected = structuredClone(consumer);
  affected.packages["node_modules/alias"] = { resolved: "https://registry.npmjs.org/axios/-/axios-1.20.0.tgz" };
  assert.throws(() => verifySdkConsumer(affected, stage), /Axios/);
  const replaced = structuredClone(consumer);
  replaced.packages[`${stellar}/node_modules/${sdk.name}`].version = sdk.upstreamVersion;
  assert.throws(() => verifySdkConsumer(replaced, stage), /Unexpected consumer/);
  const external = structuredClone(consumer);
  external.packages[`node_modules/${sdk.name}`] = { version: sdk.version };
  assert.throws(() => verifySdkConsumer(external, stage), /Unexpected external/);
});

test("lock auditing rejects unexpected origins, integrity and production licenses", () => {
  const valid = { resolved: "https://registry.npmjs.org/example/-/example.tgz", integrity: "sha512-" + Buffer.alloc(64).toString("base64"), license: "MIT" };
  const lock = (entry) => ({ lockfileVersion: 3, packages: { "node_modules/example": entry } });
  assert.deepEqual(auditLockfile(lock(valid)), []);
  assert.equal(auditLockfile(lock({ ...valid, resolved: "https://example.invalid/pkg" })).length, 1);
  assert.equal(auditLockfile(lock({ ...valid, integrity: "" })).length, 1);
  assert.equal(auditLockfile(lock({ ...valid, license: "UNKNOWN" })).length, 1);
  assert.equal(auditLockfile({}).length, 1);
});

test("SBOM validation requires the expected format and SDK", () => {
  assert.equal(validateSbom({ bomFormat: "CycloneDX", components: [{ name: "@stellar/stellar-sdk", version: "17.5.0" }] }), true);
  assert.equal(validateSbom({ bomFormat: "CycloneDX", components: [] }), false);
});

function inventoryFixture() {
  const pin = "17.5.0";
  const sdk = "@stellar/stellar-sdk@" + pin;
  const lock = { name: "repo", version: "1", packages: {
    "packages/stellar": { name: "@reseed-labs/stellar", version: "1", dependencies: { "@stellar/stellar-sdk": pin } },
    "node_modules/@stellar/stellar-sdk": { version: pin },
    "node_modules/@reseed-labs/stellar": { link: true },
    "node_modules/devtool": { dev: true, version: "1" },
    "node_modules/debug": { version: "4" },
  } };
  const full = {
    bomFormat: "CycloneDX", metadata: { component: { name: "checkout", version: "1", "bom-ref": "repo@1" } },
    components: [
      { name: "stellar", version: "1", "bom-ref": "@reseed-labs/stellar@1" },
      { name: "@stellar/stellar-sdk", version: pin, "bom-ref": sdk },
      { name: "debug", version: "4", "bom-ref": "debug@4" },
      { name: "devtool", version: "1", "bom-ref": "devtool@1" },
    ],
    dependencies: [
      { ref: "repo@1", dependsOn: ["@reseed-labs/stellar@1", "devtool@1"] },
      { ref: "@reseed-labs/stellar@1", dependsOn: [sdk] },
      { ref: sdk, dependsOn: ["debug@4"] },
      { ref: "debug@4", dependsOn: [] },
      { ref: "devtool@1", dependsOn: ["debug@4"] },
    ],
  };
  return { full, lock };
}

test("SBOM root uses the locked identity across checkout directories", () => {
  const { full, lock } = inventoryFixture();
  const other = structuredClone(full);
  other.metadata.component.name = "independent-rebuild";
  const first = productionSbom(full, lock);
  assert.equal(first.metadata.component.name, lock.name);
  assert.equal(full.metadata.component.name, "checkout");
  assert.deepEqual(productionSbom(other, lock), first);
  for (const change of [{ version: "2" }, { "bom-ref": "other@1" }]) {
    const wrong = structuredClone(full);
    Object.assign(wrong.metadata.component, change);
    assert.throws(() => productionSbom(wrong, lock), /root/);
  }
});

test("production inventory retains shared transitive dependencies and rejects incomplete graphs", () => {
  const { full, lock } = inventoryFixture();
  const result = productionSbom(full, lock);
  assert.deepEqual(result.components.map((item) => item.name), ["stellar", "@stellar/stellar-sdk", "debug"]);
  assert.deepEqual(result.dependencies[0].dependsOn, ["@reseed-labs/stellar@1"]);
  assert.throws(() => productionSbom({ ...full, components: full.components.slice(0, 2) }, lock), /missing/);
  assert.throws(() => productionSbom({ ...full, dependencies: full.dependencies.slice(0, 2) }, lock), /Disconnected/);
  const renamed = structuredClone(full);
  renamed.components[2].name = "other";
  assert.throws(() => productionSbom(renamed, lock), /missing/);
  assert.throws(() => productionSbom({ ...full, dependencies: full.dependencies.slice(0, 3) }, lock), /Missing/);
  assert.throws(() => productionSbom({ ...full, dependencies: [...full.dependencies, full.dependencies[0]] }, lock), /Duplicate/);
  const mismatched = structuredClone(lock);
  mismatched.packages["packages/stellar"].dependencies["@stellar/stellar-sdk"] = "17.4.0";
  assert.throws(() => productionSbom(full, mismatched), /SDK pin/);
});

test("release metadata must match the rebuilt version, name, filename and digest", () => {
  const version = "1.0.0-rc.1";
  const reference = { version, artifacts: ["cli", "core", "stellar"].map((name, index) => ({
    name: "@reseed-labs/" + name, version, filename: "reseed-labs-" + name + "-" + version + ".tgz",
    sha256: String(index).repeat(64),
  })) };
  assert.doesNotThrow(() => matchReleaseArtifacts(structuredClone(reference), reference, version));
  assert.throws(() => matchReleaseArtifacts(reference, reference, "1.0.0"));
  for (const change of [{ version: "1.0.0" }, { name: "@reseed-labs/core" }, { filename: "../outside.tgz" },
    { name: "@reseed/cli" }, { filename: "reseed-cli-" + version + ".tgz" },
    { filename: reference.artifacts[1].filename }, { sha256: "d".repeat(64) }]) {
    const manifest = structuredClone(reference);
    Object.assign(manifest.artifacts[0], change);
    assert.throws(() => matchReleaseArtifacts(manifest, reference, version), /identity/);
  }
});

test("detached evidence binds the clean source, graph, file bytes and toolchain", async () => {
  const { compareProof } = await import("./review-candidate.mjs");
  const { createHash } = await import("node:crypto");
  const commit = "1".repeat(40);
  const sbom = { serialNumber: "one", metadata: { timestamp: "t1", component: { name: "repo" } },
    components: [{ name: "sdk" }], dependencies: [{ ref: "sdk" }] };
  const bytes = Buffer.from(JSON.stringify(sbom));
  const supplied = { sourceRevision: commit, workingTreeClean: true, signed: false, npm: "11.17.0",
    sbomSha256: createHash("sha256").update(bytes).digest("hex"), releaseManifestSha256: "a".repeat(64) };
  const inventory = { ...sbom, serialNumber: "two", metadata: { ...sbom.metadata, timestamp: "t2" } };
  const valid = { supplied, rebuilt: { ...supplied, sbomSha256: "b".repeat(64) }, commit, bytes, sbom, inventory };
  assert.doesNotThrow(() => compareProof(valid));
  for (const change of [{ workingTreeClean: false }, { signed: true }, { npm: "10" }, { sourceRevision: "2".repeat(40) },
    { sbomSha256: "0".repeat(64) }, { releaseManifestSha256: "1".repeat(64) }]) {
    assert.throws(() => compareProof({ ...valid, supplied: { ...supplied, ...change } }), /Build inputs/);
  }
  assert.throws(() => compareProof({ ...valid, bytes: Buffer.from("changed") }), /Build inputs/);
  for (const change of [{ components: [] }, { dependencies: [] }, { metadata: { component: {} } }]) {
    assert.throws(() => compareProof({ ...valid, inventory: { ...inventory, ...change } }), /SBOM/);
  }
});

test("attestation requires the exact trusted workflow and reviewed commit", async () => {
  const { attestationArgs } = await import("./review-candidate.mjs");
  const { readFileSync, existsSync } = await import("node:fs");
  const { createHash } = await import("node:crypto");
  const file = new URL("../.github/workflows/attest-candidate.yml", import.meta.url);
  const workflow = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
  assert.equal(existsSync(new URL("../release/templates/attest-candidate.yml", import.meta.url)), false);
  // Review the entire policy (including action pins and triggers) before updating this snapshot.
  assert.equal(createHash("sha256").update(workflow).digest("hex"),
    "266929f63267db77bf598a6aadda9b459e301d836a7be46085c8e46e9d88afbd");
  assert.match(workflow, /^on:\n  workflow_dispatch:\n    inputs:\n      expected-sha:/m);
  const [build, attest] = workflow.split("\n  attest:\n");
  assert.doesNotMatch(build, /id-token: write|attestations: write/);
  assert.match(build, /\.prevent_self_review == true/);
  assert.ok(build.includes("artifact-id: ${{ steps.upload.outputs.artifact-id }}"));
  assert.ok(attest.includes("if: github.run_attempt == '1' && needs.build.outputs.artifact-id != ''"));
  assert.ok(attest.includes("artifact-ids: ${{ needs.build.outputs.artifact-id }}"));
  assert.match(attest, /digest-mismatch: error/);
  assert.match(attest, /push-to-registry: false/);
  assert.match(attest, /create-storage-record: false/);
  assert.match(attest, /environment: reseed-provenance/);
  assert.match(attest, /permissions:\n      contents: read\n      id-token: write\n      attestations: write\n    steps:/);
  assert.match(attest, /actions\/attest@[0-9a-f]{40}/);
  assert.doesNotMatch(attest, /checkout@|run:|npm publish|contents: write/);
  assert.doesNotMatch(workflow, /npm (stage )?publish|secrets\./);
  for (const path of ["*.tgz", "release-manifest.json", "sbom.cdx.json", "build-inputs.json"]) assert.ok(attest.includes(path));
  const sha = "a".repeat(40);
  assert.throws(() => attestationArgs("example", "main"), /SHA/);
  assert.deepEqual(attestationArgs("example", sha), ["attestation", "verify", "example", "--repo",
    "reseed-labs/reseed", "--deny-self-hosted-runners", "--signer-workflow",
    "reseed-labs/reseed/.github/workflows/attest-candidate.yml", "--signer-digest", sha, "--source-ref", "refs/heads/main",
    "--source-digest", sha, "--predicate-type", "https://slsa.dev/provenance/v1", "--format", "json"]);
});

test("signed review requires an independently supplied run ID and the first attempt", async () => {
  const { approvedInvocation } = await import("./review-candidate.mjs");
  assert.equal(approvedInvocation("12345678901"), "https://github.com/reseed-labs/reseed/actions/runs/12345678901/attempts/1");
  for (const invalid of [undefined, null, 123, "", "0", "001", "-1", "1.2", "3/attempts/2", " 8", "9\n"]) {
    assert.throws(() => approvedInvocation(invalid), /run ID/);
  }
});

test("require one complete verified statement from the approved signing run", async () => {
  const { approvedInvocation, requireCandidateStatement } = await import("./review-candidate.mjs");
  const uri = approvedInvocation("42");
  const names = ["cli.tgz", "core.tgz", "stellar.tgz", "release-manifest.json", "sbom.cdx.json", "build-inputs.json"];
  const expected = new Map(names.map((name, i) => [name, String(i).repeat(64)]));
  const subject = Array.from(expected, ([name, sha256]) => ({ name, digest: { sha256 } }));
  // Synthetic CLI output only. No GitHub requests or real signatures.
  const entry = (runInvocationURI, subjects = subject) => ({ verificationResult: {
    signature: { certificate: { runInvocationURI } },
    statement: { predicateType: "https://slsa.dev/provenance/v1", subject: subjects,
      predicate: { runDetails: { metadata: { invocationId: uri } } } },
  } });
  const verify = (results) => requireCandidateStatement(results, uri, expected);
  const other = entry(approvedInvocation("43"));
  verify([other, entry(uri, [...subject].reverse())]);
  const wrongType = entry(uri);
  wrongType.verificationResult.statement.predicateType = "other";
  for (const invalid of [
    null, [], [null], [{}], [other], [wrongType], [entry(undefined)], [entry(uri + "0")],
    [entry(uri.replace("/attempts/1", "/attempts/2"))], [entry(uri.replace("reseed-labs", "other"))],
    [entry(uri, null)], [entry(uri, [...subject, subject[0]])],
    [entry(uri, subject.slice(1)), entry(uri, subject.slice(0, 1))],
    [entry(uri, [subject[1], ...subject.slice(1)])],
    [entry(uri, [{ ...subject[0], name: "../cli.tgz" }, ...subject.slice(1)])],
    [other, entry(uri, [{ ...subject[0], digest: subject[1].digest }, ...subject.slice(1)])],
  ]) assert.throws(() => verify(invalid), /six signed|complete candidate/);
  assert.throws(() => requireCandidateStatement([entry(uri, [])], uri, new Map()), /six signed/);
});
