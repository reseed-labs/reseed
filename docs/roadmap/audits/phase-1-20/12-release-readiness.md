# Candidate integrity and release decision

> Read the [verification update](FOLLOW-UP.md) for the later owner decisions, path recovery, package evidence and outstanding release gates. The assessment below preserves the earlier snapshot.

**Implemented** — Synchronized `1.0.0-rc.1` workspaces, CLI help, exit codes, declarations, release scripts, API snapshot and private tarball installation.

**Stable readiness, approval and publication** — No. Do not infer any of these states from passing tests. Stable artifacts have not been generated or distributed.

## Independently installed candidate

Clean combined source `ee403f3c3b0bf30ea946223646b88a2dc946f769` produced the following artifacts. These are local candidate identifiers. They do not identify published packages or an independent signature.

| File | SHA-256 | Files in archive |
|---|---|---:|
| `reseed-stellar-1.0.0-rc.1.tgz` | `493594d4c825ebec9a9b3b740109fb7f12ab327facdc2ac6fb8408b1a5bf0782` | 68 |
| `reseed-core-1.0.0-rc.1.tgz` | `826ff41a5a936549a8767e5b890de0767b2ea7ee10b7b94ba1b1998ee7c03653` | 73 |
| `reseed-cli-1.0.0-rc.1.tgz` | `b27a34da35e1d395b9fe54a06867288dca9945117413ccb66cf3c0d77f65e34f` | 128 |

All three archives were byte-identical when rebuilt at local audit snapshot `a3bf3db1c8f94b3637930011ed0ecab0b03de116`. The installed CLI exercised the tutorial. Both local commit identities refer to combined test snapshots. Use the [integration record](11-github-sync-report.md) to identify the remote branches.

The source lockfile digest was `9649ae2c9c791bba45c5ab8fee229a9c763ca4aa4672c5bfa0787dc328a13e32`. The production CycloneDX SBOM digest was `0c4eeec7a74779bf84adb4520ba3b8655d66b1449b338a0e2610718608daa8ee`. The build-input record was unsigned. The SBOM describes this generation and can include variable metadata. The package reproducibility check compares the archives.

The packaging script stages the approved `dist` outputs and TypeScript sources, license, README and package metadata. A second clean npm project installed all three matching archives with lifecycle scripts disabled. The installed bin shim returned the expected version and help and ran validation and planning. Additional executions passed on Node 22.12.0, 24.13.0 and 26.5.1. The release verifier also compiled a strict NodeNext TypeScript consumer with library checking skipped. Hosted compatibility checks exercise 22.13 and 24. No package is claimed to be independently downloadable from npm.

## Cross-check across fresh installations

At `06df87d` the first clean CLI archive had SHA-256 `6400f739642a1f260cb99804aa986c264e59f99613e8eb9cd300dca89d13fb9f`. After a second npm install it matched the earlier `b27a34da` prefix instead. Comparing the tar entries found identical contents and different permissions on `package/dist/bin.js`. Repacking twice without relinking the workspace could miss this.

[PR #254](https://github.com/reseed-labs/reseed/pull/254) at `a3b46f755719ce3374b2f0792555c69d086038f8` sets the staged bin to `0755` and ordinary files to `0644` on POSIX. Two checkouts and both install histories returned identical release manifests. The individual archive digests after normalization are the following.

| Archive | SHA-256 |
|---|---|
| Stellar | `fcb7a2a948e2d6c7aea52614d66f9eefd9fd239417e79fa0f1cf6f327d8b7508` |
| Core | `5bebf3199e13f5ad530a9dbb2903c9810a4c1ba558451c123559802a23fc899f` |
| CLI | `6cad7ec95bc10c90bc0d3fcdf12ae650a248e7cc2a45396f7ca8b7f0df8961a0` |

The clean build produced unsigned inputs and a CycloneDX SBOM with SHA-256 `2b29985220fdc1b7b083d3395938c5c8e6973997348ead3ed2f34e5295933b30`. Node 22.12 passed the three release library checks. The consumer installed all three archives and invoked the CLI shim with version, help, validation and planning. Package modes on non-POSIX systems and identical bytes across different toolchain versions are outside these results.

## Owner decisions still required

Track the decisions in [#252](https://github.com/reseed-labs/reseed/issues/252).

1. Confirm the copyright holder and approve the API, CLI, migration, support window, security assessment and accepted limitations in the [candidate guide](../../../stable-release-candidate.md). The source license text is retained.
2. Confirm control of the `@reseed` scope and authorization for the exact three package names. Public metadata queries returned E404 for all three. These responses do not prove availability or write access.
3. Verify a protected environment in any caller repository before using the optional hosted Testnet workflow. The direct Testnet smoke test cannot stand in for the environment control.
4. Decide the required provenance and signing mechanism. Review the candidate workflow and repeat the package, manifest, SBOM, compatibility and security checks at the exact release revision. The current workflow uploads short-lived review artifacts only.
5. Approve the stable version change, release notes and publication actions explicitly after the [checklist](../../../release-readiness.md) and required reviews are satisfied. Tag creation, npm publication, a GitHub release and post-publication verification are outside this audit's authorization.

The candidate can be used for isolated evaluation under the documented network constraints. The next roadmap track remains gated.
