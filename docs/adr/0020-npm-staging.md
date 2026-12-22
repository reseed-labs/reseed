# ADR 0020 · Stage one previously verified npm archive at a time

Proposed for [Phase 15](../roadmap/MASTER_ROADMAP.md#phase-15--package-distribution). The [template](../../release/templates/npm-stage.yml) is inactive. This proposal grants no access and authorizes no registry operation. Keep `1.0.0-rc.1` local.

## First use of a name

[npm trust requires an existing package](https://docs.npmjs.com/cli/v11/commands/npm-trust/). [Staging a new name](https://docs.npmjs.com/staged-publishing/) creates a public `0.0.0-stage` placeholder. Organization membership and a 404 cannot reserve a name. The template refuses absent packages and cannot create the first package as a rehearsal.

Before any registry write, resolve the [version and migration policy](../package-distribution.md#versions-and-compatibility), complete the API and compatibility review, and record separate owner authorization for the exact package, version, commit, digest, tag and public effects. Agree on a first-publication procedure that preserves provenance. If the required trust cannot be established for a new name, stop and consult [npm support](https://www.npmjs.com/support). Never upload dummy packages or supply a long-lived write token to bypass this decision.

## Conditions for a future activation PR

1. Verify [signed build evidence](../supply-chain.md#signed-build-provenance) using the exact revision and toolchain of the producer. The [signer](0019-build-provenance.md) requires separate review and authorization for the exact commit. The verification command must require the exact signing run ID and first attempt for the complete six-file statement. The preparation workflow cannot substitute for the signed producer.
2. In [GitHub environments](https://github.com/reseed-labs/reseed/settings/environments), protect `reseed-npm` with only the literal branch `main`, a consenting independent required reviewer, self-review prevention and administrator bypass disabled. No npm token is needed. Confirm deployment metadata is readable with the stated permissions. If GitHub omits any required field, stop.
3. Require a separate reviewed change to install `.github/workflows/npm-stage.yml`. Review the dormant-template test as part of that change. On each existing npm package verify write access, then select **Settings → Trusted Publisher → GitHub Actions**. Set owner `reseed-labs`, repository `reseed`, filename `npm-stage.yml`, environment `reseed-npm`. Allow staging only. Leave direct publishing and dist-tag management disabled. Recheck with `npm trust list <package>` and confirm the exact settings privately. See [npm trusted publishers](https://docs.npmjs.com/trusted-publishers/).
4. Independently verify the authorized stable commit and release manifest digest from the signed run. Use a fresh dispatch per package in dependency order, starting with `@reseed-labs/stellar`, then `@reseed-labs/core`, then `@reseed-labs/cli`. The proposed template accepts only version `1.0.0` with the intended eventual `latest` tag. Review every deployment before allowing its OIDC job. Confirm runner, main SHA, workflow, producer, exact artifact ID, six signed subjects, package trust and authorization again at approval time.
5. Inspect the pending package with [npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage/), download it for comparison with the approved bytes and verify provenance. Staging never authorizes publication. Approval with 2FA publishes the package and requires a separate owner decision. After publishing, verify registry metadata, archive integrity, provenance and clean consumer installs before advancing. On partial failure, check the actual registry and pending stages before deciding on recovery. Never retry blindly.

## Evidence limits

Review and staging use the same artifact ID. Only the protected job can request OIDC. It runs without checking out project code and refuses retries or changed main. Before staging a dependent it compares every predecessor's public integrity value with the signed archive. Registry state can change between checks. The template cannot prove reviewer independence, verify npm account settings or prevent another publisher from changing the package.

Run `node --test .github/actions/reseed/integration.test.mjs` with Bash, jq, sha256sum and OpenSSL. Synthetic responses exercise the checks without contacting a registry, requesting credentials or uploading files. These tests do not establish live trust, hosted approvals or provenance.
