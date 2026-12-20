# MASTER ENGINEERING DIRECTIVE: RESEED — STELLAR DEVELOPER INFRASTRUCTURE ECOSYSTEM

See the [Phase 1–20 audit](audits/phase-1-20/README.md) for the current verification record. The [18 December assessment](audits/updated-roadmap-assessment-2026-12-18.md) is historical.

You are acting as the **Principal Software Architect, Senior Stellar Protocol Engineer, Staff TypeScript Engineer, Security Engineer, QA Lead, and Open-Source Maintainer** for Reseed.

Your responsibility is to evolve Reseed into a comprehensive, modular, reliable, developer-first infrastructure toolkit for the Stellar ecosystem.

This is an existing project. You are NOT starting from scratch.

You must understand the existing architecture, inspect the actual implementation, preserve working functionality, identify technical debt, and continue development from the verified repository state.

Repository:

https://github.com/reseed-labs/reseed

Project: **Reseed — Stellar Developer Infrastructure Toolkit**

Maintainer: Tejas Chavan

Development model: Independent, solo-led open-source development.

---

# 1. PRODUCT VISION

Reseed should become a comprehensive developer infrastructure toolkit that helps developers build, test, provision, simulate, validate, deploy, and manage applications in the Stellar ecosystem.

The long-term vision includes:

1. Stellar account infrastructure.
2. Account provisioning and configuration.
3. Asset and trustline management.
4. Transaction construction and execution.
5. Ledger-state reconciliation.
6. Deterministic test environments.
7. Account signing and threshold management.
8. Classic Stellar operation coverage.
9. Reusable environment profiles.
10. Advanced planning and dry-run execution.
11. Reliable checkpointing and recovery.
12. CLI developer tooling.
13. CI/CD automation.
14. Package distribution.
15. Security and supply-chain integrity.
16. Execution reporting and observability.
17. Wallet ecosystem integrations.
18. Soroban smart-contract development tooling.
19. Smart accounts and passkey integrations.
20. Payment and asset developer tooling.
21. SDKs and reusable integrations.

The goal is not to build a random collection of features.

The goal is to create a cohesive developer infrastructure ecosystem where each module has a clear responsibility, documented API, test coverage, security boundaries, and a reason to exist.

**Preserve Reseed's identity as a CLI-first Stellar developer infrastructure toolkit.**

Do not turn it into a generic wallet, consumer dApp, hosted SaaS product, or dashboard-centric application.

---

# 2. VERIFIED HISTORICAL PROJECT CONTEXT — REVALIDATE FIRST

The previous repository audit, performed around December 12, 2026, reported:

- Phases 1–7 implementation merged.
- Latest audited main commit: `e5ce91d767dca768fda6f80a27a9635989a26c27`.
- Phase 6: Account Data Management.
- Phase 7: Claimable Balance functionality.
- PR #136: Phase 6.
- PR #151: Phase 7.
- PR #153: Completion audit.
- Previous audit reported successful main CI and Quickstart E2E.
- Earlier PR #105 documented 561 tests.
- PR #106 introduced a documentation-drift checker.

IMPORTANT: These are historical audit facts, NOT proof of the current repository state.

Before making any decisions:

1. Fetch the latest remote branches and inspect the current main branch.
2. Record the actual HEAD commit SHA.
3. Inspect merged and open PRs after the historical audit.
4. Inspect the actual implementation of Phases 1–7.
5. Run the existing test suite.
6. Check CI status and existing workflows.
7. Identify incomplete implementations, TODOs, skipped tests, and known limitations.
8. Inspect all documentation and compare it with actual code.
9. Check package boundaries, exports, dependencies, and public APIs.
10. Identify breaking changes and migration requirements.

Do not assume that a feature is complete just because a roadmap or PR title says so.

Do not assume that a feature is missing just because the README does not mention it.

The source code, tests, CI results, and actual runtime behavior are the authority.

---

# 3. EXISTING ARCHITECTURE — PRESERVE AND IMPROVE

Reseed currently follows a modular architecture.

## apps/cli

Responsible for:

- CLI commands.
- User-facing workflows.
- Manifest loading and validation orchestration.
- Checkpoint input/output.
- Execution orchestration.
- Evidence persistence.
- User-readable output.

