# Package distribution

Reseed prepares three version-aligned archives for `@reseed-labs/stellar`, `@reseed-labs/core` and `@reseed-labs/cli`. Source workspace packages remain private. The preparation script stages publishable copies with JavaScript, declarations, source maps, sources, licenses and package-specific READMEs. It never publishes.

## Verify and prepare

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run release:test
npm run release:api
npm run release:verify
npm run release:pack -- --output /path/to/new-directory
```

The manual [prepare workflow](../.github/workflows/prepare-release.yml) audits dependencies and runs `npm run release:check` before it packs the candidate. It verifies the SBOM and archive digests before upload. It has read-only repository access and no publication step. Use the source revision and checksums from the same build.

The output directory must not exist. The release manifest records archive names and SHA-256 checksums. Verification installs the archives into a temporary consumer with lifecycle scripts disabled, then audits the production lockfile. After the audit passes, verification generates and plans a trustline fixture with the installed CLI and typechecks the public account inspection API. Each preparation job on Node 22.12, 24 and 26 refreshes registry metadata while resolving the downloaded archives, verifies the exact bundled SDK closure against the reviewed source, and audits the resolved production lock before running the installed CLI.

Local verification limits each npm configuration and audit subprocess to one minute and each other subprocess to five minutes. The hosted install, audit and CLI step has an eight-minute limit per runtime. Failures identify the operation without printing child process output. If the job reports `Consumer npm configuration check failed.`, npm could not read its offline setting. Check `npm config get offline` privately in the same environment. A successful online check returns `false`.

### If the consumer audit fails

Use an approved online npm registry that supports [npm audit](https://docs.npmjs.com/cli/v11/commands/npm-audit/). The registry receives dependency names and versions. Offline verification, incomplete reports and high or critical findings block release verification. The separate workspace audit still applies. A root [override](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#overrides) can change the workspace install without changing what users receive.

To investigate, create a new empty directory outside the checkout. Run `npm init -y`, then `npm install --ignore-scripts --package-lock --no-fund /absolute/path/to/packages/*.tgz` with the three verified local archives. Run `npm audit --omit=dev --audit-level=high` and `npm ls --omit=dev` there. Compare the dependency paths with the workspace and resolve the affected dependency at its source. Rerun both audits and the full release checks on the corrected commit. Keep registry details and raw logs private.

### If the consumer install reports ETARGET

The workspace uses a lockfile. The temporary consumer resolves exact dependencies against your configured registry. Its [npm cache settings](https://docs.npmjs.com/cli/v11/using-npm/config/#prefer-online) request fresh metadata even when a cached version list looks current. Use a connection to your approved registry for this check.

The Fetch-only Stellar SDK is bundled in the `@reseed-labs/stellar` archive. Verify the pinned SDK and staging lock with `npm run sdk:verify` in the release checkout. If npm reports a missing registry dependency, set `package_name` and `locked_version` from the reported name and reviewed lock entry. From the same shell, run `npm view "$package_name@$locked_version" version --prefer-online --no-prefer-offline`. If the locked version is missing, check the registry or mirror with its administrator. Keep the pin intact. Once the version is available, retry `npm run release:verify` and record the result. For persistent failures, share the commit, Node and npm versions, package name, requested version and error code only. Keep npm configuration, private registry URLs, credentials and raw logs private.

Once a maintainer approves publication and registry ownership is verified, consumers can install `@reseed-labs/cli` or the version-matched SDK packages from the registry. Until then, install the three generated archives together. Node 22.12 or newer is required.

On POSIX systems the packager sets staged CLI entry points to `0755` and other staged files to `0644`. This keeps the archive permissions consistent whether the build starts from a clean checkout or npm previously linked an existing CLI executable. The packager leaves the workspace and process mask alone. Use the same toolchain and compare the SHA-256 entries in both release manifests.

## Versions and compatibility

All workspaces and internal dependency pins share one version. Use `npm run release:version -- <version>` to update the workspace manifests, lockfile and CLI version. Review the resulting diff and run the checks again. The command does not commit or tag.

The [pre-1.0 policy](maintainer-guide.md#support-and-deprecation) requires a minor version change and a documented migration for breaking changes. The owner retained `1.0.0-rc.1` for local review of this scope change. Resolve the version policy during release review before authorizing any publication.

The export-name baseline detects removed public names, including type exports. It does not establish behavioral or signature compatibility. Review declaration changes and run consumer tests for each release. Update the baseline with `node scripts/check-public-api.mjs --write` only after reviewing the API change.

## Migration

The [npm scope decision](adr/0018-npm-scope.md) changes the package identities for local archive users. The version string alone cannot distinguish earlier archives from the new build.

| Earlier package | New package | Review archive at `1.0.0-rc.1` |
| --- | --- | --- |
| `@reseed/stellar` | `@reseed-labs/stellar` | `reseed-labs-stellar-1.0.0-rc.1.tgz` |
| `@reseed/core` | `@reseed-labs/core` | `reseed-labs-core-1.0.0-rc.1.tgz` |
| `@reseed/cli` | `@reseed-labs/cli` | `reseed-labs-cli-1.0.0-rc.1.tgz` |

1. Build from one reviewed checkout. Follow the [Fetch SDK preparation and install steps](fetch-sdk-distribution.md#prepare-a-clean-checkout), run `npm run release:verify`, then `npm run release:pack` with an unused output directory. The default is `artifacts/packages`. Verify the new archives with `npm run security:verify -- --release artifacts/packages` before using them. Keep the previous evidence with its original commit.
2. In your consuming project, replace the earlier dependency entries and import paths together. Avoid aliases or fallback downloads from the earlier scope. Install the three verified tarballs in one command. For example, set `archives` to the absolute path of the verified directory and run the following in a fresh consumer project.

   ```bash
   npm install --ignore-scripts --no-audit --no-fund \
     "$archives/reseed-labs-stellar-1.0.0-rc.1.tgz" \
     "$archives/reseed-labs-core-1.0.0-rc.1.tgz" \
     "$archives/reseed-labs-cli-1.0.0-rc.1.tgz"
   npm ls @reseed-labs/stellar @reseed-labs/core @reseed-labs/cli
   node node_modules/.bin/reseed --version
   ```

3. Verify all three names resolve at `1.0.0-rc.1`, review the consumer lockfile for old references and run your integration tests. The command remains `reseed`. This rename requires no changes to fixture manifests, checkpoints or evidence stores.

For separate evidence format upgrades, retain the original store and use the documented explicit migration command. Review the [CLI recovery guide](cli-usage.md#recovery-and-evidence) before resuming. Review manifest and API changes in the release changelog before upgrading.

Publication, registry credentials and release tags require separate maintainer approval under the [release checklist](release-readiness.md).

The [release contract guide](stable-release-candidate.md) describes the declaration and CLI snapshots used for stable review.

## Proposed npm staging

The [manual staging workflow](../.github/workflows/npm-stage.yml) accepts `1.0.0-rc.1` with tag `rc`. The [staging decision](adr/0020-npm-staging.md) covers the public placeholder created on first use, owner decisions, signed inputs, dependency order and recovery. First-publication and final 2FA approvals are separate.
