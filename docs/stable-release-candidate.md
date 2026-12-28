# Reseed 1.0 release candidate

The workspace is versioned `1.0.0-rc.1` for review. No stable release, registry publication or release tag has been made by this workflow. The version may change after review.

See the [current engineering audit](roadmap/audits/phase-1-20/README.md) for verification results and open decisions.

## Candidate contract

The package entry points are `@reseed-labs/core`, `@reseed-labs/stellar` and `@reseed-labs/cli`. The CLI also exposes the `reseed` executable. The [manifest specification](manifest-specification.md) and [CLI reference](cli-usage.md) define the supported input, command, output and exit-code behavior.

The [contract snapshot](../release/contract-snapshot.json) records hashes of every built declaration, the CLI help text with its version normalized, and the exit-code mapping. This conservative check also covers internal declaration files and comments. It detects changes requiring review. It cannot establish semantic compatibility by itself. Review behavioral tests, declarations and consumer checks when accepting a change.

After building, run `npm run release:contract`. For an intentional change, review the declaration and CLI diff, update migration notes when needed, and then run `npm run release:contract -- --write`. Never update the snapshot solely to silence a failure.

## Verification

`npm run release:verify` installs all three archives into a temporary TypeScript project. It checks the declarations with strict NodeNext resolution, library checking enabled and no automatically loaded ambient type packages. This catches undeclared type dependencies even when the workspace has Node types installed. The evidence writer accepts a byte view, including a Node Buffer. The package entry points and the stored evidence format are unchanged.

Prepare and verify the [Fetch-only SDK and clean install](fetch-sdk-distribution.md#prepare-a-clean-checkout), then run `npm run release:check`. This runs the core checks, example and documentation checks, release tests, API and contract checks, isolated archive installation and security unit tests. Also run the following in a clean output location.

```bash
npm audit --audit-level=high
npm run security:verify
npm run test:e2e
```

The security command writes protected output under `artifacts/security`. Use `npm run security:verify -- --output <new-directory>` to retain separate evidence for another run. The E2E command requires Docker. Verify Linux and Windows, runtime matrix, Quickstart, CodeQL and dependency review on the exact candidate commit. Record any failures or exceptions in the release issue.

## Scope and limitations

The candidate supports test networks only and refuses mainnet. It uses Stellar RPC and Friendbot for supported funding. Custom contracts, Horizon, indexing and dashboards are outside scope. Review the [Phase 9 exceptions](roadmap/audits/phase-9-audit.md) for sponsorship, clawback and liquidity pools. Some operations require explicit payment opt-in and durable evidence. A successful execution does not always prove ledger convergence for payments.

The [security model](security-model.md) describes signing and recovery boundaries. The [distribution guide](package-distribution.md) explains matching versions, migration and archive installation. Public testnet operation and registry ownership require separate verification.

## Release decision

Use the [release checklist](release-readiness.md). Before a stable version is declared ready, the owner must review the API and CLI contract, security findings, compatibility and migrations, hosted results and artifact hashes. Record the decision against the exact commit. Resolve all outstanding gates before changing the version to `1.0.0`, tagging or publishing. Publication and signed provenance require explicit authorization and verification.
