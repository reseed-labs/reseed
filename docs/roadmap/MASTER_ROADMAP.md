# RESEED
## Master Engineering Roadmap & Product Development Strategy

| Field | Value |
|---|---|
| **Project** | Reseed |
| **Repository** | https://github.com/reseed-labs/reseed |
| **Organization** | reseed-labs |
| **Document Type** | Master Product & Engineering Roadmap |
| **Roadmap** | Phase 1–20 |
| **Current Status** | Phases 1–8 Merged — Phase 9 Next (see [PROGRESS.md](PROGRESS.md)) |
| **Target Milestone** | Reseed 1.0 |
| **Planning Horizon** | 2027 onward |
| **Document Status** | Approved direction — individual phases require issue/ADR scope |

---

## Approval Record

- Approved as product direction by the Reseed maintainer on 2026-12-12.
- This approval authorizes Phase 3 planning and scoped implementation only.
- Each phase still requires focused GitHub issues, acceptance criteria, and — where a guardrail, CLI contract, manifest schema, or evidence format is affected — an ADR before implementation.
- Phase 4 or later work must not begin until Phase 3 completion criteria are met or a documented exception is approved.

---

# 1. Executive Summary

Reseed is a Stellar developer-infrastructure CLI designed to make test-network environments declarative, deterministic, reproducible and safely manageable.

The long-term vision is to evolve Reseed from its existing deterministic execution engine into a comprehensive Stellar test-environment management toolkit.

The roadmap covers 20 development phases, organized into five generations:

1. Foundation and reliability.
2. Stellar resource coverage.
3. Developer experience.
4. Integrations and production engineering.
5. Ecosystem adoption and stable release.

The ultimate objective is Reseed 1.0: a stable, secure, well-documented and contributor-friendly CLI for managing Stellar test-network fixtures.

This roadmap is a proposed product direction. Individual features must be approved through issue scopes, technical designs and ADRs before implementation.

# 2. Product Vision

## 2.1 Vision Statement

To make Stellar test-environment management predictable, reproducible, transparent and safe for developers.

## 2.2 Mission

Reseed aims to provide developers with a declarative way to define, inspect, plan, apply and verify Stellar test-network environments.

## 2.3 Core Product Principles

- Deterministic planning.
- Ledger-as-source-of-truth reconciliation.
- Explicit execution authorization.
- Safe transaction submission.
- Transparent execution evidence.
- Reliable interruption recovery.
- Strict secret handling.
- Reproducible test environments.
- Clear developer documentation.
- Sustainable open-source maintainership.

## 2.4 Intended Users

- Stellar application developers.
- Soroban ecosystem developers, where supported through the existing scope.
- Stellar test-environment maintainers.
- Developers building automated integration tests.
- Open-source Stellar infrastructure projects.
- CI/CD engineers working with Stellar test networks.

# 3. Current Project Baseline

## 3.1 Phase 1 — Initial Architecture

Status: Complete.

Established the initial project foundation, package boundaries and core architecture.

## 3.2 Phase 2 — Execution Engine

Status: Complete.

The existing implementation includes:

- Declarative manifest handling.
- Manifest validation.
- Deterministic dependency planning.
- Resource reconciliation.
- Stellar RPC integration.
- XDR decoding and transaction construction.
- Signing integration.
- Transaction submission.
- Execution evidence persistence.
- Checkpoint handling.
- Explicit reset recovery.
- Human-readable and JSON CLI output.
- Canonical `reseed apply` command.
- Deprecated `reseed seed` alias.

## 3.3 Existing Architecture

The current three-package architecture must remain the foundation.

### apps/cli

Responsibilities:
- Command parsing.
- User interaction.
- CLI orchestration.
- Input/output.
- Persistence coordination.
- Execution reporting.

### packages/core

Responsibilities:
- Manifest validation.
- Resource modeling.
- Dependency planning.
- Deterministic reconciliation.
- Execution policies.
- Reset detection.

### packages/stellar

Responsibilities:
- Stellar SDK integration.
- RPC interactions.
- XDR operations.
- Transaction construction.
- Signing.
- Transaction submission.

The Stellar SDK must remain isolated inside `packages/stellar`.

