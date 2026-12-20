# Phase 3 Completion Audit — Engineering Hardening and Repository Governance

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-12
**Tracking issue:** [#63](https://github.com/reseed-labs/reseed/issues/63)
**Baseline:** `main@9e9686af423a73490c1bb6f5266e6bcdc4f8d3e2`
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Every scoped Phase 3 item (P3-01–P3-16) is implemented as an open, CI-green pull request, and this audit (P3-17) records the evidence. No Phase 3 PR has been merged yet — by policy (`open_pr_and_wait`), merges are maintainer actions. The exceptions below (E1–E6) are therefore merge- and decision-gated, plus deferred non-critical follow-ups. No incomplete implementation and no critical security defect was found.

`docs/roadmap/PROGRESS.md` intentionally keeps Phase 3 **In progress** until the merges land, per its own update policy ("Never mark a phase complete because a branch exists or a pull request is open"). This audit is the evidence record; the ledger row is updated to point here.

## 2. Completion criteria (#63)

| Criterion | Status | Evidence |
|---|---|---|
| No unresolved critical security defects | Met in implementation (merges pending, E1) | P3-04 redaction matrix (#70), P3-05 Friendbot URL/redaction (#71), P3-06 reset-detector redaction (#72), P3-11 mainnet boundaries proving refusal before derivation/signing/RPC/env/factory access (#79), P3-12 payment authorization (#81). P3-10 registry audit (#77) and P3-13 message audit (#83) found no critical defect; every mutation check during Phase 3 was caught by the new tests. |
| Apache-2.0 licensing implemented across the repository | Implemented in PR #69; **exception E2** | `LICENSE` + `license` metadata PR is `CLEAN` with all checks green but unmerged, pending maintainer confirmation of the copyright holder (proposed `Reseed Labs`). |
| Backlog and issue state reflect the verified baseline | Implemented in PR #67; **exception E1/E4** | Backlog reconciliation, phase mapping, and #26/#29 re-scoping are in PR #67 (stacked on PR #65), unmerged at audit time. |
| Public documentation matches current Phase 2 functionality | Implemented in open PRs; **exceptions E1/E2** | Error-code registry (#77), message contracts (#83), Windows path note + helpers (#84), text synchronization (#85), release-readiness/maintenance docs (#87). README license badge deferred until #69 merges (E2). |
| Existing Linux and Windows CI checks pass | Met | `main@9e9686a` baseline CI green (ledger baseline table). At audit time all 16 open Phase 3 PRs are `CLEAN` with zero failed checks, including Linux, Windows, Disposable Quickstart E2E, CodeQL, and Dependency Review on every branch. Local re-run on this audit branch: build passed, `npm run check` 23 files / 425 tests passed. |
| Phase 3 audit records evidence for every criterion and guardrail | Met by this document (merge pending, E1) | §§2–4 below; ledger updated to link here. |

## 3. Per-item evidence (P3-01–P3-17)

All PRs below were `CLEAN` with every branch check successful (Linux, Windows, Quickstart E2E, CodeQL ×2, Dependency Review) at audit time, unless noted. Test counts are per-branch (each PR branched independently from `main@9e9686a`); see each PR body for its recorded mutation result.

| Item | Issue | PR (head) | Base | Evidence summary |
|---|---|---|---|---|
| P3-01 Roadmap & ledger | #64 | #65 (`bf250c7`) | `main` | `MASTER_ROADMAP.md` + `PROGRESS.md` added; docs-only, checks green. |
| P3-02 Backlog reconciliation | #66 | #67 (`f07c374`) | P3-01 branch | Baseline/counts reconciled, phase mapping added, #26/#29 re-scoped; stacked on #65. |
| P3-03 Apache-2.0 license | #68 | #69 (`9666126`) | `main` | Canonical `LICENSE` + metadata in 4 manifests + lockfile; merge awaits copyright-holder confirmation (E2). |
| P3-04 Redaction matrix | #30 | #70 (`082bc64`) | `main` | Cross-package secret-redaction suites; sanitizer + exact-seed mutations caught. |
| P3-05 Friendbot URL tests | #20 | #71 (`673e839`) | `main` | Loopback rules, hostile URL rejection, seed redaction; 3 mutations caught. |
| P3-06 Reset-detector redaction | #21 | #72 (`64bb9a4`) | `main` | Exact-canary failures + governance propagation; sanitizer mutation caught. |
| P3-07 Checkpoint I/O edges | #27 | #73 (`91572ca`) | `main` | BOM/JSON/schema/passphrase/symlink/atomic/`0600` coverage; 2 mutations caught. |
| P3-08 Stellar error table | #18 | #74 (`275935a`) | `main` | All 11 boundary subclasses/codes, uniqueness, redaction; duplicate-code mutation caught. |
| P3-09 Diagnostic/exit parity | #19 | #75 (`494aae3`) | `main` | 55 core codes exhaustive; factory invariants; CLI exit parity `0..7`; 2 mutations caught. |
| P3-10 Error-code registry | #76 | #77 (`3ad3a4c`) | `main` | `docs/error-codes.md` registers 200+ codes; forward/reverse completeness audits clean; no exit drift. |
| P3-11 Mainnet-refusal boundaries | #78 | #79 (`71c9102`) | `main` | Stellar + CLI matrices proving refusal before derivation/signing/RPC/env/factories; 2 mutations caught. |
| P3-12 Payment authorization | #80 | #81 (`fa0c771`) | `main` | Live/dry-run/apply/seed opt-in boundaries; composition-policy mutation caught. |
| P3-13 CLI error messages | #82 | #83 (`a3326fe`) | `main` | Paired JSON+human contracts for all commands; no defect found; rendering mutation caught. |
| P3-14 Windows paths | #26 | #84 (`561da3b`) | `main` | Pure `paths.ts` helpers + 10 tests + docs note; trailing-separator mutation caught; Windows CI green. |
| P3-15 Docs synchronization | #29 | #85 (`2c39cbd`) | `main` | Text sync in 3 files (env command list, brittle counts, stellar invariants); badge deferred (E2); refs #29. |
| P3-16 Release readiness | #86 | #87 (`a2c2c46`) | `main` | `docs/release-readiness.md` checklist + maintenance procedures; `CONTRIBUTING.md` gap link; `SECURITY.md` audited complete. |
| P3-17 Completion audit | #88 | this PR | P3-01 branch | This document + ledger update; stacked on #65 like P3-02. |

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Networks `quickstart`/`testnet`/`futurenet` only; mainnet refused | Hold | Governance passphrase-hash scan (existing suite, green in every run) + P3-11 matrices (#79) incl. passphrase/network-ID/URL refusal before side effects. |
| RPC only; no Horizon; no RPC JSON views | Hold | Existing governance ESLint bans (SDK/Horizon/JSON-view) green; no Horizon dependency or endpoint added by any Phase 3 PR. |
| `@stellar/stellar-sdk` only in `packages/stellar` | Hold | Governance import scan green; the only new `src` file (`apps/cli/src/paths.ts`, #84) imports `node:path` + workspace modules only. |
| No custom contracts, indexer, dashboard, upgrade history | Hold | No such features added; live SAC/multi-request steps still halt with exit `7` (existing behavior, pinned by tests). |
| No automatic resubmission; unknown never success | Hold | ADR-0007 one-send design unchanged; pinned by pre-existing executor suites plus P3-12 (#81) and P3-13 (#83) CLI contracts. |
| Explicit payment authorization | Hold | P3-12 (#81): live without `--allow-payments` never signs/submits/writes evidence; dry-run never submits with or without the flag. |
| Checkpoints never promote after incomplete execution | Hold | Pre-existing D6.4 promotion suites plus P3-07 checkpoint I/O edges (#73: atomicity, refusal, `0600`). |
| Secrets never in logs/output/evidence/checkpoints/CI | Hold | P3-04 matrix (#70), P3-05 (#71), P3-06 (#72), P3-08 (#74); all new suites use clearly-labeled test-only values; governance scan green. |
| Three-package architecture kept | Hold | No package added/removed; `paths.ts` lives inside `@reseed/cli`. |
| No publish/tag/release; no self-merge | Hold | All manifests remain `private: true` (verified); no tags/releases created; every Phase 3 PR is open awaiting maintainer merge. |

## 5. Docs-vs-implementation drift

**Resolved during Phase 3:** exit codes vs. `docs/cli-usage.md` (registry audit, #77); stale env-read command list and wrong hardcoded counts in `docs/quickstart-ci.md` (#85); previously undocumented `TransactionResult` agreement rule and `ExternalSignerUnsupportedError.alias` scrubbing (#85); Windows path guidance (#84); release/maintenance procedures (#87).

**Deferred observations (documented, non-critical):**

- `NETWORK_MISMATCH` exists in `ReconcilerDiagnosticCode` but is never constructed (mismatches throw `NetworkMismatchError`). Documented as reserved in #77; removing a public union member needs a separately approved cleanup.
- Registry (once #77 merges) should gain `INVALID_FILE_PATH` / `CHECKPOINT_TARGET_INVALID` from `paths.ts` (#84).
- `paths.ts` is not wired into `io.ts`/`cli.ts`/`parser.ts` — by #26 design; wiring is a follow-up issue.
- Dry-run previews payments as `unknown` without building payment XDR (pinned by #81); building previews would be a behavior change needing its own issue.
- Legacy diagnostic noun in `Live seed execution requires --evidence-store …` (shared by `apply`) pinned as-is by #83; rewording is a public-text change for its own PR.
- The error-code registry is manually maintained; a CI scanner that fails on unregistered codes is possible future hardening once status/outcome literals are separated from code literals.

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** All 16 implementation PRs are open and unmerged at audit time; `main` remains at `9e9686a`. Phase 3 is complete as reviewed work product, not yet as landed code. Next step is maintainer review/merge (order is the maintainer's choice; see E4).
- **E2 — Copyright holder unconfirmed.** PR #69 (Apache-2.0) awaits maintainer confirmation (proposed `Reseed Labs`). Until it merges, the README badge follow-up under #29 also stays open (#85 refs rather than closes #29).
- **E3 — Label taxonomy unapproved.** `phase-N`/`priority-*`/`type:*` labels do not exist yet (decision pending in #63); tracking used issue bodies and PR comments instead. No labels were invented.
- **E4 — Stacked PRs.** #67 and this audit PR target the P3-01 branch (#65). If #65 merges first, retarget them to `main` before merging.
- **E5 — Local E2E evidence limitation.** `npm run test:e2e` was attempted locally for this audit but blocked before any test ran by a local Docker Desktop storage fault (containerd blob/metadata I/O errors; a re-pull failed with the same error; 5 tests skipped). E2E evidence of record is therefore the GitHub **Disposable Quickstart E2E** workflow: green on the `9e9686a` baseline and on every Phase 3 branch PR listed in §3, including this PR's branch checks. No product failure was observed.
- **E6 — Deferred follow-ups.** §5 items, plus #31 (DataEntry/ClaimableBalance codecs) remains blocked on ADR-0008/ADR-0009 for Phase 6/7, unchanged by Phase 3.

Residual merge risk is ordinary review risk over 16 unmerged PRs. Branches are independent from the same baseline with disjoint file ownership (except the two stacked docs PRs), which keeps conflicts unlikely; each PR's mutation evidence is recorded in its body.

## 7. Verification performed for this audit

- Local (this stacked branch = `main` + roadmap/audit docs): `npm run build` passed; `npm run check` passed (23 files / 425 tests, incl. governance-boundary and documentation scans).
- Local Quickstart E2E: attempted; blocked by the Docker Desktop fault in E5 (no tests executed locally).
- GitHub: queried all open PRs at audit time — #65, #67, #69, #70, #71, #72, #73, #74, #75, #77, #79, #81, #83, #84, #85, #87 all `CLEAN`/`MERGEABLE` with zero failed checks (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review).
- Baseline: `main@9e9686a` evidence recorded in `PROGRESS.md` (check/build/audit/LCI/WCI/E2E green).

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: every scoped item P3-01–P3-16 is implemented and verified as a review-ready, CI-green PR, and this audit supplies the remaining evidence record; no incomplete implementation and no critical security defect was found. The exceptions are merge/decision-gated (E1–E4), one evidence limitation (E5), and documented non-critical follow-ups (E6) — none requires further Phase 3 implementation.

To reach plain `COMPLETE` on `main`: merge the Phase 3 stack (retargeting #67/this PR if #65 lands first), confirm the copyright holder so #69 and the #29 badge follow-up can land, approve the label taxonomy (E3), then update `PROGRESS.md` with merge SHAs and close #63. Phase 4 remains gated until then or an explicit maintainer exception.