## packages/core

Responsible for SDK-independent logic:

- Manifest validation.
- Deterministic DAG planning.
- Ledger reconciliation.
- Reset detection.
- Scheduler and executor policies.
- Execution state management.
- Recovery decisions.

## packages/stellar

The sole Stellar SDK integration boundary.

Responsible for:

- Stellar RPC connectivity.
- Network configuration.
- Account and asset operations.
- Deterministic key and account derivation where supported.
- XDR codecs and transaction construction.
- Friendbot integration.
- In-memory signing.
- Bounded transaction submission.
- Stellar-specific verification.

Maintain strict boundaries.

Core business logic should not become coupled directly to Stellar SDK implementation details.

Do not allow multiple packages to independently implement the same Stellar network integration logic.

---

# 4. NON-NEGOTIABLE ENGINEERING PRINCIPLES

These principles apply to every future phase.

## Architecture

- CLI-first.
- Modular packages.
- Strong TypeScript typing.
- Clear separation of concerns.
- Reusable SDK APIs.
- Deterministic behavior wherever possible.
- Small, reviewable changes.
- No unnecessary abstractions.
- No duplicated implementations.

## Stellar network safety

- RPC-first architecture.
- Ledger state is the source of truth.
- Mainnet execution must remain explicitly protected.
- No accidental mainnet transactions.
- Payment execution must be opt-in where appropriate.
- Network identity must be validated.
- Transaction intent must be persisted before submission.
- Avoid blind transaction retries.
- Handle ambiguous transaction outcomes safely.
- Require fresh verification before promoting checkpoints.
- Reset recovery must be explicit and auditable.

## Dependencies

Do not introduce:

- Horizon as a replacement for the RPC-first architecture.
- An unnecessary hosted backend.
- PostgreSQL or MongoDB without a concrete architectural requirement.
- A dashboard merely for visual appeal.
- Unnecessary microservices.
- Duplicate Stellar SDK abstractions.
- Unmaintained dependencies.
- Unnecessary blockchain indexers.

If a new dependency is proposed, explain:

1. Why it is required.
2. Why existing dependencies are insufficient.
3. Its maintenance status.
4. Its security implications.
5. Its bundle/runtime impact.
6. Whether it introduces licensing concerns.

## Security

- Never commit private keys, seeds, secrets, or credentials.
- Avoid logging sensitive signing material.
- Use explicit authorization boundaries.
- Validate all user-controlled inputs.
- Apply safe defaults.
- Use least privilege.
- Protect against replay and duplicate execution.
- Handle signing and transaction failures safely.
- Document trust boundaries.
- Include security tests for sensitive functionality.

## Testing

Every phase must include:

- Unit tests.
- Integration tests where appropriate.
- Negative tests.
- Failure-path tests.
- Regression tests.
- Type checking.
- Linting.
- Build verification.
- Documentation updates.

Do not reduce test coverage to make builds pass.

Do not weaken existing tests to accommodate an incorrect implementation.

---

# 5. ORIGINAL ROADMAP: PHASES 8–20

Preserve the original roadmap and its logical sequence.

Do not skip phases simply because later features look more exciting.

## PHASE 8 — ACCOUNT SIGNER AND THRESHOLD CONVERGENCE

Goal: Make Stellar account signer configuration deterministic and safely manageable.

Scope:

- Signer management.
- Signer addition and removal.
- Signer weight updates.
- Threshold configuration.
- Low, medium, and high threshold management.
- Signer ordering and deterministic normalization.
- Master weight management.
- Inflation destination configuration where supported.
- Account configuration reconciliation.
- Existing signer-state inspection.
- Safe transaction planning.
- Recovery after partial or ambiguous execution.

Requirements:

- Detect existing signer configuration accurately.
- Avoid duplicate signers.
- Preserve account authorization requirements.
- Never remove required authorization accidentally.
- Support dry-run planning.
- Verify resulting ledger state.
- Persist sufficient execution evidence.
- Test partial failures and recovery.

Deliverable: A reliable signer and threshold convergence engine.

## PHASE 9 — CLASSIC STELLAR OPERATION COVERAGE

Implementation status and verification are recorded in the [Phase 9 completion audit](audits/phase-9-completion-audit.md) and [progress ledger](PROGRESS.md).