# 4. Architectural Guardrails

The following existing constraints remain in force unless explicitly revised through an approved ADR.

| Area | Policy |
|---|---|
| Supported networks | Quickstart, Testnet, Futurenet |
| Mainnet | Unsupported |
| Network interface | RPC-only |
| Horizon | Unsupported |
| Dashboard | Not planned |
| Blockchain indexer | Not planned |
| Custom smart-contract deployment | Unsupported |
| Arbitrary contract execution | Unsupported |
| Stellar SDK imports | `packages/stellar` only |
| Automatic ambiguous transaction resubmission | Prohibited |
| Payment execution | Explicit authorization required |

These constraints are intentional product and security boundaries.

New features must not weaken them.

# 5. Roadmap Overview

| Phase | Name | Priority | Target Generation |
|---|---|---|---|
| 1 | Initial architecture | Complete | Foundation |
| 2 | Execution engine | Complete | Foundation |
| 3 | Engineering hardening | P0 | Foundation |
| 4 | Manifest schema and validation | P0 | Foundation |
| 5 | Contributor and CI experience | P0 | Foundation |
| 6 | Account data management | P1 | Resource coverage |
| 7 | Claimable balance management | P1 | Resource coverage |
| 8 | Signer and threshold convergence | P1 | Resource coverage |
| 9 | Classic operation coverage | P1 | Resource coverage |
| 10 | Manifest profiles and environments | P2 | Developer experience |
| 11 | Advanced planning and preview | P2 | Developer experience |
| 12 | Recovery and evidence management | P1 | Developer experience |
| 13 | Project tooling | P2 | Developer experience |
| 14 | GitHub Actions integration | P2 | Integrations |
| 15 | Package distribution | P1 | Integrations |
| 16 | Compatibility and supply-chain security | P1 | Integrations |
| 17 | Execution reporting | P2 | Integrations |
| 18 | Ecosystem adoption | P1 | Ecosystem |
| 19 | Governance and sustainability | P1 | Ecosystem |
| 20 | Reseed 1.0 | Final | Stable release |

Priority definitions:

- P0: Foundational requirements.
- P1: Important core capabilities.
- P2: Later enhancements.

These are internal planning priorities, not external program ratings.

---

# GENERATION 1 — FOUNDATION AND RELIABILITY

# 6. Phase 3 — Engineering Hardening and Repository Governance

**Priority:** P0 — **Objective:** Strengthen the existing implementation and establish reliable project governance.

## Planned Implementation

1. Resolve the project licensing decision.
2. Add the selected open-source license.
3. Verify the current main-branch baseline.
4. Refresh the wave backlog index.
5. Reconcile existing open GitHub issues.
6. Complete cross-package secret-redaction testing.
7. Strengthen checkpoint I/O edge-case testing.
8. Audit error-code consistency.
9. Verify exit-code behavior.
10. Audit mainnet refusal boundaries.
11. Verify payment authorization enforcement.
12. Review public CLI error messages.
13. Synchronize documentation with implementation.
14. Establish release-readiness checklists.
15. Establish repository maintenance procedures.

## Areas Likely to Change

- `apps/cli/test/`
- `packages/core/test/`
- `packages/stellar/test/`
- `docs/`
- `CONTRIBUTING.md`
- `SECURITY.md`
- `LICENSE`

## Testing Requirements

- Type checking.
- Linting.
- Build verification.
- Unit tests.
- Cross-package regression tests.
- Quickstart E2E.
- Linux CI.
- Windows CI.
- Security-related regression tests.

## Completion Criteria

- No unresolved critical security defects.
- Repository licensing decision completed.
- Backlog reflects the verified project state.
- Public documentation matches current functionality.
- Existing CI checks pass.

---

# 7. Phase 4 — Formal Manifest Schema and Validation Intelligence

**Priority:** P0 — **Objective:** Establish a formal manifest contract and improve developer validation.

## Planned Implementation

1. Publish JSON Schema Draft 2020-12.
2. Add manifest version compatibility rules.
3. Support IDE autocomplete.
4. Improve field-level validation errors.
5. Improve cross-resource reference diagnostics.
6. Add invalid-manifest fixtures.
7. Add schema-to-validator parity tests.
8. Add unsupported-field diagnostics.
9. Document schema evolution rules.
10. Add compatibility tests for future manifest versions.

