# Package distribution

Reseed prepares three version-aligned archives for `@reseed/stellar`, `@reseed/core` and `@reseed/cli`. Source workspace packages remain private. The preparation script stages publishable copies with JavaScript, declarations, source maps, sources, licenses and package-specific READMEs. It never publishes.

## Verify and prepare

```bash
npm ci
npm run release:test
npm run release:api
npm run release:verify
npm run release:pack -- --output /path/to/new-directory
```

The manual [prepare workflow](../.github/workflows/prepare-release.yml) audits dependencies and runs `npm run release:check` before it packs the candidate. It verifies the SBOM and archive digests before upload. It has read-only repository access and no publication step. Use the source revision and checksums from the same build.

The output directory must not exist. The release manifest records archive names and SHA-256 checksums. Verification installs the archives into a temporary consumer with a preference for the npm cache populated by `npm ci`, exercises the CLI and typechecks imports. The manual Prepare release archives workflow produces review artifacts.

Once a maintainer approves publication and registry ownership is verified, consumers can install `@reseed/cli` or the version-matched SDK packages from the registry. Until then, install the three generated archives together. Node 22.12 or newer is required.

On POSIX systems the packager sets staged CLI entry points to `0755` and other staged files to `0644`. This keeps the archive permissions consistent whether the build starts from a clean checkout or npm previously linked an existing CLI executable. The packager leaves the workspace and process mask alone. Use the same toolchain and compare the SHA-256 entries in both release manifests.

## Versions and compatibility

All workspaces and internal dependency pins share one version. Use `npm run release:version -- <version>` to update the workspace manifests, lockfile and CLI version. Review the resulting diff and run the checks again. The command does not commit or tag.

The current version is a 1.0 release candidate. Breaking changes require a documented migration and a minor version change. The export-name baseline detects removed public names, including type exports. It does not establish behavioral or signature compatibility. Review declaration changes and run consumer tests for each release. Update the baseline with `node scripts/check-public-api.mjs --write` only after reviewing the API change.

## Migration

Install matching package versions together. When moving between evidence formats, retain the original store and use the documented explicit migration command. Review the [CLI recovery guide](cli-usage.md#recovery-and-evidence) before resuming. Review manifest and API changes in the release changelog before upgrading.

Publication, registry credentials and release tags require separate maintainer approval under the [release checklist](release-readiness.md).

The [release contract guide](stable-release-candidate.md) describes the declaration and CLI snapshots used for stable review.
