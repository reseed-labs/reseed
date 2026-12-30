# Maintain the Fetch-only Stellar SDK

The SDK is a derivative of Stellar SDK 17.5.0 and is embedded only in the Stellar archive. Its version is intentionally distinct from the upstream release. The [ADR](adr/0024-fetch-only-stellar-sdk.md) defines the governed local input and current release HOLD.

## Prepare a clean checkout

Use Node **24.13.0** and its bundled npm **11.6.2** for canonical archive preparation. The runtime compatibility matrix tests Node 22, 24 and 26 after preparation. `tar` must be available. Run the following from a fresh checkout.

```sh
npm run sdk:prepare
npm run sdk:verify
npm ci --ignore-scripts
npm audit --audit-level=high
npm audit --omit=dev --audit-level=info
npm run release:check
npm run release:pack
npm run security:verify -- --release artifacts/packages
```

Online preparation refuses redirects and stops reading if the SDK response exceeds 16 MiB. The input must still match the reviewed SHA-512 digest before extraction.

For an offline rebuild of the SDK itself, supply the exact verified upstream tarball with `npm run sdk:prepare -- --upstream-tarball path/to/stellar-sdk-17.5.0.tgz`. The same upstream digest is mandatory. A different generated digest or lock metadata is a review failure. Keep the archives and build reports local until the owner authorizes sharing.

## Reproduce the executable modes

Windows can pack the SDK executables as regular files even after a successful chmod. After npm pack, [the SDK archive normalizer](../scripts/sdk-archive.mjs) uses the verified manifest's bin targets, including aliases. It sets the two distinct executable headers to 0755, requires 0644 on other regular files and recalculates the affected tar checksums. It preserves the contents and order, then writes portable level-9 gzip bytes. Every platform must produce the single compressed SHA-512 in the [reviewed policy](../release/stellar-sdk.json). Preparation verifies this before copying and verifies the destination again.

On each clean Windows, Linux and macOS checkout, run the preparation and verification commands above with the canonical toolchain. Run `node --test scripts/sdk-archive.test.mjs` after preparation with the same pinned Node and npm. The runtime matrix consumes the verified artifact because other compression libraries may emit different bytes. The tests replay both missing execute bits, a mixed pair and the original POSIX archive, compare every byte, and exercise rejection of header and payload changes. Compare SHA-256 and SHA-512 across runners before approval. Preserve the original pin on any mismatch and investigate the differing input or toolchain.

## Update the derivative

1. Record the official tag, source commit, npm `dist.integrity` and license changes. Check the official release notes, the network protocols exercised by Reseed, and changes to XDR and RPC behavior. Use the official registry URL. Review upstream provenance independently where available. [Upstream release notes](https://github.com/stellar/js-stellar-sdk/releases)
2. Update the version, input digest and pinned output digest in the source policy. Compare every retained upstream file against the original; expected modifications are limited to distribution metadata and the new change notice. Retain the existing notice files and attribution. The prepare command prints a computed candidate digest on mismatch for review and writes no new artifact in that case.
3. Update the workspace path to the new version. Regenerate the workspace lock with scripts disabled. Construct the staging lock for a private project whose only dependency is `file:stellar-sdk.tgz`, stage the generated SDK at that filename, and resolve its registry transitive dependencies at the workspace lock versions. Use exact staging overrides if resolutions would otherwise drift. After generating the lock, the staging manifest comes from the lock root and carries no override. Retain the stage lock in `release/stellar-sdk-stage-lock.json`. The verifier rejects missing or additional packages and any version, origin, license, integrity or dependency-edge mismatch.
4. Verify both locks and the generated SDK before `npm ci`. Run both audits, detached rebuild, the full consumer/API/test matrix, live Quickstart and any separately authorized exact-candidate Testnet evidence. Record production and consumer SBOMs, tarball digests, scope and approval together. [Release readiness](release-readiness.md)

Keep `main` pinned while independent review is pending. Apply the existing release and provenance protection. npm is scoped to the normal Reseed packages. Prepare `stellar`, then `core`, then `cli` so each installed sibling is available at its exact version. A staged package and its final approval remain separate events. Use the [distribution guide](package-distribution.md) and [provenance verification](supply-chain.md#signed-build-provenance).