## Proposed Files

```text
schemas/
  reseed.manifest.v1.schema.json

examples/
  manifests/
    valid-minimal.json
    valid-full.json
    invalid-network.json
    invalid-account-reference.json

packages/core/test/
  json-schema-parity.test.ts
  validation-diagnostics.test.ts
```

## Completion Criteria

- Schema accurately represents the supported manifest contract.
- Schema and runtime validation do not contradict each other.
- Invalid manifests produce actionable errors.
- Examples pass validation.

---

# 8. Phase 5 — Contributor Experience and CI Ecosystem

**Priority:** P0 — **Objective:** Make Reseed easier for independent developers to understand, test and contribute to.

## Planned Implementation

- First-contribution guide.
- Improved issue templates.
- Improved pull-request template.
- Contribution development setup.
- Manifest recipe examples.
- Documentation drift detection.
- Example validation automation.
- GitHub Actions integration design.
- Testing and troubleshooting documentation.
- Contributor-facing architecture overview.

## Proposed Developer Command

```bash
npm run validate:examples
```

## Completion Criteria

- A new contributor can clone the repository.
- A new contributor can install dependencies.
- A new contributor can run checks.
- Example manifests can be validated.
- Contribution instructions are complete.
- CI catches documentation and example inconsistencies.

---

# GENERATION 2 — STELLAR RESOURCE COVERAGE

# 9. Phase 6 — Classic Account Data Management

**Priority:** P1 — **Objective:** Support controlled Stellar account data management.

## Planned Implementation

- DataEntry XDR decoding.
- LedgerKey.data support.
- UTF-8 values.
- Base64 value representation.
- Data entry creation.
- Data entry updates.
- Data entry deletion.
- Ledger-state reconciliation.
- Drift detection.
- Safe handling of missing or incomplete RPC observations.

## Proposed Manifest Concept

```json
{
  "accounts": [
    {
      "name": "registry",
      "data": {
        "project": "reseed",
        "environment": "testnet"
      }
    }
  ]
}
```

This is illustrative syntax, not an approved manifest contract.

## Completion Criteria

- Data entries can be represented declaratively.
- Existing entries are correctly inspected.
- Reconciliation is deterministic.
- Mutations have transaction-specific execution evidence.
- Ambiguous results remain unknown.

---

# 10. Phase 7 — Claimable Balance Management

**Priority:** P1 — **Objective:** Support safe Stellar claimable balance operations.

## Planned Implementation

- Claimable balance XDR decoding.
- Claimant representation.
- Predicate representation.
- LedgerKey support.
- Balance ID handling.
- Creation.
- Claiming.
- Ledger verification.
- Transaction-specific evidence.
- Recovery and ambiguity handling.

## Engineering Challenge

Claimable balance identifiers depend on transaction identity and the Stellar transaction lifecycle.

Reseed must not claim deterministic resource identity without a reliable way to establish the relevant transaction evidence.

## Completion Criteria

- Claimable balance state can be inspected.
- Supported operations have explicit authorization.
- Duplicate or uncertain submissions are not silently retried.
- Recovery behavior is documented and tested.

---

# 11. Phase 8 — Account Signer and Threshold Convergence

**Priority:** P1 — **Objective:** Manage account signer configuration safely.

## Planned Implementation

- Signer inspection.
- Signer addition.
- Signer weight updates.
- Signer removal.
- Threshold management.
- Master weight management.
- Safe operation ordering.
- Self-lockout prevention.
- Configuration verification.

## Completion Criteria

- Existing signer state is correctly inspected.
- Planned changes are deterministic.
- Threshold updates preserve safe execution.
- Account lockout scenarios are detected.
- Final state is verified against ledger observations.

---

# 12. Phase 9 — Classic Stellar Operation Coverage

**Priority:** P1 — **Objective:** Expand supported classic Stellar operations in a controlled manner.

## Potential Operation Coverage

- Create account.
- Payment.
- Change trust.
- Manage data.
- Set options.
- Create claimable balance.
- Claim claimable balance.
- Manage offer.

