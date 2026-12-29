# Phase 21-25 contributor backlog

**Planning status:** proposed planning tasks only.

**Gate:** Phase 20 remains `1.0.0-rc.1`. Stable release approval and
publication are pending. Do not implement any Phase 21-25 proposal, change a
release contract, add a dependency, or establish a new public integration until
the owner-approved Phase 20 gate is satisfied and the exact main commit is
published or explicitly authorized for further work.

## Gate summary

- **Phase 20 release candidate:** prepared and verified in historical audit
  snapshots. Those snapshots do not establish current-HEAD CI or release
  status. Stable approval, distribution authority, final hosted checks, signed
  provenance, and publication remain pending.
- **Phase 20 owner/infrastructure gates:** package scope and registry ownership,
  a protected environment for hosted Testnet execution, and an approved
  provenance/signing mechanism. These gates are distinct from any SDK
  dependency status and are not a reason to weaken Reseed's security or network
  boundaries.
- **SDK dependency status:** the published Stellar SDK 17.5.0 depends on
  Axios 1.20.0. The [Fetch-only candidate](../adr/0024-fetch-only-stellar-sdk.md)
  addresses that dependency on its reviewed revision. Verify the production
  audit for the exact checkout. Stable approval and publication remain pending.
- **Historical ADR/XDR ledger check:** `docs/wave-backlog/020` and `022`
  described older ADR/XDR blockers. Those historical backlog entries are
  superseded by the implementation audits, because account data and claimable
  balance support are recorded in the Phase 6/7 implementation evidence. Do not reuse
  the entries themselves as current blockers.
- **Unresolved scope conflict:** repository-wide governance defines custom
  `.wasm` contracts, contract upgrade history, Horizon, mainnet, indexers and
  dashboards as non-goals. Phase 22 planning must resolve how any future
  Soroban work remains compatible with that boundary; no implementation is
  authorized by exploratory roadmap wording.

## P21-01 - wallet integration research and security ADR

**Phase:** 21; discovery only.

**Scope:** Produce a concise architecture decision record covering wallet
adapter boundaries, discovery, connection/session lifecycle, signing requests,
result verification, network compatibility, error normalization, and mock
adapters. Include a maintained-provider matrix only from current official
documentation.

**Prerequisites:** Phase 20 gate approved; mainnet-refusal and key-hygiene
constraints restated; one owner decision on public package placement.

**Dependencies:** None; independent of Phases 22-25.

**Acceptance criteria:**
- An ADR names supported networks, adapter ownership, and what Reseed itself
  stores or signs.
- The design prohibits private-key custody, bypasses, custodial-wallet behavior,
  and fabricated signing outcomes.
- Mock-adapter behavior and network mismatch behavior are testable requirements.
- Official documentation links and an "unknown/not verified" column are present.
- No dependency or implementation file is changed by this task.

**Verification:** Review the ADR against `AGENTS.md`, `SECURITY.md`, and the
  package boundary in `docs/architecture.md`; run `node scripts/check-docs-drift.mjs`.

## P21-02 - deterministic mock wallet adapter

**Phase:** 21; implementation after P21-01.

**Scope:** Add a narrow test-only wallet adapter interface and mock in the
existing SDK boundary, plus offline unit tests and a mock integration example.
Keep provider discovery and real wallet SDKs out of this first task.

**Prerequisites:** P21-01 approved; no external provider dependency requested;
  test-only network fixtures available.

**Dependencies:** P21-01.

**Acceptance criteria:**
- The mock can return deterministic connected, rejected, and signed states.
- The implementation cannot accept or persist a secret seed or private key.
- Tests cover supported-network mismatch, user rejection, malformed signing
  results, and no-submission when authorization is denied.
- No `@stellar/stellar-sdk` import appears outside `packages/stellar`.
- Any public type or command change is documented and checked by existing
  contract snapshots if applicable.

**Verification:** `npm run check`, `npm run build`, and focused Vitest tests;
  no live RPC or Docker is required.

## P22-01 - Soroban scope and future compatibility ADR

**Phase:** 22; planning only.

**Scope:** Reconcile Phase 22 with repository non-goals. Define whether any
future Soroban work is limited to test utilities, metadata, external-tool
orchestration, or contract execution. Separately compare build, test,
deployment, invocation, simulation, and verification responsibilities.

**Future compatibility prerequisite:** Phase 20 gate approved; a maintainer
decision on whether Soroban support is a permitted exception to the
custom-contract non-goal; official API/toolchain versions identified.

**Dependencies:** None, except the explicit scope decision.

**Acceptance criteria:**
- The ADR distinguishes official tooling from Reseed implementation.
- Custom contract deployment/invocation remains prohibited unless an explicit
  approved ADR changes that repository-wide rule.
- Contract and transaction IDs, hashes, evidence, and simulation results are
  never fabricated or conflated.
- It lists protocol, SDK, CLI, Rust, authorization, and testnet compatibility
  risks, including unknowns.
- No Soroban implementation, dependency, contract template, or network
  submission is added.

**Verification:** Review against `AGENTS.md`, `docs/architecture.md`, and the
  official Soroban/SDK references in `docs/roadmap/MASTER_ROADMAP.md`; run
  `node scripts/check-docs-drift.mjs`.