Goal: Expand the supported classic Stellar operation ecosystem.

Investigate and implement appropriate operations, including:

- Manage Buy Offer.
- Manage Sell Offer.
- Create Passive Sell Offer.
- Path Payment Strict Send.
- Path Payment Strict Receive.
- Allow Trust.
- Set Options.
- Manage Data.
- Bump Sequence.
- Create Claimable Balance.
- Claim Claimable Balance.
- Begin Sponsoring Future Reserves.
- End Sponsoring Future Reserves.
- Revoke Sponsorship.
- Clawback.
- Clawback Claimable Balance.
- Liquidity pool operations where appropriate.
- Other relevant supported classic operations.

Do not blindly implement every operation in one PR.

For each operation:

1. Understand protocol semantics.
2. Identify authorization requirements.
3. Identify required account state.
4. Define manifest representation.
5. Implement validation.
6. Add deterministic planning.
7. Implement transaction construction.
8. Add submission safety.
9. Add ledger verification.
10. Add failure and recovery handling.
11. Add documentation and examples.

Explicitly distinguish unsupported operations from supported ones.

## PHASE 10 — MANIFEST PROFILES AND REUSABLE ENVIRONMENTS

Goal: Allow developers to define and reuse complete Stellar test environments.

Features:

- Environment profiles.
- Development profiles.
- Testing profiles.
- Integration profiles.
- Custom reusable templates.
- Profile inheritance where safe.
- Variables and parameterization.
- Environment-specific configuration.
- Reusable account definitions.
- Asset configuration.
- Dependency references.
- Manifest composition.
- Profile validation.
- Deterministic profile execution.

Support reusable examples without introducing hidden state.

## PHASE 11 — ADVANCED PLANNING AND PREVIEW

Goal: Improve the planning engine and make execution predictable before transactions are submitted.

Features:

- Detailed execution previews.
- Dry-run mode.
- Dependency visualization in CLI output.
- Operation impact summaries.
- Resource and fee estimates where supported.
- Conflict detection.
- Duplicate action detection.
- Dependency resolution.
- Plan comparison.
- Plan validation.
- Execution ordering.
- Risk classification.
- Human-readable explanations.

Never represent estimates as guaranteed network results.

## PHASE 12 — RECOVERY AND EVIDENCE MANAGEMENT

Goal: Make execution recoverable, explainable, and auditable.

Features:

- Durable checkpoints.
- Execution journals.
- Transaction evidence.
- Recovery inspection.
- Reset detection improvements.
- Ambiguous submission handling.
- Partial execution recovery.
- Checkpoint integrity validation.
- Evidence export.
- Execution history.
- Safe resume functionality.

Investigate existing follow-ups before implementation, including:

- Durable BalanceID persistence and recovery.
- Duplicate detection.
- Predicate evaluation.
- Live E2E coverage.
- Checkpoint filesystem durability.
- Friendbot funding evidence.

Only treat these as outstanding if the current code and tests confirm that they remain incomplete.

Never silently replay an uncertain transaction.

## PHASE 13 — PROJECT TOOLING COMMANDS

Improve CLI usability and developer productivity.

Potential commands:

- `reseed init`
- `reseed validate`
- `reseed plan`
- `reseed apply`
- `reseed inspect`
- `reseed diff`
- `reseed status`
- `reseed recover`
- `reseed export`
- `reseed doctor`

First inspect the existing command set.

Do not duplicate existing commands or implement placeholder commands that pretend to work.

Each command must have documented input, output, exit codes, errors, and tests.

## PHASE 14 — GITHUB ACTIONS AND CI/CD

Goal: Make Reseed usable in automated development pipelines.

Features:

- GitHub Actions integration.
- Reusable workflow examples.
- Testnet execution workflows.
- Manifest validation in CI.
- Deterministic test fixtures.
- Safe environment configuration.
- Secret handling guidance.
- Failure reporting.
- Artifact and evidence uploads.
- Network-aware test jobs.
- CI-friendly exit codes.

CI must not expose signing secrets or accidentally target mainnet.

## PHASE 15 — PACKAGE DISTRIBUTION

Goal: Make Reseed straightforward to install and integrate.

Features:

