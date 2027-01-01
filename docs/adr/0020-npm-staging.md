# ADR 0020 · Stage one previously verified npm archive at a time

Proposed for [Phase 15](../roadmap/MASTER_ROADMAP.md#phase-15--package-distribution). The [workflow](../../.github/workflows/npm-stage.yml) is manual. This procedure requires separate approval for staging and publication.

## First publication for an unused name

1. Confirm the owner's npm identity, organization role, 2FA and scoped package creation rights. Check the package name, version and pending stages in the authorized session. Public absence does not reserve a name.
2. Document that [first-time staging](https://docs.npmjs.com/staged-publishing/) creates a public `0.0.0-stage` placeholder. The owner must explicitly accept this effect for the selected package and exact signed archive.
3. For an unused name, use the shortest practical [granular token](https://docs.npmjs.com/creating-and-viewing-access-tokens/) with **Read and write (stage only)** on the selected scope, with **Bypass 2FA** off and no organization administration grant. Set it directly as `NPM_STAGE_BOOTSTRAP_TOKEN` in the protected `reseed-npm` environment for the authorized operation. The token can still deprecate or move tags within its grant. Restrict access to the protected job, then remove the secret and revoke the token after the staging operation is reconciled. The owner's 2FA session is used for final approval.
4. Stage the actual signed candidate archive with `first-publication` enabled only while the target is absent. GitHub OIDC provides the separate statement of npm provenance via `--provenance` on the hosted runner. The scope token authorizes the registry stage. Verify the staged archive bytes and attached npm provenance before final approval. If the scope token cannot stage the first package, record the failure and confirm the route with [npm support](https://www.npmjs.com/support) before any further write.
5. For an existing package with package-level trust configured, leave `first-publication` off and use OIDC staging-only. Set owner `reseed-labs`, repository `reseed`, filename `npm-stage.yml`, environment `reseed-npm`. Leave direct publishing and dist-tag management disabled. A first-use run that created a placeholder is a registry write. Read the pending stage and package back before deciding which route applies to any subsequent operation. [Trusted publishers](https://docs.npmjs.com/trusted-publishers/)

## Activation and RC publication

1. Protect `reseed-npm` with one consenting independent required user reviewer, self-review prevention, administrator bypass disabled and only the literal branch `main`. Freeze only after the protected PR installing the workflow has merged. The signed producer and staging workflow must both use the final source.
2. Verify [signed build provenance](../supply-chain.md#signed-build-provenance) with the exact reviewed release SHA, canonical producer toolchain, first-attempt run, artifact ID and service digest, and all six verified subjects. An authorized dispatch binds the release manifest digest and selected archive SHA-256. Recheck the workflow, source, artifact and reviewer eligibility before approving each deployment.
3. The workflow accepts only `1.0.0-rc.1` with tag `rc`. Stage one exact archive per fresh, separately authorized run. The order is Stellar, Core, then CLI. Before staging a dependent, verify each predecessor's public RC tag, exact archive digest and npm provenance. The job checks the registry metadata while the independent reviewer verifies the predecessor's actual attestation.
4. Read the resulting stage ID, inspect the stage and download its exact archive with [npm stage](https://docs.npmjs.com/cli/v11/commands/npm-stage/). Compare the bytes and staged npm provenance to the approved record. Final publication requires a separate 2FA owner decision tied to that stage ID. Verify the public registry metadata, provenance and isolated consumer before advancing to the next package. On failure or an uncertain result, reconcile actual public versions and pending stages before any new dispatch.

## Evidence limits

The review and staging jobs use the same artifact ID. The protected job alone can request OIDC or read the first-use token. It downloads with digest mismatch rejection, uses no project checkout and rechecks protected main after approval. It verifies the approved bytes before staging and reports the stage ID. The workflow does not establish reviewer independence, scope rights or first-use credential grant, and registry state can change between checks.

Run `node --test .github/actions/reseed/integration.test.mjs` with Bash, jq, sha256sum and OpenSSL. Synthetic responses exercise both credential paths without access to a registry, credentials or an upload.
