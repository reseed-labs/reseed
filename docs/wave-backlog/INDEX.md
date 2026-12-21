# Reseed Backlog Index

These are historical contributor proposals. Check the [implementation matrix](../roadmap/audits/phase-1-20/03-phase-by-phase-audit.md) and open issues before selecting work. Completed phases may still have useful coverage opportunities.

**Baseline Verified Commit (`main`):** `9e9686af423a73490c1bb6f5266e6bcdc4f8d3e2` (2026-12-12).
**Verification Evidence:** `npm run check` — 23 test files / 425 tests; `npm run build`; `npm audit --audit-level=high` — 0 vulnerabilities; Linux and Windows CI; Quickstart E2E; CodeQL and Dependency Review on PR #65.
**Backlog Drafts:** **24** total — **8 Trivial** (100 pts) | **10 Medium** (150 pts) | **6 High** (200 pts). **16 published** as GitHub issues `#16`–`#31`; **8 remain unpublished**: `013`, `014`, `018`, `019`, `021`, `022`, `023`, `024`.
**Published Issue State:** **3 complete** (`#16`, `#22`, `#23`; 300 pts); **13 open** (1,750 pts), of which `#31` is blocked (200 pts); **12 open unblocked** (1,550 pts). No published issue is silently un-triaged.
**Phase 3 Governance:** tracking [`#63`](https://github.com/reseed-labs/reseed/issues/63); P3-01 [`#64`](https://github.com/reseed-labs/reseed/issues/64) / PR [`#65`](https://github.com/reseed-labs/reseed/pull/65); P3-02 [`#66`](https://github.com/reseed-labs/reseed/issues/66).
**File Ownership Rule:** The 24 drafts retain disjoint `Files owned` lists. Root `package.json` is untouched by all drafts; root `README.md` and `packages/core/README.md` are owned solely by `016` / `#29`. The existing Windows CI workflow is not owned by an open draft; workflow changes require separate scoping.

Phase 2 execution is complete. The former P2-3 dependency is resolved and must not be used to block any item below. Remaining dependencies are listed explicitly.

---

## Backlog Index

| ID | Phase | Title | Complexity | Files Owned | Dependencies | Status | GitHub Issue |
| :--- | :---: | :--- | :--- | :--- | :--- | :--- | :--- |
| [001](./001-schema-validation-error-messages.md) | 4 | Improve `account.options` and `asset.code` schema validation messages | Trivial | `packages/core/src/schema.ts`, `packages/core/test/manifest.test.ts` | None | **Complete** | [#16](https://github.com/reseed-labs/reseed/issues/16) |
| [002](./002-resolver-reference-error-messages.md) | 4 | Clarify cross-resource reference diagnostic messages in `resolver.ts` | Trivial | `packages/core/src/resolver.ts`, `packages/core/test/resolver-diagnostics.test.ts` | None | Open — Phase 4 | [#17](https://github.com/reseed-labs/reseed/issues/17) |
| [003](./003-stellar-error-code-table-tests.md) | 3 | Add exhaustive error-code & subclass invariant table tests in `@reseed-labs/stellar` | Trivial | `packages/stellar/test/errors.test.ts` | None | Open — Phase 3 | [#18](https://github.com/reseed-labs/reseed/issues/18) |
| [004](./004-core-diagnostic-code-table-tests.md) | 3 | Add exhaustive core diagnostic & CLI exit-code parity table tests | Trivial | `packages/core/test/diagnostic-codes-table.test.ts` | None | Open — Phase 3 | [#19](https://github.com/reseed-labs/reseed/issues/19) |
| [005](./005-friendbot-url-secret-redaction-tests.md) | 3 | Expand Friendbot URL validation & secret redaction tests | Trivial | `packages/stellar/test/friendbot.test.ts` | None | Open — Phase 3 | [#20](https://github.com/reseed-labs/reseed/issues/20) |
| [006](./006-reset-detector-redaction-tests.md) | 3 | Add secret & URL credential redaction regression tests for reset detection | Trivial | `packages/core/test/reset-detector.test.ts` | None | Open — Phase 3 | [#21](https://github.com/reseed-labs/reseed/issues/21) |
| [007](./007-cli-validate-plan-json-snapshots.md) | 3 | Add offline `--json` output snapshot tests for `validate` and `plan` | Trivial | `apps/cli/test/cli-json-snapshots.test.ts` | None | **Complete** | [#22](https://github.com/reseed-labs/reseed/issues/22) |
| [008](./008-planner-tiebreak-edge-case-tests.md) | 3 | Add deterministic Kahn tie-breaking and SAC dependency edge-case tests | Trivial | `packages/core/test/planner.test.ts` | None | **Complete** | [#23](https://github.com/reseed-labs/reseed/issues/23) |
| [009](./009-json-schema-manifest-v1.md) | 4 | Publish formal JSON Schema v1 (`schemas/reseed.manifest.v1.schema.json`) and validated examples | Medium | `schemas/reseed.manifest.v1.schema.json`, `examples/manifests/valid-full.json`, `packages/core/test/json-schema-parity.test.ts` | None | Open — Phase 4 | [#24](https://github.com/reseed-labs/reseed/issues/24) |
| [010](./010-docs-drift-checker-script.md) | 5 | Implement standalone offline doc-drift verification script (`scripts/check-docs-drift.mjs`) | Medium | `scripts/check-docs-drift.mjs`, `test/docs-drift.test.ts` | None | Open — Phase 5 | [#25](https://github.com/reseed-labs/reseed/issues/25) |
| [011](./011-windows-path-handling.md) | 3 | Add cross-platform / Windows path normalization helper, tests, and CLI path docs | Medium | `apps/cli/src/paths.ts`, `apps/cli/test/windows-paths.test.ts`, `docs/cli-usage.md` | None | Open — Phase 3; Windows CI already exists, remaining scope is path normalization/tests/docs | [#26](https://github.com/reseed-labs/reseed/issues/26) |
| [012](./012-checkpoint-state-store-edge-cases.md) | 3 | Add checkpoint I/O edge-case tests for `readCheckpointJsonFile` and `writeCheckpointJsonFile` | Medium | `apps/cli/test/checkpoint-io-edge-cases.test.ts` | None | Open — Phase 3 | [#27](https://github.com/reseed-labs/reseed/issues/27) |
| [013](./013-github-action-input-validation.md) | 14 | Add composite GitHub Action with strict input validation and offline tests | Medium | `.github/actions/reseed-validate/action.yml`, `scripts/validate-action-inputs.mjs`, `test/github-action-inputs.test.ts` | None | Unpublished — needs maintainer input on Action path/schema | Not created |
| [014](./014-compat-canary-workflow.md) | 16 | Add scheduled compatibility canary workflow & offline drift precheck | Medium | `.github/workflows/compat-canary.yml`, `scripts/check-sdk-compat.mjs`, `test/compat-canary.test.ts` | None | Unpublished — needs maintainer input on canary matrix/alerting | Not created |
| [015](./015-recipes-with-offline-ci-tests.md) | 5 | Add reusable manifest recipes with offline CI validation suite | Medium | `examples/recipes/asset-and-sac.manifest.json`, `examples/recipes/README.md`, `test/recipes-ci.test.ts` | None | Open — Phase 5 | [#28](https://github.com/reseed-labs/reseed/issues/28) |
| [016](./016-sync-docs-post-p2-1-p2-2.md) | 3 | Synchronize documentation with completed Phase 2 execution | Medium | `README.md`, `packages/core/README.md`, `packages/stellar/README.md`, `docs/manifest-specification.md`, `docs/quickstart-ci.md` | None | Open — Phase 3; re-scope required, Phase 2 execution is complete | [#29](https://github.com/reseed-labs/reseed/issues/29) |
| [017](./017-cross-package-redaction-fuzz-matrix.md) | 3 | Add cross-package secret redaction matrix tests (`core`, `stellar`, `cli`) | Medium | `packages/stellar/test/rpc-redaction.test.ts`, `packages/core/test/redaction-matrix.test.ts`, `apps/cli/test/cli-redaction.test.ts` | None | Open — Phase 3 | [#30](https://github.com/reseed-labs/reseed/issues/30) |
| [018](./018-cli-apply-json-snapshots-post-p2-3.md) | 17 | Add `--json` output snapshots & documentation for `reseed apply` and deprecated `reseed seed` | Medium | `apps/cli/test/apply-json-snapshots.test.ts`, `apps/cli/README.md` | None (P2-3 merged) | Unpublished — ready, not filed | Not created |
| [019](./019-atomic-checkpoint-promotion-state-store-recovery.md) | 12 | Harden transactional checkpoint staging, promotion & interrupted-state recovery edge cases | High | `apps/cli/src/io.ts`, `apps/cli/test/checkpoint-promotion-recovery.test.ts`, `docs/adr/0007-ledger-as-source-of-truth.md` | None (optional hardening) | Unpublished — optional, not filed | Not created |
| [020](./020-stellar-data-and-claimable-xdr-builders.md) | 6/7 | [Blocked] Add `DataEntry` (`manageData`) and `ClaimableBalanceEntry` XDR codecs & unsigned builders in `@reseed-labs/stellar` | High | `packages/stellar/src/xdr.ts`, `packages/stellar/src/transactions.ts`, `packages/stellar/src/index.ts`, `packages/stellar/test/data-and-claimable.test.ts` | ADR-0008 / ADR-0009 | **Blocked** | [#31](https://github.com/reseed-labs/reseed/issues/31) |
| [021](./021-classic-data-entry-resource-handler.md) | 6 | Add classic `accounts[].data` (`manageData`) manifest, reconciler & executor resource handler | High | `packages/core/src/handlers/data-entry.ts` (`UNVERIFIED`), `packages/core/test/data-entry-handler.test.ts`, `docs/adr/0008-classic-data-entries.md` | `020`, ADR-0008 | **Blocked** | Not created |
| [022](./022-classic-claimable-balance-resource-handler.md) | 7 | Add classic `claimableBalances[]` resource handler & balance-ID reconciliation | High | `packages/core/src/handlers/claimable-balance.ts` (`UNVERIFIED`), `packages/core/test/claimable-balance-handler.test.ts`, `docs/adr/0009-claimable-balances.md` | `020`, ADR-0009 | **Blocked**; needs maintainer input on handler path/DSL | Not created |
| [023](./023-classic-signer-threshold-inflation-convergence.md) | 8 | Complete signer rotation, threshold ordering & `inflationDest` drift convergence | High | `packages/core/src/reconciler.ts`, `packages/core/test/reconciler.test.ts`, `packages/core/test/signer-threshold-convergence.test.ts`, `docs/adr/0010-signer-convergence.md` | None | Unpublished — ready, not filed | Not created |
| [024](./024-quickstart-recipes-e2e-ci.md) | 5 | Add live Quickstart E2E CI tests for multi-layer `reseed apply` recipes | High | `test/e2e/recipes-apply.e2e.ts`, `test/e2e/quickstart-harness.ts`, `examples/recipes/multisig-rotation.manifest.json` | `015` | **Blocked** until `015` lands; Quickstart/Docker required | Not created |

---

## Phase 3 governance issues

| Issue | Status | Dependency |
| :--- | :--- | :--- |
| [#63](https://github.com/reseed-labs/reseed/issues/63) | Open — Phase 3 tracking | None |
| [#64](https://github.com/reseed-labs/reseed/issues/64) | Open — P3-01 roadmap and progress ledger; PR [#65](https://github.com/reseed-labs/reseed/pull/65) | None |
| [#66](https://github.com/reseed-labs/reseed/issues/66) | Open — P3-02 backlog reconciliation | `#64` / PR `#65` |

Every issue currently open in GitHub is either in the table above or in this Phase 3 governance table. Phase 3 child issues filed later must be added here when created.

---

## Current dependency and readiness status

- **Phase 2 is complete.** `reseed apply` is canonical, `reseed seed` is a deprecated alias, and execution/evidence/checkpoint/reset-recovery behavior is present on `main`. The verified baseline is `9e9686af423a73490c1bb6f5266e6bcdc4f8d3e2`.
- **`020` / `#31`** remains blocked on consumer ADRs (ADR-0008 / ADR-0009); no consumer exists on `main`.
- **`021`** is blocked by `020` and ADR-0008.
- **`022`** is blocked by `020` and ADR-0009; its handler path/DSL remains `UNVERIFIED`.
- **`024`** is blocked by `015` (reusable recipes). The existing reset-recovery E2E suite is merged and unaffected.
- **`013`** and **`014`** remain unpublished pending maintainer input on Action/schema and canary matrix/alerting.
- **`018`** is no longer blocked by P2-3; it is ready but unfiled and assigned to Phase 17 (execution/reporting contract).
- **`019`** is optional Phase 12 hardening beyond the ADR-0007 minimum; it is not a Phase 3 release blocker.
- **`023`** is ready but unfiled and assigned to Phase 8.
- **Phases 9, 10, 11, 13, 15, 18, 19, and 20** have no current backlog item. They require scoped issues and, where a guardrail, CLI contract, manifest schema, or evidence format is affected, an ADR before implementation.

## Phase 3 issue status

The Phase 3 child-issue plan is tracked in `#63`. Only `#64` and `#66` are filed so far. The remaining Phase 3 work — licensing, security/redaction tests, error-code audit, mainnet/payment authorization audits, CLI message review, Windows paths, documentation sync, release readiness, and the completion audit — must be filed as focused issues before implementation.