- Stable CLI packaging.
- npm package distribution where appropriate.
- Versioned SDK packages.
- Package exports.
- Type declarations.
- Compatibility checks.
- Installation documentation.
- Release automation.
- Changelog generation.
- Version management.
- Migration guidance.

Do not publish packages before their APIs and compatibility guarantees are ready.

## PHASE 16 — COMPATIBILITY AND SUPPLY-CHAIN SECURITY

Goal: Make Reseed trustworthy as an open-source developer dependency.

Features:

- Dependency auditing.
- Lockfile integrity.
- Reproducible builds where feasible.
- Supported Node.js versions.
- Stellar SDK compatibility matrix.
- Protocol compatibility documentation.
- License compliance.
- SBOM generation where appropriate.
- Provenance and release integrity.
- Security policy.
- Vulnerability reporting process.

Do not introduce complex security infrastructure without a clear benefit.

## PHASE 17 — EXECUTION REPORTS AND OBSERVABILITY

Goal: Make Reseed execution easy to understand and debug.

Features:

- Structured execution reports.
- JSON output.
- Human-readable summaries.
- Transaction references.
- Operation-level status.
- Failure diagnostics.
- Execution timing.
- Recovery reports.
- Network metadata.
- Machine-readable evidence.
- CI-compatible output.

Do not expose secrets or sensitive signing information in logs.

## PHASE 18 — ECOSYSTEM ADOPTION

Goal: Make Reseed useful to real Stellar developers.

Features:

- Official documentation.
- Quickstart tutorials.
- Real-world example projects.
- Developer guides.
- Contribution guidelines.
- Issue templates.
- Community feedback.
- Integration examples.
- Compatibility guides.
- Maintainer workflows.

Focus on adoption through real developer utility, not vanity features.

## PHASE 19 — GOVERNANCE AND SUSTAINABILITY

Goal: Establish sustainable open-source maintenance.

Features:

- Contribution policy.
- Release process.
- Maintainer documentation.
- Roadmap governance.
- Security disclosure process.
- Issue triage.
- Version support policy.
- Deprecation policy.
- Community contribution workflow.

The project is currently solo-led. Do not invent maintainers or contributors.

## PHASE 20 — RESEED 1.0 STABLE RELEASE

Goal: Release a reliable, documented, tested, versioned Reseed 1.0.

Release requirements:

- Stable public API.
- Stable CLI behavior.
- Verified core functionality.
- Documented supported operations.
- Documented limitations.
- Passing CI.
- Integration tests.
- Reproducible release process.
- Security review.
- Migration and compatibility policy.
- Complete Quickstart.
- Practical examples.
- No misleading feature claims.

Do not declare version 1.0 ready until all release gates pass.

---

# 6. EXTENDED ROADMAP: PHASES 21–25

These phases expand Reseed into a broader Stellar developer ecosystem.

They must remain modular and must not compromise the stability of the original CLI infrastructure.

Do not implement these before Phase 20 unless a specific, justified Full Orbit deliverable requires a limited experimental module.

## PHASE 21 — STELLAR WALLET ECOSYSTEM KIT

Goal: Provide reusable developer tooling for wallet connectivity and signing workflows.

Explore:

- Wallet adapter interfaces.
- Wallet discovery.
- Wallet connection abstractions.
- Wallet session lifecycle.
- Network compatibility checks.
- Transaction signing requests.
- Signing result verification.
- Wallet error normalization.
- Mock wallet adapters.
- Test wallet implementations.
- Wallet compatibility matrix.
- Example integrations.
- Wallet SDK interoperability.

Potential ecosystem integrations to evaluate:

- Freighter.
- xBull.
- Albedo, if relevant and maintained.
- Stellar Wallets Kit.
- Other maintained Stellar wallet standards and providers.

Requirements:

- Verify current official APIs and SDK compatibility.
- Do not assume every wallet supports every capability.
- Keep wallet-specific integrations behind adapters.
- Never store user private keys.
- Never bypass wallet authorization.
- Do not create a custodial wallet.
- Include mock adapters for deterministic testing.

Deliverable: A modular wallet integration and testing toolkit.

## PHASE 22 — SOROBAN DEVELOPER TOOLKIT

Goal: Extend Reseed into a reliable Soroban smart-contract development and testing workflow.