Each operation must have:

1. Manifest representation.
2. Validation.
3. Ledger inspection.
4. Deterministic planning.
5. Execution policy.
6. Transaction construction.
7. Submission handling.
8. Recovery behavior.
9. Regression tests.
10. Documentation.

## Completion Criteria

Only operations that meet all ten requirements may be advertised as supported.

SDK capability alone does not establish product support.

---

# GENERATION 3 — DEVELOPER EXPERIENCE

# 13. Phase 10 — Manifest Profiles and Reusable Environments

**Priority:** P2 — **Objective:** Enable developers to define reusable environment configurations.

## Planned Implementation

- Base manifests.
- Environment-specific overlays.
- Reusable profiles.
- Variable substitution.
- Manifest imports.
- Shared resource definitions.
- Deterministic merge rules.
- Profile validation.
- Explicit network selection.

## Proposed Directory Structure

```text
reseed-project/
  reseed.json
  manifests/
    base.json
    accounts.json
    assets.json
  environments/
    local.json
    testnet.json
    futurenet.json
```

## Completion Criteria

- Profile resolution is deterministic.
- Conflicting definitions are rejected or handled by documented rules.
- Network selection remains explicit.
- Resolved manifests can be inspected.
- Secrets are not exposed through variable substitution.

---

# 14. Phase 11 — Advanced Planning and Execution Preview

**Priority:** P2 — **Objective:** Make execution plans more transparent and understandable.

## Planned Implementation

- Dependency explanations.
- Resource-level change summaries.
- Transaction count summaries.
- Required funding summaries.
- Operation grouping.
- Risk classification.
- Before-and-after state summaries.
- Improved terminal output.
- Machine-readable planning output.

## Example Output

```text
RESEED EXECUTION PLAN

Network: Quickstart

[1] Create account: alice
[2] Create account: bob
[3] Configure trustline: alice -> USD
[4] Execute payment: alice -> bob

Risk:
  2 account mutations
  1 trustline mutation
  1 explicitly authorized payment

Total planned operations: 4
```

## Completion Criteria

- Preview matches actual planned operations.
- No transaction is submitted during preview.
- Risk information is accurate.
- Human-readable and JSON representations are consistent.

---

# 15. Phase 12 — Advanced Recovery and Evidence Management

**Priority:** P1 — **Objective:** Improve investigation and recovery of interrupted execution.

## Planned Implementation

- Versioned evidence-store format.
- Evidence-store migrations.
- Recovery diagnostics.
- Interrupted execution detection.
- Corruption detection.
- Transaction lineage inspection.
- Recovery reports.
- Read-only recovery preview.
- Explicit recovery decisions.
- Recovery regression tests.

## Proposed Command Concepts

```bash
reseed inspect --evidence-store evidence.json

reseed recover --dry-run \
  --evidence-store evidence.json
```

These commands require formal CLI design before implementation.

## Non-Negotiable Safety Rules

- No automatic resubmission after ambiguous submission.
- No assumption that missing transaction evidence proves no submission occurred.
- No automatic checkpoint promotion after incomplete execution.
- No silent recovery from corrupted evidence.
- No hidden retry of potentially mutating operations.

## Completion Criteria

- Interrupted runs can be investigated.
- Recovery decisions are transparent.
- Evidence-store migrations are tested.
- Unsafe automatic recovery is prohibited.

---

# 16. Phase 13 — Manifest and Project Tooling

**Priority:** P2 — **Objective:** Improve project creation, diagnosis and inspection.

## Potential Commands

```bash
reseed init
reseed doctor
reseed explain
reseed inspect
```

## Responsibilities

| Command | Purpose |
|---|---|
| init | Generate a safe starter project |
| doctor | Diagnose local environment prerequisites |
| explain | Explain validation and planning results |
| inspect | Read-only inspection of execution evidence |

## Additional Capabilities

- Starter project templates.
- Manifest generation helpers.
- Example generators.
- Configuration diagnostics.
- Improved onboarding.
- Stable command documentation.

## Completion Criteria

Each command must have a distinct user need, stable contract, tests and documentation.

---

