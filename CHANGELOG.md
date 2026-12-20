# Changelog

## Unreleased

- Breaking change for local archive consumers. [Migrate all three packages](docs/package-distribution.md#migration) from `@reseed` to `@reseed-labs`. The CLI command remains `reseed`.

- Require payment authorization when signing or submitting claimable balance creations. Batch callers must also opt in for creates. Claim receipt policy is unchanged.
- Include all classic v2 resource arrays in profile imports. Shared references count toward documented visit limits.
- Compare pool reserves and include sponsored operations and account funding in plan estimates.
- Wait for fresh pending submissions using bounded read-only RPC observations. Reuse existing evidence for recovery.
- Start with a disposable local fixture and verify faucet readiness. Live SAC deployment remains unavailable.
- Normalize staged archive permissions so clean and previously linked CLI builds match on POSIX.
- Check the candidate contract, examples, documentation and dependency audit before preparing release archives.

Release archives are prepared from the synchronized workspace version. Generate a review draft from conventional commits with `npm run release:changelog -- <base-ref>`.

No registry release has been published by this repository workflow.
