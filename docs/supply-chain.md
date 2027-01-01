# Compatibility and supply-chain security

## Supported environments

| Surface | Version | Verification |
|---|---|---|
| Packaged runtime | Node 22.12 or newer | Package engine requirement and isolated consumer smoke test |
| Repository development | Node 22.13 or newer | ESLint 10 requires 22.13 on the Node 22 line |
| CI runtime matrix | Node 22.13.0, 24 and 26 | Typecheck, lint, unit tests and archive consumer verification |
| Canonical SDK preparation | Node 24.13.0 and npm 11.6.2 | Verify the same archive pin before running the runtime matrix |
| Stellar JavaScript SDK | Exact pin in `packages/stellar/package.json` | Boundary tests and disposable Quickstart integration |
| Stellar protocol | Reported by the connected RPC ledger | Quickstart exercises the pinned image; live network versions can change |

The SDK pin is the tested version. Other SDK versions and every live protocol version have not been independently certified. Review [SDK release policy](https://github.com/stellar/js-stellar-sdk/blob/main/RELEASE_POLICY.md) and [RPC ledger metadata](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLatestLedger) when updating the pin. Re-run Quickstart and review XDR behavior.

## Dependency verification

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm audit --audit-level=high
npm audit --omit=dev --audit-level=info
npm run security:test
npm run security:verify
```

Verification checks registry origins, SHA-512 lockfile integrity metadata and production license identifiers against the reviewed allowlist. Review new licenses before updating the allowlist. npm verifies downloaded package integrity during installation. The CycloneDX inventory starts with the [full npm lockfile graph](https://docs.npmjs.com/cli/npm-sbom/). The verifier selects production packages and workspaces by exact lockfile name and version and checks reachability from the root. This preserves dependencies shared with developer tools. The previous filtered npm output omitted `debug`, `ms` and `@types/json-schema` on the tested lockfile. An incomplete graph or an SDK version differing from the workspace pin fails verification. Output is written to `artifacts/security` and existing files are protected from overwrite.

For prepared archives, run `npm run security:verify -- --release artifacts/packages` in a clean output location. The verifier packs the current checkout in a fresh temporary directory. Candidate names, filenames, versions and hashes must agree with this independent build. Manifests and tarballs must be regular files. The build-input report records the Git revision, dirty-tree status, toolchain versions, component count and SHA-256 digests of the lockfile, SBOM, release manifest and each archive. The separate `npm run release:verify` installation checks all three installed package versions, identities, Apache-2.0 metadata and license bytes against the repository. It is unsigned metadata. SBOM timestamps and identifiers can vary. Release verification compares independently packed archive hashes from the same build inputs.

## Publication integrity

The manual preparation workflow uploads review artifacts and build inputs. It does not publish or generate signed provenance. A future approved publication must establish registry ownership, use a supported trusted publishing or provenance flow, and verify attestations after publication. See [npm provenance guidance](https://docs.npmjs.com/generating-provenance-statements/). Review [SECURITY.md](../SECURITY.md) for private vulnerability reporting.

## Independent artifact review

Use an independent clean checkout of the approved commit with a fresh install. Match the producer's Node and npm versions from the run and verify them against `security/build-inputs.json`. Never execute code from the downloaded artifact. Use an empty private directory outside the checkout. Set `approved` from the reviewed Git commit and `run` from the successful [preparation workflow](../.github/workflows/prepare-release.yml), independently of the downloaded metadata.

```bash
test "$(git rev-parse HEAD)" = "$approved"
test -z "$(git status --porcelain)"
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build
review_dir="$(mktemp -d)"
gh run download "$run" -R reseed-labs/reseed -n reseed-release-candidates -D "$review_dir"
npm run security:review -- "$review_dir/packages" "$review_dir/security" "$approved" --unsigned
```

Stop on any nonzero exit. The verifier checks exactly three archives and three metadata files, rejects links, repacks from source, compares manifest identities, checks each digest and reconstructs the production inventory from the lockfile. In our npm 11.17 rehearsal, the raw inventory used the checkout directory for the root name. Generation now checks the root reference and version and writes the locked package name before hashing. Rebuild in a differently named directory to confirm portability. Only the SBOM serial number and timestamp can vary between builds. Downloaded root metadata is compared without rewriting it. A different toolchain, dirty checkout, unreviewed revision, edited component or altered graph must fail. This procedure establishes local integrity. Unsigned mode provides no proof of signer identity.

### Investigating an archive identity mismatch

Check the producer's Node and npm versions, the full source revision and the
working tree before repacking. A clean Git status can still hide a checkout
that converted LF to CRLF. The packager copies TypeScript sources, the
license and the package READMEs byte for byte. The build report also hashes
the raw lockfile. [Git attributes](https://git-scm.com/docs/gitattributes)
keep these inputs at LF in new checkouts of revisions containing the rules.

For a review of an earlier revision, use a fresh directory with checkout
conversion disabled locally. Set `approved` to the independently reviewed
full commit SHA first. Stop on any failed command.

```bash
git clone --no-checkout -c core.autocrlf=false https://github.com/reseed-labs/reseed.git reseed-review
cd reseed-review
git switch --detach "${approved:?set the reviewed commit first}"
test "$(git rev-parse HEAD)" = "$approved"
test -z "$(git status --porcelain)"
git ls-files --eol -- LICENSE package-lock.json release/readmes packages/stellar/src packages/core/src apps/cli/src
```

Check for `i/lf` and `w/lf` on the text inputs. Repeat the original verification
with the exact toolchain, artifact and mode. Keep signed reviews in signed
mode. Never normalize downloaded files, edit the manifest or substitute a
different commit to make a digest match. If verification still fails, record
the platform, tool versions and differing file hashes and stop the release.

## Signed build provenance

The [candidate workflow](../.github/workflows/attest-candidate.yml) accepts only a [manual dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch). Review the workflow, its five pinned actions and its permissions independently before merging to `main`. Only the protected signing job requests `id-token: write` and `attestations: write`. Review the [attestation action](https://github.com/actions/attest/commit/1e69f48acb82d1966a394da916b4c1698aa569d6) and its inputs. Keep the environment separate from Testnet and npm.

Merging enables a manual workflow. Each signing run needs explicit owner authorization for the exact **post-merge** main SHA and a separate deployment decision by an independent reviewer. A PR approval cannot cover either decision. Do not dispatch on a feature branch or reuse an earlier release decision. A successful build alone leaves the signing requirement open.

### Rehearse without signing

Follow [ADR 0019](adr/0019-build-provenance.md). Run `node --test .github/actions/reseed/integration.test.mjs` with Bash and jq to exercise the actual preflight with synthetic API responses. Run `npm run security:test` to check the isolation of the signing job and the verifier flags. The security test also compares the whole workflow against a SHA-256 snapshot with LF line endings. If it changes, independently review the diff, permissions, pinned commits, triggers and subject list before accepting an updated snapshot. Neither test exercises live approvals or creates a signature.

### Owner and reviewer checks before dispatch

1. Obtain an independent reviewer who consents to check each build. In [Environments](https://github.com/reseed-labs/reseed/settings/environments), configure `reseed-provenance` with **Required reviewers** and **Prevent self-review**. Disable administrator bypass. Under **Selected branches and tags** allow only the literal branch `main`. Keep this environment free of secrets.
2. Verify the [environment](https://docs.github.com/en/rest/deployments/environments#get-an-environment) and its [branch policies](https://docs.github.com/en/rest/deployments/branch-policies#list-deployment-branch-policies) separately. Check that `can_admins_bypass` is false and that there is exactly one rule of type `branch` named `main`. Missing or unreadable fields stop the preflight. Confirm the reviewer is independent, including team membership if applicable.
3. Review the workflow and source at the same protected main commit. Verify that the installed `gh attestation verify --help` lists both `--signer-digest` and `--source-digest`. The workflow checks the [workflow SHA and ref](https://docs.github.com/en/actions/reference/workflows-and-actions/variables) before checkout. Start a fresh manual dispatch for every attempt. A rerun can skip the signing job, so a green run alone is insufficient.

### Verify the approved run

The build job has read access. The isolated attestation job downloads only that run's artifact, performs no checkout or package installation, and requests the GitHub OIDC and attestation writes needed for [build provenance](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations). The three archives, manifest, SBOM and unsigned build-input file are all subjects of the external provenance statement. The input file's `signed: false` describes its own format. It must never be flipped to indicate trust.

After explicit authorization, run on reviewed main with input `expected-sha` set to its full commit. Before approving the deployment, the reviewer must recheck the protections, workflow, source, build results, artifact ID and digest. The signing job downloads that ID and rejects digest mismatches. Confirm that the independent environment decision and the completed signing job belong to the same first attempt. Set `signed_run` to the numeric Actions run ID you independently approved, and `approved` to the full reviewed Git SHA. Take neither value from the downloaded files. Check that the run has exactly one unexpired **reviewed-candidate** artifact and record its ID and digest. In the independently built checkout, download it into a new directory and verify it.

```bash
signed_dir="$(mktemp -d)"
gh run download "$signed_run" -R reseed-labs/reseed -n reviewed-candidate -D "$signed_dir"
npm run security:review -- "$signed_dir/packages" "$signed_dir/security" "$approved" --signed "$signed_run"
```

All six [GitHub CLI verification calls](https://cli.github.com/manual/gh_attestation_verify) must succeed for the expected signer workflow, main ref and SLSA provenance predicate on hosted runners. Both the signer workflow commit and source commit must match the reviewed SHA. Signed mode now requires the approved run ID. The earlier command without it fails. Unsigned mode accepts no run ID.

Each verification must include a signed statement with all six expected basenames and SHA-256 digests. The [pinned action](https://github.com/actions/attest/blob/1e69f48acb82d1966a394da916b4c1698aa569d6/src/subject.ts) derives the names from the files. The verifier takes the run identity from the verified certificate's `runInvocationURI` and requires the first attempt of that exact run in this repository. It ignores workflow-supplied invocation claims in the predicate. If several attestations exist for a reproducible archive, an unrelated result cannot stand in for the complete approved set.

This check cannot establish reviewer independence, protection settings or the approval decision. Check those separately. If the CLI cannot return the matching statement or certificate field, stop and investigate. Also compare the results with the independent rebuild. Never fall back to unsigned mode after a signature failure. Record the attestation URLs, verified digests and reviewer. These build attestations are separate from npm registry provenance.