# GENERATION 4 — INTEGRATIONS AND PRODUCTION ENGINEERING

# 17. Phase 14 — GitHub Actions and CI Integration

**Priority:** P2 — **Objective:** Integrate Reseed into automated developer workflows.

## Planned Implementation

- Manifest validation action.
- Plan preview in pull requests.
- Example manifest verification.
- Testnet integration workflow.
- CI-friendly summaries.
- Action version pinning.
- Secure workflow input handling.
- Reusable validation jobs.

## Safety Policy

Automated workflows must default to offline validation and planning.

Live network mutations must require explicit authorization and deliberate configuration.

## Completion Criteria

- Action is versioned.
- Inputs are validated.
- Logs do not expose secrets.
- Offline behavior is safe by default.
- Integration tests pass.

---

# 18. Phase 15 — Package Distribution and Release Engineering

**Priority:** P1 — **Objective:** Make Reseed installable and distributable.

## Planned Implementation

- Publishable CLI package.
- Workspace package distribution strategy.
- Dependency bundling.
- Semantic versioning.
- npm publishing workflow.
- Release tags.
- Changelog generation.
- Build verification.
- Release provenance where supported.
- Installation tests.
- Upgrade documentation.

## Proposed User Experience

```bash
npm install -g @reseed/cli

reseed --version
reseed doctor
```

The package name is provisional and must be checked before publication.

## Completion Criteria

- Clean installation works.
- Published package contains the required runtime files.
- Versioning is documented.
- Release process is repeatable.
- Package provenance and dependency risks are reviewed.

---

# 19. Phase 16 — Compatibility and Supply-Chain Security

**Priority:** P1 — **Objective:** Strengthen long-term runtime compatibility and dependency integrity.

## Planned Implementation

- Node.js compatibility matrix.
- Stellar SDK upgrade testing.
- Scheduled dependency audits.
- Lockfile integrity checks.
- SBOM generation.
- Dependency review.
- Release provenance.
- Reproducible build checks.
- Compatibility canary workflows.
- Security regression tests.

## Completion Criteria

- Supported runtime versions are documented.
- Dependency updates are reviewed.
- Security advisories are handled consistently.
- Release artifacts are traceable.
- Compatibility regressions are detected.

---

# 20. Phase 17 — Execution Reports and Observability

**Priority:** P2 — **Objective:** Improve transparency of execution results.

## Planned Implementation

- Structured execution reports.
- Resource-level result summaries.
- Transaction evidence summaries.
- Recovery reports.
- Timing information.
- Failure diagnostics.
- JSON output improvements.
- Exportable execution records.
- CI-friendly reporting.

## Example Report

```text
RESEED RUN REPORT

Network: Testnet
Result: PARTIAL

Accounts:
  3 verified

Trustlines:
  2 verified

Payments:
  1 confirmed
  1 unknown

Checkpoint:
  Not promoted

Next action:
  Investigate the ambiguous transaction
  before attempting further mutations.
```

## Completion Criteria

- Reports reflect verified evidence.
- Unknown results are never represented as confirmed success.
- Reports do not expose sensitive material.
- Output is suitable for human and CI consumption.

This phase remains CLI-first and does not introduce a dashboard or indexer.

---

# GENERATION 5 — ECOSYSTEM AND STABLE PRODUCT

# 21. Phase 18 — Stellar Developer Ecosystem Adoption

**Priority:** P1 — **Objective:** Make Reseed useful to developers outside its original development team.

## Planned Implementation

- Public example collections.
- Tested Stellar test fixtures.
- Tutorials.
- Integration guides.
- Community-maintained recipes.
- Developer feedback programme.
- External project integrations.
- Contributor recognition.
- Technical demonstrations.
- Adoption documentation.

## Proposed Example Categories

```text
examples/
  account-management/
  token-issuance/
  trustlines/
  payment-testing/
  multisig/
  claimable-balances/
  reset-recovery/
```

Examples must only cover functionality that is actually supported.

## Completion Criteria

- Examples are tested.
- Tutorials are reproducible.
- External developers can provide feedback.
- Adoption claims are supported by evidence.
- External integrations do not weaken security boundaries.

---

