# Developer onboarding

Reseed is an RPC-first developer tool for deterministic Stellar fixtures on
`quickstart`, `testnet`, and `futurenet`. It is not a mainnet tool and is
currently a release candidate: stable approval and publication remain pending.
See [CONTRIBUTING.md](../CONTRIBUTING.md), [SECURITY.md](../SECURITY.md), and
the [Phase 1-20 audit](roadmap/audits/phase-1-20/README.md) before changing code.

## Section 4: choose a task safely

1. Use a reviewed checkout, record its exact `HEAD` commit and confirm a clean
   worktree. Treat roadmap and audit documents as evidence
   snapshots, not proof of current-HEAD CI or release status; verify the exact
   revision's CI and evidence before relying on a recorded result (for example,
   `git rev-parse HEAD` plus the corresponding hosted CI and audit evidence).
2. Use Node.js `24.13.0`, npm `11.6.2` and `tar` to prepare the pinned SDK.
   Verify the SDK and lock before installing. Stop if any verification or
   audit fails. See [Fetch-only SDK preparation](fetch-sdk-distribution.md#prepare-a-clean-checkout)
   for the offline archive option.

   ```bash
   npm run sdk:prepare && npm run sdk:verify
   npm audit --omit=dev --audit-level=info
   npm ci --ignore-scripts
   npm run build
   npm run check
   ```
3. Read [architecture](architecture.md) and identify the package boundary:
   `apps/cli` parses and orchestrates, `packages/core` plans and reconciles,
   and `packages/stellar` is the only package allowed to import
   `@stellar/stellar-sdk`.
4. Read [testing and troubleshooting](testing-and-troubleshooting.md), then run
   the narrowest test first and add a mutation that demonstrates the new
   behavior fails when broken.
5. Use the [independent developer trial](external-developer-trial.md) for a
   credential-free local check. Docker is optional and only needed for
   Quickstart E2E.
6. Before proposing a Stellar or Soroban behavior change, verify current
   behavior against official `developers.stellar.org` documentation. Do not
   invent an API, flag, field, RPC behavior, or contract capability.

## Phase 20 gate

**Phase 20 is a release candidate, not an approved stable release.** Stable
approval and package publication are blocked on an owner review of the exact
candidate, final CI and hosted evidence, supported-version policy, distribution
authority, signed provenance, and explicit release approval. No tag, npm
publication, GitHub release, registry setting change, or stable version change
is authorized by this guide.

The **Phase 20 owner and infrastructure gates** are separate: package scope
and registry ownership, a protected caller environment for hosted Testnet work,
and a signed provenance mechanism.
Do not begin Phase 21-25 implementation until this gate is documented as
approved.

The published Stellar SDK 17.5.0 declares Axios 1.20.0. The
[Fetch-only candidate](adr/0024-fetch-only-stellar-sdk.md) removes Axios from
the verified dependency graph. Check the exact revision’s audits before
installing. Candidate verification does not confer stable-release approval.

## Guardrails for every contribution

- Supported networks only: `quickstart`, `testnet`, and `futurenet`.
- Never add Horizon, mainnet, custom `.wasm` deployment/invocation,
  indexers, dashboards, or contract upgrade history.
- Never commit or print real funded keys, production credentials, secrets,
  signed envelopes, or private paths. Test values must be clearly labeled
  test-only.
- Keep RPC and SDK boundaries intact; use no RPC JSON views.
- Keep `reseed apply` behavior and release contracts backward-compatible unless
  a maintainer-approved ADR authorizes a change.
- Report suspected vulnerabilities privately through
  [SECURITY.md](../SECURITY.md), never in a public issue.
- Use Conventional Commits, one concern per PR, tests and documentation, and
  the repository pull-request template.

## Before a pull request

```bash
npm run check
npm run build
npm run validate:examples
node scripts/check-docs-drift.mjs
```

Docker-backed E2E is a separate required check for behavior that needs
Quickstart. Run `npm run test:e2e` when the change touches live execution or
network setup, and disclose any item not exercised locally.

Review `docs/wave-backlog/INDEX.md` before editing shared documentation or
choosing historical backlog work. The index and its proposals are historical;
check implementation audits and current status before assigning ownership.
