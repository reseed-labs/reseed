# ADR 0018 · Use the Reseed Labs npm scope

## Decision

The owner approved this package naming change for Phase 15. [Issue #252](https://github.com/reseed-labs/reseed/issues/252) tracks the remaining release gates. The npm organization creation form rejected `reseed`. A read-only membership check confirmed the intended account has the owner role for `reseed-labs`. [npm assigns the organization name as its scope](https://docs.npmjs.com/about-organization-scopes-and-packages/).

Use `@reseed-labs/stellar`, `@reseed-labs/core` and `@reseed-labs/cli` together. Preserve the `reseed` executable, workspace directories, exported symbols, manifest semantics and network restrictions. Keep the source workspaces private and retain `1.0.0-rc.1` for review.

## Consequences

This is a breaking change for local archive consumers. [Migrate all three packages](../package-distribution.md#migration) together. The project cannot guarantee control of `@reseed`, so it will provide no registry aliases under that scope. Historical audits describe the packages actually checked at their recorded commits.

Rebuild the archives, SBOM and provenance for the reviewed revision. Registry responses for missing packages cannot establish publish rights. First publication, trusted publisher setup, signed provenance and stable release each require their own evidence and authorization.