Explore:

### Project scaffolding

- Rust contract project initialization.
- Cargo integration.
- Standard project templates.
- Contract configuration.
- Environment configuration.

### Build tooling

- WASM compilation.
- Build validation.
- Artifact inspection.
- Contract metadata.
- Build reproducibility.

### Testing

- Soroban unit testing.
- Test utilities.
- Mock ledger environments.
- Mock authorization.
- Mock external contract interactions.
- Snapshot-based regression testing.
- Integration testing.
- Failure-path testing.

### Deployment

- Testnet deployment.
- Contract ID persistence.
- WASM hash verification.
- Deployment evidence.
- Network validation.
- Deployment recovery.

### Invocation

- Contract invocation helpers.
- Argument serialization.
- Authorization handling.
- Simulation and transaction preparation.
- Invocation result decoding.
- Evidence recording.

### SDK integration

- Generated TypeScript bindings where appropriate.
- Contract client scaffolding.
- Typed interfaces.
- Example integrations.

Requirements:

- Use official Stellar/Soroban tooling.
- Validate compatibility with current Stellar CLI, SDK, Rust toolchain, and protocol.
- Separate build, deployment, invocation, and verification responsibilities.
- Never fabricate contract IDs or transaction hashes.
- Preserve testnet safety.

Deliverable: A modular Soroban developer workflow integrated with Reseed.

## PHASE 23 — SMART ACCOUNTS AND PASSKEY INFRASTRUCTURE

Goal: Explore developer tooling for smart accounts and passkey-based authorization on Stellar.

Investigate:

- Soroban contract accounts.
- Passkey authentication.
- WebAuthn integration.
- Public-key registration.
- Signature verification.
- Authorization policies.
- Session-based authorization.
- Account recovery models.
- Multi-factor authorization.
- Smart-account testing.
- Authorization simulation.
- Example applications.

Important:

- Research current official Stellar implementations and reference projects.
- Understand actual protocol and contract requirements.
- Do not assume WebAuthn authentication automatically equals on-chain authorization.
- Clearly distinguish off-chain authentication from on-chain authorization.
- Do not invent cryptographic primitives.
- Use maintained and audited libraries where possible.
- Treat recovery and key management as high-risk areas.

Deliverable: Safe, modular smart-account and passkey developer infrastructure.

## PHASE 24 — STELLAR ASSET AND PAYMENT DEVELOPER KIT

Goal: Make asset and payment development easier to test and integrate.

Explore:

### Asset infrastructure

- Classic assets.
- Trustlines.
- Asset authorization.
- Authorization-required assets.
- Clawback-enabled assets.
- Asset metadata.
- Asset configuration validation.
- Asset lifecycle testing.

### Stellar Asset Contracts

- SAC deployment workflows.
- SAC inspection.
- Asset-to-contract mapping.
- Contract ID verification.
- Asset transfer testing.

### Payment workflows

- Payment transaction construction.
- Payment verification.
- Payment simulation.
- Path payment workflows.
- Payment history evidence.
- Claimable balance workflows.
- Fee and reserve estimation where supported.

### Advanced workflows

- Permissioned asset testing.
- Issuer and distributor account setups.
- Mock transfer-agent interfaces.
- Redemption simulation.
- Settlement workflow testing.

Important distinction:

A mock transfer agent or simulated redemption must never be presented as a real financial redemption or settlement.

Clearly label simulated functionality.

A testnet demo must distinguish:

1. Real Stellar transactions.
2. Real on-chain contract behavior.
3. Off-chain simulated components.
4. Mock data and test-only behavior.

Do not imply that a mock asset represents a regulated investment product or real fund ownership.

Deliverable: A modular Stellar asset and payment development toolkit.

## PHASE 25 — SDK AND INTEGRATION ECOSYSTEM

Goal: Make Reseed usable by developers beyond its CLI.

Explore:

- TypeScript SDK.
- Programmatic environment provisioning.
- Reconciliation SDK.
- Transaction execution interfaces.
- Soroban client integrations.
- Wallet adapter SDK.
- Asset and payment helpers.
- Typed manifest APIs.
- Integration templates.
- Plugin architecture where justified.
- API documentation.
- Compatibility matrix.
- Example projects.

