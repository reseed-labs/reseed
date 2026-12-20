# Phase 4 Completion Audit — Formal Manifest Schema and Validation Intelligence

> Historical assessment. See the [cross-phase review](phase-1-20/03-phase-by-phase-audit.md) for later work and verification.

**Date:** 2026-12-12
**Tracking issue:** [#90](https://github.com/reseed-labs/reseed/issues/90)
**Baseline:** `main@9e9686af423a73490c1bb6f5266e6bcdc4f8d3e2`
**Verdict:** `COMPLETE_WITH_EXCEPTIONS`

## 1. Summary

Phase 4 proceeded under the documented Phase 3-gate exception recorded in #90 (maintainer-approved 2026-12-12): Phase 3 implementation was complete as open PRs but unmerged, and merges remain maintainer-only actions. Every scoped Phase 4 item (P4-01–P4-06) is implemented as an open, CI-green pull request against `main`, and this audit (P4-07) records the evidence. No Phase 4 PR has merged yet (E1). No incomplete implementation and no critical defect was found; 10 of the 10 roadmap §7 planned-implementation items are addressed (§3).

`docs/roadmap/PROGRESS.md` keeps Phase 4 **In progress** until merges land, per its merge-before-complete policy; the ledger row now links here.

## 2. Completion criteria (roadmap §7)

| Criterion | Status | Evidence |
|---|---|---|
| Schema accurately represents the supported manifest contract | Met in implementation (merge pending, E1) | `schemas/reseed.manifest.v1.schema.json` mirrors `schema.ts`: version const `1`, exact 3-network enum, `additionalProperties: false` everywhere, seed/alias/key/amount patterns, account/funding/options/signer variants, asset/trustline/payment/SAC shapes (PR #91). |
| Schema and runtime validation do not contradict each other | Met in implementation (E1) | Parity suite pins both directions: enum equals `SUPPORTED_NETWORKS`, recursive `additionalProperties` walk, amount patterns table-tested against `parseStellarAmountString`, and seven invalid cases paired between schema structure and runtime codes (PR #91). Runtime-only rules (StrKey checksums, int64 maximum, UTF-8 byte limits, flag overlaps, references) are documented in-schema as runtime-enforced (E6). |
| Invalid manifests produce actionable errors | Met in implementation (E1) | Resolver messages clarified with declared-vs-expected kinds, uniqueness instruction, and alias/canonical-identity distinction (PR #92); 38 field-level schema cases plus planner diagnostics pinned to exact code/path/phase/severity/message with no secret echo (PR #96); future versions fail closed with `UNSUPPORTED_VERSION` at core and CLI layers (PR #98). |
| Examples pass validation | Met in implementation (E1) | `valid-full.json` passes `validateManifestSchema` (PR #91); `valid-minimal.json` passes schema + resolution (PR #94). Invalid fixtures pin `MAINNET_REFUSED@network` and `MISSING_REFERENCE@payments[0].to` (PR #94). |

Roadmap §7 implementation items 1–10 map to: publish schema (P4-01), version compatibility rules (P4-05), IDE autocomplete (P4-06 §8 association docs over P4-01's schema), field-level errors (P4-04), cross-resource diagnostics (P4-02), invalid fixtures (P4-03), parity tests (P4-01), unsupported-field diagnostics (P4-04 `UNKNOWN_FIELD` sites), evolution docs (P4-06), future-version tests (P4-05).

## 3. Per-item evidence (P4-01–P4-07)

All PRs were `CLEAN` with every branch check successful (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review) at audit time. Test counts are per-branch from each `main@9e9686a` base.

| Item | Issue | PR (head) | Evidence summary |
|---|---|---|---|
| P4-01 JSON Schema v1 | #24 | #91 (`99d24de`) | Draft 2020-12 schema + `valid-full.json` + 13-test parity suite (no new dependencies); enum mutation caught. Branch: 24 files / 438 tests. |
| P4-02 Resolver diagnostics | #17 | #92 (`6788ea7`) | Declared/expected kinds, ambiguous-alias instruction, alias vs canonical-identity self-reference at all 7 sites; message mutation caught. Branch: 24 / 430. |
| P4-03 Example fixtures | #93 | #94 (`1148241`) | `valid-minimal` (schema+resolution), `invalid-network`, `invalid-account-reference` fixtures + independent 4-test suite; fixture mutation caught. Branch: 24 / 429. |
| P4-04 Field diagnostic contracts | #95 | #96 (`34d07de`) | 38 schema cases + 4 planner cases pinned to exact code/path/phase/severity/message; no defect found, no production changes; message mutation caught. Branch: 24 / 467. |
| P4-05 Version compatibility | #97 | #98 (`2cf3a7f`) | Full version matrix at core (14 tests) and CLI exit-3 behavior (2 tests) + spec paragraph; accept-any-integer mutation caught (7 core failures). Branch: 25 / 441. |
| P4-06 Evolution docs | #99 | #100 (`1cd64c5`) | Spec §8: frozen-v1/versioning rules, ordered new-version process, deprecation, IDE autocomplete snippet, v1 changelog; claims audited vs sources. Branch: 23 / 425 (docs). |
| P4-07 Completion audit | #101 | this PR | This document + ledger update; stacked on the P3-01 branch like P3-17. |

## 4. Guardrail re-check

| Guardrail | Result | Evidence |
|---|---|---|
| Networks only `quickstart`/`testnet`/`futurenet`; mainnet refused | Hold | Schema network enum contains exactly the three supported names (parity-pinned vs. `SUPPORTED_NETWORKS`); governance passphrase-hash scan green over new JSON files in every `npm run check`; mainnet refusal pinned at schema (#94/#96), resolver, planner forged-input (#96), and CLI (#98 is version; network refusal pre-existing suites). |
| RPC only; no Horizon; SDK boundary | Hold | No new dependencies (explicitly no `ajv`); no SDK imports added outside `packages/stellar` tests' existing public-helper usage; governance import/Horizon/JSON-view bans green. |
| Runtime validator remains authoritative | Hold | `schema.ts` semantics unchanged by Phase 4 (only resolver *messages* changed in #92; codes/paths/order identical, existing suites pass unmodified). Schema descriptions state runtime-enforced remainders. |
| No version<1 acceptance / no silent coercion | Hold | P4-05 matrix: missing/non-integer/other-integer fail closed at core and CLI; evolution rules documented (#98 spec paragraph, #100 §8). |
| Secrets never in docs/examples/fixtures/errors | Hold | Fixtures carry no `seed` field and only synthetic placeholder keys (asserted in #94 suite); secret-shaped inputs asserted non-echoed in #96; governance scan green. |
| No publish/tag/release; no self-merge | Hold | All manifests still `private: true`; no tags/releases; every Phase 4 PR open awaiting maintainer merge. |
| Three-package architecture | Hold | New artifacts live in `schemas/`, `examples/manifests/`, and existing `packages/core`/`apps/cli` test trees; no package changes. |

## 5. Drift findings

**Resolved during Phase 4:** no machine-readable schema existed (published, #91); resolver messages didn't distinguish alias vs canonical-identity self-reference (#92); no starter/invalid example fixtures (#94); field-level messages unpinned (#96); version behavior unpinned beyond spot checks (#98); no evolution/IDE guidance (#100).

**Deferred observations (documented, non-critical):**

- JSON Schema cannot express StrKey checksums, the int64 amount maximum, UTF-8 *byte* limits (vs. characters), flag overlaps, or cross-resource references. The schema descriptions state this; an engine-based validator (e.g. `ajv`) remains a possible follow-up only with explicit dependency approval.
- The schema network enum is exact-case, while the runtime name check trims/lowercases before mainnet refusal — the schema is intentionally the stricter canonical form (documented in PR #91).
- Phase 3 carryovers unchanged by Phase 4: reserved-but-unemitted reconciler `NETWORK_MISMATCH` label, `paths.ts` wiring + registry entries for its codes, legacy `Live seed execution…` diagnostic noun, manual registry maintenance. See the Phase 3 audit (§5) in PR #89.

## 6. Exceptions, risks, and deferred items

- **E1 — Merges pending.** At audit time 23 PRs are open (17 Phase 3 + 6 Phase 4); `main` remains at `9e9686a`. Phase 4 is complete as reviewed work product, not yet landed code.
- **E2 — Phase 3 dependency.** Phase 4 proceeded under the documented exception in #90. Outstanding Phase 3 maintainer decisions (copyright holder for #69, label taxonomy) still gate plain completion of both phases and the #29 README badge.
- **E3 — Stacking.** #67, #89 (Phase 3 audit), and this audit PR target the P3-01 branch (#65); retarget to `main` if #65 merges first.
- **E4 — Local E2E limitation.** `npm run test:e2e` was re-attempted locally for this audit and again blocked before any test ran by the same Docker Desktop storage fault recorded in the Phase 3 audit (containerd blob I/O error; 5 skipped). E2E evidence of record is the GitHub Disposable Quickstart E2E workflow, green on the baseline and every Phase 3/4 branch PR including this one.
- **E5 — Merge-order references.** #100 §8 references the P4-01 schema path (#91, not yet on `main`); #98 (spec §2 paragraph) and #100 (spec §8 + version row) edit the same file in disjoint regions — auto-merge expected, trivial conflict possible. No other Phase 4 file overlaps exist.
- **E6 — Deferred follow-ups.** §5 items. Full engine-based schema validation, if ever wanted, needs explicit dependency approval (currently out of scope per #24).

Residual risk is ordinary review risk over unmerged PRs. Phase 4 changed no runtime semantics except resolver diagnostic text (#92); everything else is additive artifacts/tests/docs.

## 7. Verification performed for this audit

- Local (this stacked branch = `main` + roadmap/audit docs): `npm run build` passed; `npm run check` passed (23 files / 425 tests, incl. governance scans).
- Local Quickstart E2E: re-attempted; blocked by the Docker daemon fault in E4 (0 tests executed locally).
- GitHub: queried all open PRs at audit time — #65, #67, #69, #70, #71, #72, #73, #74, #75, #77, #79, #81, #83, #84, #85, #87, #89, #91, #92, #94, #96, #98, #100 all `CLEAN`/`MERGEABLE` with zero failed checks (Linux, Windows, Quickstart E2E, CodeQL, Dependency Review).
- Baseline: `main@9e9686a` evidence recorded in `PROGRESS.md` (check/build/audit/CI/E2E green).

## 8. Verdict

**`COMPLETE_WITH_EXCEPTIONS`**

Justification: all roadmap §7 completion criteria are met in implementation — the schema accurately and non-contradictorily represents the contract as far as JSON Schema can express it, invalid manifests produce pinned actionable errors, and examples pass validation — with every item delivered as a CI-green PR carrying mutation or audit evidence. Exceptions are merge/decision-gated (E1–E3), one evidence limitation (E4), merge-order notes (E5), and documented non-critical follow-ups (E6); no incomplete implementation was found.

To reach plain `COMPLETE` on `main`: merge the Phase 3 + Phase 4 stacks (retargeting stacked PRs if #65 lands first), resolve the Phase 3 maintainer decisions (copyright holder, labels), update `PROGRESS.md` with merge SHAs, and close #90/#63. Phase 5 remains gated until then or an explicit maintainer exception.
