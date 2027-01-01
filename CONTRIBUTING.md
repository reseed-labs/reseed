# Contributing to Reseed

Try the [developer trial](docs/external-developer-trial.md) without Docker or credentials. Use the [developer feedback form](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md) for integration or documentation feedback. Keep vulnerability reports [private](SECURITY.md).

Contributions are welcome. Reseed is an independent community project awaiting its first stable release
for deterministic Stellar fixtures on `quickstart`, `testnet`, and `futurenet`.

## Scope and non-goals

In scope:

- deterministic account derivation and manifest validation;
- deterministic DAG planning and ledger-as-truth reconciliation;
- Stellar RPC reads, Friendbot funding, and classic transaction building;
- in-memory signing and bounded RPC submission inside `@reseed-labs/stellar`;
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

Use Node.js `24.13.0` with npm `11.6.2` for canonical SDK preparation.
Repository development requires Node.js `>= 22.13.0` after SDK preparation.
Docker is required only for the Quickstart E2E suite.

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm audit --audit-level=high
npm audit --omit=dev --audit-level=info
```

## First contribution walkthrough

1. **Clone and install**

   ```bash
   git clone https://github.com/reseed-labs/reseed.git
   cd reseed
   node --version # 24.13.0 for SDK preparation
   npm --version # 11.6.2 for SDK preparation
   npm run sdk:prepare && npm run sdk:verify
   npm ci --ignore-scripts
   npm audit --audit-level=high
   npm audit --omit=dev --audit-level=info
   ```

2. **Build and verify your checkout**

   ```bash
   npm run build
   npm run check
   npm run validate:examples # built CLI validates every shipped example manifest
   ```

3. **Run a single test**

   ```bash
   npx vitest run packages/core/test/manifest.test.ts
   ```

   The full offline suite is `npm test` (part of `npm run check`). The E2E
   suite (`npm run test:e2e`) additionally needs a running Docker daemon and
   disposable Quickstart containers; see
   [docs/quickstart-ci.md](docs/quickstart-ci.md).

4. **Make your change**

   - Branch from `main` with a descriptive name, such as
     `codex/phase-19-governance`. For stacked work, target the preceding branch.
   - Keep one concern per pull request, and include tests and documentation
     updates with behavior changes. Behavior tests should fail when the
     behavior is deliberately broken — see [Test quality](#test-quality).
   - Use only clearly labeled test-only keys/seeds; never real funded keys,
     production credentials, or mainnet material (see Scope above).

5. **Open a pull request**

   - Use [Conventional Commits](https://www.conventionalcommits.org/) and
     complete the pull request template: what changed, how it was tested,
     which commands were run, any `UNVERIFIED` items, and AI-assistance
     disclosure.
   - CI must pass on Linux and Windows, Quickstart E2E, CodeQL, and
     Dependency Review. A maintainer reviews and merges — please do not
     merge your own pull request.

### Troubleshooting pointers

- `validate:examples` (or CLI tests) report a missing built CLI: run
  `npm run build` first — workspace packages are consumed via built output.
- E2E cannot start containers: confirm the Docker daemon is running, then
  see [docs/quickstart-ci.md](docs/quickstart-ci.md) for the pinned image
  and cleanup behavior.
- Node version errors: `node --version` must be `>= 22.13.0`.
- Windows path quoting and separators: see the path notes in
  [docs/cli-usage.md](docs/cli-usage.md).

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
npm run validate:examples # after `npm run build`; validates every shipped example manifest via the built CLI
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
[docs/release-readiness.md](docs/release-readiness.md). See the
[maintainer guide](docs/maintainer-guide.md) for triage and governance decisions. Nothing is tagged,
released, or published without explicit maintainer approval.

## Security reports

Do not report vulnerabilities in a public issue. Follow
[SECURITY.md](SECURITY.md).