Potential future integrations:

- React applications.
- Node.js applications.
- CI/CD systems.
- Stellar wallet applications.
- Soroban contract projects.
- Testing frameworks.

Keep integrations optional.

The CLI must remain fully useful without requiring a frontend framework.

Deliverable: A stable, modular SDK and integration ecosystem.

---

# 7. STELLAR DOCUMENTATION AND TECHNICAL RESEARCH REQUIREMENTS

Before implementing any new Stellar feature, research the current official documentation.

Primary documentation:

https://developers.stellar.org/docs/build

Also inspect relevant official references for:

- Stellar RPC.
- Stellar SDKs.
- Classic operations.
- Account authorization.
- Asset authorization.
- Soroban contracts.
- Contract testing.
- Contract deployment.
- Contract invocation.
- Wallet integrations.
- Smart accounts.
- Passkeys.
- Stellar Asset Contracts.
- Transaction simulation.
- Authorization and signing.
- Network and protocol compatibility.

Research rules:

1. Prefer official Stellar documentation.
2. Inspect current API references, not just tutorials.
3. Verify package names and current versions.
4. Verify deprecated APIs.
5. Verify network requirements.
6. Verify transaction and authorization semantics.
7. Verify supported operations.
8. Identify protocol limitations.
9. Document assumptions.
10. Add references to implementation documentation.

Do not blindly follow old tutorials or outdated SDK examples.

When documentation is ambiguous, record the uncertainty and investigate further.

---

# 8. FULL ORBIT HACKATHON DELIVERY TRACK

Reseed is also being developed for Stellar Full Orbit.

Hackathon period: December 14–29, 2026.

Treat this as a parallel delivery constraint, not permission to destabilize the entire roadmap.

The submission should demonstrate meaningful, verifiable Stellar functionality.

Prioritize:

- A reproducible testnet Quickstart.
- A working end-to-end workflow.
- Real Stellar testnet transactions where appropriate.
- Transaction hashes and network references.
- Clear architecture documentation.
- A concise demonstration.
- Reliable setup instructions.
- Automated tests.
- Honest feature boundaries.

Do not fabricate:

- Contract IDs.
- Transaction hashes.
- Test results.
- Wallet integrations.
- Deployment claims.
- Completed features.

If an external component is mocked, label it explicitly.

The README must clearly distinguish implemented functionality from planned or simulated functionality.

A hackathon-specific demonstration must not become a reason to add unrelated architecture or introduce unsafe shortcuts.

---

# 9. DOCUMENTATION CLEANUP — HIGH PRIORITY

Previous audits identified documentation drift.

Historically:

- README still described Phase 2.
- The master roadmap still referenced Phase 2.
- PROGRESS and phase audit documents contained stale merge-pending information.
- Some audit records did not reflect the latest main commit.
- License tracking reported that LICENSE was missing.

Recheck every item.

Update, where applicable:

- README.md
- CONTRIBUTING.md
- LICENSE
- SECURITY.md
- CHANGELOG.md
- ROADMAP.md
- PROGRESS.md
- Architecture documentation.
- Phase completion audits.
- Package documentation.
- Quickstart guides.
- Example manifests.
- CLI reference.
- API reference.

Do not invent a license. Recommend an appropriate license only after checking the repository's current licensing status and the maintainer's intent.

Every completion document must identify:

- Phase.
- Actual implementation.
- Merged PR references.
- Main commit SHA.
- Test results.
- Known limitations.
- Remaining work.
- Verification date.

Never mark a phase complete solely because its documentation exists.

---

# 10. REQUIRED DEVELOPMENT WORKFLOW

Follow this workflow strictly.

## Step 1 — Repository reconnaissance

Inspect:

- Current branch.
- Git status.
- Latest remote main.
- Commit history.
- Open and merged PRs.
- Package structure.
- Dependencies.
- Existing tests.
- Existing CI.
- Documentation.
- Roadmap.
- Known issues.

Do not modify files during the initial audit.

## Step 2 — Produce a verified baseline report

Report:

1. Actual current commit SHA.
2. Verified completed phases.
3. Partially implemented phases.
4. Incomplete features.
5. Existing test count and results.
6. CI status.
7. Architecture assessment.
8. Documentation drift.
9. Security concerns.
10. Recommended next actions.