**Future compatibility prerequisite:** No implementation should proceed until
  official tool/API versions and the maintainer scope decision are documented.
  The versions and compatibility status are unverified until reviewed; this is
  not evidence of a current SDK dependency blocker.

## P23-01 - smart account and passkey threat model

**Phase:** 23; planning only.

**Scope:** Produce a security ADR for passkey/WebAuthn and smart-account
boundaries. Separate off-chain authentication, WebAuthn assertions, Stellar
authorization entries, contract accounts, recovery, session, and multi-factor
requirements.

**Prerequisites:** P22-01 scope decision; official protocol and contract
requirements reviewed; a maintainer agrees that smart accounts are in scope.

**Dependencies:** P22-01; P21-01 is advisory for adapter boundaries.

**Acceptance criteria:**
- The ADR defines prohibited assumptions about WebAuthn-to-on-chain identity.
- Recovery, key loss, replay, authorization, and account replacement have
  documented threat cases and no default behavior.
- No cryptographic primitive, policy, or signing API is invented.
- Only maintained/audited library proposals are eligible, with dependency and
  security review criteria.
- Test cases include testnet-only, mismatch, replay, invalid assertion, and
  lockout scenarios.

**Verification:** Security review of the ADR against `SECURITY.md`,
  `docs/security-model.md`, and repository key-hygiene rules; no network code
  or dependency work.

## P24-01 - asset and payment gap inventory

**Phase:** 24; discovery only.

**Scope:** Compare existing classic asset, trustline, SAC, payment, claimable
balance, fee, and evidence behavior to the roadmap. Produce a small design
matrix that identifies verified, partial, unsupported, and unknown items.
This task does not select or implement a first code change.

**Prerequisites:** Phase 20 gate approved; existing limitations and operation
exceptions read; payment opt-in/evidence semantics preserved.

**Dependencies:** P21-01 is not required; P22-01/P23-01 are independent.

**Acceptance criteria:**
- The matrix identifies implemented, partial, unsupported, and unknown items
  with source and test evidence.
- Payment and SAC conclusions distinguish real transaction evidence,
  mock/simulation behavior, unsupported behavior, and unknown status.
- No implementation, public API, dependency, funding behavior, or evidence-policy
  change is included.

**Verification:** Documentation and source review against the implementation
audits. Run `node scripts/check-docs-drift.mjs`; no implementation test or
network execution is required for this discovery task.

## P24-02 - asset or payment implementation follow-up

**Phase:** 24; implementation only after P24-01.

**Scope:** Implement one exact gap from the P24-01 inventory as a separate
reviewable task. The implementation scope must be chosen only after the
inventory identifies a concrete gap and all relevant source, test, and official
documentation evidence is available.

**Prerequisites:** P24-01 accepted; an exact gap and owner-approved scope
selected; the exact repository files and tests identified during task scoping;
official API and protocol requirements reviewed.

**Dependencies:** P24-01.

**Acceptance criteria:**
- The task names one concern, exact affected repository files, migration impact,
  and test locations before implementation begins.
- Real-transaction and mock/simulation behavior are explicitly labeled and cannot
  be conflated.
- Payment completion remains tied to terminal evidence; ordinary reconciliation
  remains honest where ledger evidence is insufficient.
- No funding, payment opt-in, evidence-policy, or network-boundary weakening is
  included.
- Contract and public-API changes use an ADR or contract snapshot review when
  repository policy requires it.

**Verification:** The verification is scoped to the exact implementation task,
  and must include `npm run check`, `npm run build`, focused tests, and
  disposable Quickstart E2E if live behavior is changed.

## P25-01 - public SDK compatibility and integration seam

**Phase:** 25; discovery before implementation.

**Scope:** Inventory package exports and test whether the existing typed APIs
are suitable for an SDK without adding a public API. Define compatibility,
semver, manifest, reconciliation, execution, report, and error-contract rules.

**Prerequisites:** Phase 20 gate approved; stable package names and public
entry-point decisions approved; API and contract snapshot baselines refreshed.

**Dependencies:** P21-01 and P24-01 provide context but are not implementation
  prerequisites for this discovery task. P22/P23 proposals must not leak into
  the SDK contract.

**Acceptance criteria:**
- A compatibility/ADR document lists public versus internal surfaces.
- The design keeps CLI-first operation and optional integrations.
- Programmatic execution preserves evidence, reset, payment opt-in, and
  mainnet-refusal policies.
- No package dependency or public export is introduced by the planning task.
- A separately reviewable implementation task has exact files, tests, migration,
  and contract-snapshot acceptance criteria.

**Verification:** `npm run release:api`, `npm run release:contract`,
  `npm run release:contract:test`, and `node scripts/check-docs-drift.mjs`.

## Selection rules

- Do not select an old wave-backlog item solely from `docs/wave-backlog/INDEX.md`;
  reconcile it against implementation audits first.
- Keep one concern per PR and include tests and documentation.
- Preserve `CONTRIBUTING.md` and `SECURITY.md` guidance.
- Stop and request a scope decision for mainnet, custom contracts, external
  signing, custody, dashboards, Horizon, a database, or a hosted backend.
