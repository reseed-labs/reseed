# Contributing to Reseed

Contributions are welcome. Reseed is an independent, pre-1.0 community project
for deterministic Stellar fixtures on `quickstart`, `testnet`, and `futurenet`.

## Scope and non-goals

In scope:

- deterministic account derivation and manifest validation;
- deterministic DAG planning and ledger-as-truth reconciliation;
- Stellar RPC reads, Friendbot funding, and classic transaction building;
- in-memory signing and bounded RPC submission inside `@reseed/stellar`;
- CLI commands that are actually implemented and documented on `main`.

Non-goals:

- mainnet support;
- Horizon support;
- custom `.wasm` contract deployment or invocation;
- chain indexers, dashboards, or contract upgrade history;
- production key management, HSMs, KMS, or hardware-wallet signing.

Never use real funded keys, production credentials, or mainnet passphrases in
tests, examples, issues, or pull requests. Test-only values must be clearly
labeled as test-only.

## Setup

Requirements: Node.js `>= 22.12.0` and npm. Docker is required only for the
Quickstart E2E suite.

```bash
npm ci
```

## Offline checks

Run these before opening a pull request:

```bash
npm run check
npm run build
```

`npm run check` runs TypeScript typechecking, ESLint, and the offline Vitest
suite. Individual commands are also available:

```bash
npm run typecheck
npm run lint
npm test
```

The E2E suite is not an offline check and requires a running Docker daemon:

```bash
npm run build
npm run test:e2e
```

See [docs/testing-and-troubleshooting.md](docs/testing-and-troubleshooting.md)
for single-test runs, E2E prerequisites, and common failure fixes.

## Pull requests

- Keep one concern per pull request.
- Include tests and documentation updates with behavior changes.
- Use Conventional Commits for commit messages.
- Describe what changed, how it was tested, which commands were run, and any
  `UNVERIFIED` items.
- Disclose AI assistance in the pull request template.
- Do not add secrets, real keys, or mainnet configuration.
- Do not import `@stellar/stellar-sdk` outside `packages/stellar`.
- Do not add Horizon dependencies or RPC JSON views.
- Do not make new CI checks required checks unless a maintainer explicitly
  approves that governance change.

## Test quality

Tests must prove the behavior under test. A new test should fail when the
behavior is deliberately broken. In the pull request, state the mutation or
failure mode you used and the failing result you observed.

Coverage expectations include:

- mainnet refusal at config load, transaction building, and signing;
- secret redaction in human output, stderr, JSON output, errors, and
  checkpoints;
- RPC URL credential and query/fragment redaction;
- deterministic planning, reconciliation, and reset detection behavior.

## Documentation ownership

Some documentation files are owned by active backlog issues. Check
`docs/wave-backlog/INDEX.md` before editing a shared README or reference guide,
and coordinate with the issue owner to avoid conflicting pull requests.

## Contributions and rewards

Contributions are welcome. Reseed does **not** guarantee rewards for
contributions. Points are only awarded for issues completed inside a Drips Wave
if this repository participates in that wave. Opening a pull request, reporting
a bug, or contributing code outside an eligible Drips Wave does not create an
entitlement to points or payment.

## Releases and maintenance

Release gates and routine maintenance procedures (issue triage, pull request
review, dependency updates, and security-report handling) are collected in
[docs/release-readiness.md](docs/release-readiness.md). Nothing is tagged,
released, or published without explicit maintainer approval.

## Security reports

Do not report vulnerabilities in a public issue. Follow
[SECURITY.md](SECURITY.md).