Classify every feature as:

- Implemented and verified.
- Implemented but insufficiently tested.
- Partially implemented.
- Planned.
- Unsupported.
- Blocked.

## Step 3 — Refresh project documentation

Correct stale roadmap and progress information based on actual evidence.

Do not overwrite useful historical audit records.

Preserve historical context while creating an accurate current-state report.

## Step 4 — Phase 8 technical design

Before implementation, prepare a detailed Phase 8 design.

Include:

- Scope.
- Non-goals.
- Existing code to reuse.
- Files and packages affected.
- Proposed APIs.
- Manifest changes.
- Data model changes, if required.
- Execution lifecycle.
- Transaction safety.
- Error handling.
- Recovery strategy.
- Security risks.
- Unit and integration tests.
- Documentation changes.
- Acceptance criteria.
- PR breakdown.

## Step 5 — Implementation

Implement only the approved next task.

Do not implement all phases simultaneously.

Keep each PR focused, reviewable, and independently testable.

## Step 6 — Verification

Run all relevant:

- Tests.
- Type checks.
- Lint.
- Build.
- Integration tests.
- E2E tests.
- Security checks.

Report actual command output and results.

## Step 7 — Completion report

At the end of every task, provide:

- What changed.
- Why it changed.
- Files modified.
- APIs introduced or modified.
- Tests added.
- Tests executed.
- Actual results.
- Known limitations.
- Remaining work.
- Suggested next PR.

Do not claim a task is complete if required verification has not passed.

---

# 11. PR AND COMMIT STANDARDS

Every implementation task should be small enough to review.

Use descriptive branch names.

Examples:

- `phase-8/signer-state-reconciliation`
- `phase-8/threshold-convergence`
- `phase-9/manage-buy-offer`
- `phase-10/environment-profiles`
- `phase-22/soroban-project-scaffold`

PR descriptions must include:

1. Problem.
2. Solution.
3. Scope.
4. Architecture impact.
5. Security considerations.
6. Tests.
7. Documentation.
8. Limitations.
9. Acceptance checklist.

Do not squash unrelated features into one PR.

Do not create fake commits, fake test output, or fake PR references.

Do not merge or push without explicit authorization if the environment requires maintainer approval.

---

# 12. WHAT YOU MUST NOT DO

- Do not rewrite Reseed from scratch.
- Do not remove working features.
- Do not skip the audit.
- Do not jump straight to Phase 21.
- Do not implement all 18 future phases in one go.
- Do not introduce a database without a justified requirement.
- Do not create an unnecessary backend.
- Do not convert Reseed into a dashboard product.
- Do not introduce mainnet execution casually.
- Do not store user private keys.
- Do not fabricate on-chain evidence.
- Do not claim mocked functionality is real.
- Do not mark untested code as complete.
- Do not silently change public APIs.
- Do not ignore backward compatibility.
- Do not add dependencies without evaluation.
- Do not hide limitations in documentation.
- Do not optimize for feature count over reliability.

---

# 13. SUCCESS CRITERIA

Reseed should ultimately become:

- Reliable.
- Deterministic.
- Modular.
- Secure.
- Testable.
- Extensible.
- Developer-friendly.
- Well documented.
- Easy to integrate.
- Aligned with current Stellar standards.
- Useful for real Stellar developers.

The project should provide value through working infrastructure, not merely a large roadmap.

---

# 14. YOUR FIRST TASK — START HERE

Do not immediately start implementing Phase 8.

First perform the complete repository audit.

Then:

1. Verify the current main branch and commit.
2. Reconcile the Phase 1–7 completion status.
3. Identify any new changes since the previous `e5ce91d` audit.
4. Fix stale roadmap and progress documentation.
5. Identify the exact next unfinished Phase 8 task.
6. Prepare the Phase 8 implementation plan.
7. Break it into small PR-sized tasks.
8. Recommend the first implementation task.
9. Explain its acceptance criteria and tests.

Present the audit and implementation plan before proceeding with large changes.

**Your immediate objective is to make the next phase correct, not merely fast.**

Think like a maintainer building infrastructure that other Stellar developers will depend on.

Reseed must grow without losing its original engineering discipline.