# 22. Phase 19 — Governance and Sustainability

**Priority:** P1 — **Objective:** Establish sustainable open-source project maintenance.

## Planned Implementation

- Public governance policy.
- Maintainer responsibilities.
- Release support policy.
- Compatibility guarantees.
- Deprecation policy.
- Contributor onboarding programme.
- Security disclosure process.
- RFC process.
- Public roadmap.
- Community issue triage.
- Contribution review expectations.

## Completion Criteria

- Maintainer responsibilities are documented.
- Contribution expectations are transparent.
- Security reports have a clear process.
- Releases follow documented policies.
- The project has a credible sustainability plan.

---

# 23. Phase 20 — Reseed 1.0 Stable Release

**Priority:** Final milestone.

## Objective

Deliver a stable, secure, documented and distributable Stellar test-environment management toolkit.

## Release Requirements

### Manifest Stability

- Stable manifest contract.
- Formal schema.
- Version compatibility.
- Migration documentation.

### CLI Stability

- Stable command behavior.
- Documented exit codes.
- Predictable output.
- Clear error messages.

### Execution Reliability

- Deterministic planning.
- Ledger-based verification.
- Transaction-specific evidence.
- Safe recovery.
- Reliable checkpoint handling.

### Security

- Secret redaction.
- Explicit authorization.
- Safe transaction submission.
- No automatic ambiguous resubmission.
- Security disclosure process.

### Testing

- Unit tests.
- Integration tests.
- E2E tests.
- Cross-platform CI.
- Regression tests.
- Compatibility tests.

### Distribution

- Published package.
- Versioned releases.
- Installation verification.
- Upgrade documentation.

### Community

- Contributor documentation.
- Governance policy.
- Tested examples.
- Maintainer procedures.
- External feedback.

## Final Product Statement

**Reseed 1.0 — Deterministic Stellar development environments.**

A dependable CLI toolkit for declaring, planning, reconciling, executing and verifying Stellar test-network fixtures.

---

# 24. Proposed Future Repository Structure

This is an illustrative target architecture. It does not require an immediate directory migration.

```text
reseed/
│
├── apps/
│   └── cli/
│       ├── src/
│       │   ├── commands/
│       │   ├── io/
│       │   ├── output/
│       │   └── orchestration/
│       └── test/
│
├── packages/
│   ├── core/
│   │   ├── src/
│   │   │   ├── manifest/
│   │   │   ├── planner/
│   │   │   ├── reconciler/
│   │   │   ├── handlers/
│   │   │   ├── recovery/
│   │   │   └── diagnostics/
│   │   └── test/
│   │
│   └── stellar/
│       ├── src/
│       │   ├── rpc/
│       │   ├── xdr/
│       │   ├── transactions/
│       │   ├── signing/
│       │   └── networks/
│       └── test/
│
├── schemas/
├── examples/
│   ├── manifests/
│   ├── recipes/
│   └── projects/
│
├── docs/
│   ├── architecture/
│   ├── adr/
│   ├── security/
│   ├── guides/
│   ├── roadmap/
│   └── releases/
│
├── scripts/
├── .github/
│   ├── workflows/
│   ├── ISSUE_TEMPLATE/
│   └── actions/
│
├── AGENTS.md
├── CONTRIBUTING.md
├── SECURITY.md
├── LICENSE
└── README.md
```

Architecture changes must be incremental and justified by implementation needs.

---

# 25. Phase Completion and Engineering Governance

Every phase must follow the same engineering lifecycle.

## Required Phase Workflow

1. Define the problem.
2. Verify the current implementation.
3. Review AGENTS.md and relevant ADRs.
4. Identify dependencies.
5. Define scope and non-goals.
6. Create focused GitHub issues.
7. Establish acceptance criteria.
8. Design the implementation.
9. Implement in small PRs.
10. Add regression tests.
11. Run the required CI checks.
12. Review the complete diff.
13. Update documentation.
14. Verify the merged implementation.
15. Perform a phase completion audit.

## PR Standards

Every pull request must include:

- Problem being solved.
- Implementation summary.
- Exact changed files.
- Tests executed.
- CI results.
- Security considerations.
- Documentation updates.
- Explicit out-of-scope items.

