# Phase 5 Completion Audit — Contributor Experience and CI Ecosystem

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-12
**Tracking issue:** [#103](https://github.com/reseed-labs/reseed/issues/103)
**Baseline:** `main@71b799e`
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Every scoped Phase 5 item (P5-00–P5-08) is implemented: three items are already merged on `main` (bookkeeping #105, doc-drift script #106, recipes #107) and the remaining five are open, CI-green PRs awaiting maintainer merge. No incomplete implementation and no critical defect was found; the scripted automation in this phase caught two genuine pre-existing defects (a broken ADR link, a duplicate signer in `valid-full.json`), both fixed in their PRs.

`docs/roadmap/PROGRESS.md` keeps Phase 5 **In progress** until the open PRs merge, per its merge-before-complete policy; the ledger row now links here.

## 2. Completion criteria (roadmap §8)

| Criterion | Status | Evidence |
|---|---|---|
| A new contributor can clone the repository | Met in implementation (merge pending, E1) | Walkthrough clone/install steps in `CONTRIBUTING.md` (PR #111) plus a self-contained troubleshooting guide (PR #115). |
| A new contributor can install dependencies | Met in implementation (E1) | Walkthrough pins Node `>=22.12.0` (`engines`) and `npm ci` (PR #111); troubleshooting covers version/dist failures (PR #115). |
| A new contributor can run checks | Met in implementation (E1) | Suite map (`check`/`build`/single-test/E2E) in the testing guide (PR #115); walkthrough verification steps (PR #111). |
| Example manifests can be validated | Met (merged core + open automation) | Per-suite validation merged: example fixtures (Phase 4), recipes CI (#107 merged). End-to-end `npm run validate:examples` through the built CLI is implemented in PR #109 (open, E1). |
| Contribution instructions are complete | Met in implementation (E1) | Walkthrough sequenced with existing policy sections (PR #111); issue templates for bug/feature/task plus PR-template linking guidance (PR #113); architecture overview with where-to-change map (PR #117). |
| CI catches documentation and example inconsistencies | Met (merged checker; wiring by suite) | Doc-drift script merged (#106) and exercised inside `npm run check` via `test/docs-drift.test.ts` (real-corpus pass); link/command/exit-code/Horizon/passphrase drift fails that suite. Example inconsistencies fail the suites in `check` (example-manifests, recipes-ci, json-schema-parity) and the opt-in `validate:examples` command (#109). |

Roadmap §8 items map to: first-contribution guide (P5-04), improved issue
templates (P5-05), improved PR template (P5-05 verified-gap patch),
development setup (P5-04/P5-06), manifest recipes (P5-02, #28), documentation
drift detection (P5-01, #25), example validation automation (P5-03),
GitHub Actions integration design (P5-08), testing/troubleshooting docs
(P5-06), architecture overview (P5-07).

## 3. Per-item evidence (P5-00–P5-09)

All PRs were `CLEAN` with every branch check successful (Linux, Windows,
Quickstart E2E, CodeQL, Dependency Review) at audit time unless merged.
Test counts are per-branch from their `main` bases.

| Item | Issue | PR (head) | Status | Evidence summary |
|---|---|---|---|---|
| P5-00 Ledger completion + badge | #104 | #105 (`2321245`) | **Merged** | Phases 3/4 marked Complete; Apache badge added post-`LICENSE`. |
| P5-01 Doc-drift script | #25 | #106 (`83a8c9b`) | **Merged** | Standalone checker (links, commands, exit codes, Horizon, passphrase-hash) + 7 fixture tests; found/fixed 1 real broken link. |
| P5-02 Manifest recipes | #28 | #107 (`71b799e`) | **Merged** | Asset-and-SAC recipe + README (validate/plan/dry-run, live exit-`7` caveat) + 5-test offline CI suite; dangling-reference mutation caught. |
| P5-03 validate:examples | #108 | #109 (`d76bf01`) | Open | Built-CLI automation over 5 files (pass + pinned invalid codes); caught/fixed `valid-full.json` `DUPLICATE_SIGNER`; mainnet-flip mutation caught. |
| P5-04 First-contribution guide | #110 | #111 (`2c4e349`) | Open | Walkthrough clone→install→build→check→branch→PR plus troubleshooting pointers; depends on #109 for one step (E3). |
| P5-05 Issue/PR templates | #112 | #113 (`3077d05`) | Open | Bug/feature/task templates + security contact config; PR template linking/branch/commit guidance. |
| P5-06 Testing & troubleshooting | #114 | #115 (`2c84fdd`) | Open | Suite map, single-test runs, failure interpretation, troubleshooting table. |
| P5-07 Architecture overview | #116 | #117 (`be59c1b`) | Open | Package boundaries, manifest flow, executor/evidence/checkpoint model, where-to-change table. |
| P5-08 GH Actions design | #118 | #119 (`4e5c9c9`) | Open | Design-only note: composite-action recommendation, interface, security posture, deferred Phase 14 decisions. |
| P5-09 Completion audit | #120 | this PR | Open | This document + ledger row update. |

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Offline-first tooling | Hold | Drift checker and example validation are dependency-free/offline (`validate` never touches network); E2E remains the only Docker-backed suite. |
| No secrets in docs/examples/templates/tests | Hold | Templates instruct test-only material and private reporting; fixtures carry no seed fields; passphrase negative fixture is runtime-constructed in temp dirs (governance scan green); `S...`-shape assertions in #94/#96 suites. |
| Mainnet refusal intact | Hold | Docs/templates steer away from mainnet/Horizon/funded keys; drift checker guards docs against passphrase embedding and Horizon endpoints; no mainnet anything added. |
| Validator remains authoritative | Hold | Phase 5 changed no runtime semantics; the one example fix (`valid-full` signer key) corrected fixture data to satisfy existing resolution rules. |
| No publish/tag/release; no self-merge (new PRs) | Hold | All manifests still `private: true`; no tags/releases; Phase 5 PRs opened under `open_pr_and_wait` (#106/#107 merged under the prior explicit maintainer merge instruction). |
| Architecture/package boundaries unchanged | Hold | No package/code changes in Phase 5 except the standalone scripts and one example data fix; overview documents current boundaries as-is. |

## 5. Drift findings

**Resolved during Phase 5:** one broken ADR link in `docs/error-codes.md` (found by the new drift checker, fixed in #106); `valid-full.json` duplicate-signer defect (found by `validate:examples`, fixed in #109); missing first-contribution sequencing, testing guidance, architecture map, and issue templates (P5-04–P5-07).

**Deferred observations (documented, non-critical):**

- `validate:examples` is an opt-in npm command, not part of `npm run check`/CI composition — wiring it in needs a build-order decision (the underlying example suites already run inside `check`).
- Full GitHub Actions implementation (composite action, versioning, integration tests) is Phase 14; the Phase 5 note is design-only with maintainer decisions listed.
- Carryovers from earlier audits, unchanged: reserved reconciler `NETWORK_MISMATCH` label, `paths.ts` wiring + registry entries, legacy `Live seed execution…` diagnostic noun, manual registry maintenance, schema-expressiveness limits (Phase 3 audit §5, PR #89).

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** Six Phase 5 PRs (#109, #111, #113, #115, #117, #119) are open and unmerged; `main` is at `71b799e` (through #107). Phase 5 completion on `main` awaits maintainer merges.
- **E2 — Merge-order references.** #111's walkthrough step uses `validate:examples` (lands with #109); #117 mentions the testing guide as plain text until #115 lands (link conversion is a trivial follow-up). File overlaps are nil except `README.md` Documentation bullets (#115/#117/#119 each add one bullet in the same list region — auto-merge expected, trivial conflict possible) and `CONTRIBUTING.md` (#109 one-liner, #111 walkthrough, #115 link line — sequential regions).
- **E3 — Stacking resolved.** Unlike Phases 3–4 audits, this audit branches directly from current `main` (roadmap/ledger live there since the stack merges); no retargeting needed.
- **E4 — Local E2E limitation.** `npm run test:e2e` was re-attempted locally for this audit and again blocked before any test ran by the persistent Docker Desktop storage fault (containerd blob I/O; 5 skipped). E2E evidence of record is the GitHub Disposable Quickstart E2E workflow, green on `main` baseline and every Phase 5 branch PR including this one.
- **E5 — Deferred follow-ups.** §5 items, plus the label-taxonomy decision still pending from Phase 3 (E3 there), and #31 (DataEntry/ClaimableBalance codecs) still blocked on ADR-0008/ADR-0009 for Phase 6/7.

Residual risk is ordinary review risk over six unmerged PRs, minimized by disjoint file ownership (except the noted doc-list regions) and per-PR mutation/audit evidence.

## 7. Verification performed for this audit

- Local (this branch from `main@71b799e`): `npm run build` passed; `npm run check` passed (41 files / 573 tests, incl. governance + drift suites). Post-merge integrated count at #107 was likewise 41 / 573.
- Local Quickstart E2E: re-attempted; blocked by the Docker daemon fault in E4 (0 tests executed locally).
- GitHub: queried all open PRs at audit time — #109, #111, #113, #115, #117, #119 all `CLEAN`/`MERGEABLE` with zero failed checks (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review).
- Drift script on current `main` corpus: clean (45 files / 420 links at #119's base; this audit's links guarded by the same checker in CI).

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: every roadmap §8 criterion is met in implementation — contributors have a sequenced walkthrough, templates, testing guidance, and an architecture map; examples are validated by suites in `check` and by the new `validate:examples` automation; and documentation/example drift is caught by merged checker suites. The exceptions are merge-gated landing (E1), intra-phase merge-order references (E2), one evidences limitation (E4), and documented deferrals (E5) — no incomplete implementation was found.

To reach plain `COMPLETE` on `main`: merge the six open Phase 5 PRs (landing #109 before/with #111 and #115 before/with #117's follow-up link), update `PROGRESS.md` with merge evidence, and close #103. Phase 6 remains gated until then or an explicit maintainer exception.