No phase is considered complete merely because code has been committed.

---

# 26. Testing Strategy

The project should progressively strengthen testing across five layers.

| Testing Layer | Purpose |
|---|---|
| Unit tests | Individual module behavior |
| Contract tests | Stable public interfaces |
| Integration tests | Inter-package behavior |
| E2E tests | Real supported network workflows |
| Security tests | Authorization, redaction and recovery boundaries |

Testing should include:

- Valid manifests.
- Invalid manifests.
- Missing resources.
- Existing resources.
- Conflicting resource states.
- RPC failures.
- Timeouts.
- Interrupted execution.
- Duplicate submission risk.
- Unknown transaction outcomes.
- Corrupted checkpoint files.
- Reset detection.
- Secret leakage prevention.
- Cross-platform filesystem behavior.

The goal is not simply to maximize test count. It is to cover meaningful failure modes.

# 27. Estimated Development Timeline

These are preliminary planning estimates, not committed release dates.

| Generation | Phases | Estimated Engineering Effort |
|---|---|---:|
| Foundation | 3–5 | 5 developer-weeks |
| Resource coverage | 6–9 | 10 developer-weeks |
| Developer experience | 10–13 | 9 developer-weeks |
| Integrations | 14–17 | 9 developer-weeks |
| Ecosystem and release | 18–20 | 7 developer-weeks |

Indicative overall horizon: approximately 9–16 calendar months for a primarily solo-maintained project, depending on feature complexity, contributor participation and testing requirements.

Actual scheduling must be revised after technical discovery.

# 28. Project Success Metrics

These are proposed internal metrics, not Drips eligibility requirements.

## Engineering

- All supported operations have regression coverage.
- No known unresolved critical security defects.
- CI passes on supported platforms.
- Documented behavior matches implementation.
- Recovery behavior is verifiable.

## Developer Experience

- A new developer can install and validate Reseed.
- Manifest examples pass automated checks.
- CLI errors are actionable.
- Contributor instructions are reproducible.

## Community

- Genuine external contributors.
- Meaningful issue discussions.
- Independent PR reviews.
- Regular maintenance activity.
- Documented external feedback.

## Release

- Stable manifest contract.
- Stable CLI contract.
- Repeatable package publishing.
- Compatibility documentation.
- Clear upgrade and security policies.

# 29. Explicit Non-Goals

The following features are excluded from this roadmap:

- Mainnet support.
- Horizon integration.
- Blockchain indexing.
- Dashboard development.
- Custom smart-contract deployment.
- Arbitrary smart-contract execution.
- Unrestricted external plugin execution.
- Automatic resubmission of ambiguous transactions.
- Hidden or implicit payment authorization.

Any proposed change to these boundaries requires a separate product and security review.

# 30. Immediate Next Steps

Before starting Phase 3 implementation:

1. Verify the latest main-branch SHA and working-tree status.
2. Re-read AGENTS.md and relevant ADRs.
3. Audit all open issues.
4. Verify the status of existing PRs.
5. Resolve the licensing decision.
6. Refresh the backlog baseline.
7. Create the Phase 3 master tracking issue.
8. Split Phase 3 into small, independently reviewable issues.
9. Start with the highest-priority security and reliability work.

Do not begin Phase 4 or later feature implementation until the relevant Phase 3 foundation work is complete or explicitly accepted as a documented exception.

---

# 31. Final Product Direction

Reseed should grow through deliberate engineering rather than feature accumulation.

The 20-phase roadmap establishes a path from the completed Phase 2 execution engine to a stable 1.0 developer tool.

The central priorities remain:

- Safety over convenience.
- Determinism over hidden behavior.
- Verified evidence over assumptions.
- Clear contracts over implicit configuration.
- Genuine contributors over artificial activity.
- Sustainable engineering over rushed milestones.

**Long-term vision:**

Build a trusted, developer-friendly and sustainable open-source tool that makes Stellar test-environment management more predictable and reproducible.

**Reseed — Declare it. Plan it. Apply it. Verify it.**

---

*Document ownership: Reseed Maintainer Team* — *Status: Approved direction — individual phases require technical approval before implementation.*
