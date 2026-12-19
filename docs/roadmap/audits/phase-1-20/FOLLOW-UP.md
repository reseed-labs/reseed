# Phase 1–20 verification update · 19 December 2026

**Keep the private release candidate at `1.0.0-rc.1`.** This update supersedes the open findings below for the tested candidate. The [original phase matrix](03-phase-by-phase-audit.md) and [227 acceptance rows](02-requirements-traceability.md) describe the earlier audit. The twelve phases already verified retain their earlier results. Main remains at [06df87d](https://github.com/reseed-labs/reseed/commit/06df87d67a86316011e5b74a2e667e9152ed034c) at this snapshot. Independent review, integration and verification of the resulting main revision remain mandatory.

## Eight phases revisited

| Phase and acceptance rows | Finding on the candidate | Evidence and remaining gate |
|---|---|---|
| 3 · P03-02 | Verified | The owner confirmed Copyright 2026 Reseed Labs. [#260](https://github.com/reseed-labs/reseed/pull/260) checks the notice and Apache-2.0 metadata in all four manifests and the lockfile. The isolated consumer verified the license bytes of all three packages. |
| 9 · P09-04, P09-05, P09-18, P09-27, P09-28 | Verified for the approved families exercised | [#262](https://github.com/reseed-labs/reseed/pull/262) binds the resolved operation to source, sequence, transaction hash and delivery in the RPC envelope and result XDR. The [existing operation table](03-phase-by-phase-audit.md#operation-level-assessment) supplies the other families and exclusions. Review proposed [ADR 0016](https://github.com/reseed-labs/reseed/blob/0d052b2b8bb0ccf372dc21c1e7a87072b5d10da5/docs/adr/0016-path-payment-settlement.md). P09-06 remains outside scope under ADR 0011. |
| 14 · P14-03 | Hosted execution blocked | [#261](https://github.com/reseed-labs/reseed/pull/261) checks the caller before targeting the environment. Two valid fixtures passed and ten missing or insufficient protection configurations failed closed. The repository environment list was empty. A protected caller, reviewer and approved run are still required. The [direct Testnet smoke test](08-live-network-evidence.md) is separate. |
| 15 · P15-02 | Local distribution verified, registry blocked | [#254](https://github.com/reseed-labs/reseed/pull/254) and [#263](https://github.com/reseed-labs/reseed/pull/263) cover packaging, installation and identity. The registry session did not establish authority for the three scoped names. No public installation or publication is claimed. |
| 16 · P16-07, P16-09 | License and archive checks verified, provenance pending | [#263](https://github.com/reseed-labs/reseed/pull/263) checks the complete runtime inventory, exact SDK pin and rebuilt archive identities. Inputs and SBOM remain unsigned. Review the provenance method and verify any future attestations independently. |
| 18 · P18-07 | Intake verified, community use unverified | [#249](https://github.com/reseed-labs/reseed/pull/249) covers onboarding. [#260](https://github.com/reseed-labs/reseed/pull/260) checks the feedback and private reporting routes. GitHub listed the Developer feedback template. No independent submission was found in the observed issues or discussions. |
| 19 · P19-07, P19-09 | Support decision verified, independent review pending | The owner approved support for the latest minor release of each explicitly supported major starting at stable launch. Changes require an owner decision and public notice. [#260](https://github.com/reseed-labs/reseed/pull/260) preserves the pre-release policy. The [review policy finding](11-github-sync-report.md) remains open. |
| 20 · P20-01, P20-02, P20-06, P20-09 | Blocked | Snapshot checks passed for this candidate. An independent review of the API, CLI, exit codes, security and limitations, final main CI, distribution authority and explicit release approval are outstanding. Track [#252](https://github.com/reseed-labs/reseed/issues/252). |

## Settlement and recovery

The [path tests](https://github.com/reseed-labs/reseed/blob/0d052b2b8bb0ccf372dc21c1e7a87072b5d10da5/test/e2e/quickstart-path-payments.e2e.ts) measured 5 XLM for strict send and 4 XLM for strict receive on disposable Quickstart. Repeats signed and submitted nothing. A changed send limit was refused and the prior checkpoint stayed identical. A separate test dropped the response to a real submission. The journal was ambiguous and no checkpoint existed. A fresh CLI process confirmed the original hash, promoted the checkpoint without signing or submitting and the recipient gained exactly 2 XLM. Both cases passed together in 46.21 seconds with the final recovery fixture. The test initially assumed a particular journal format and was corrected to read through the evidence store.

Ordinary balance reconciliation still reports unknown for a path transfer. Evidence that is inconsistent, duplicated or no longer verifiable prevents promotion. Preserve the original store. The tests do not establish arbitrary routes, external signing, live contract deployment or support for excluded operations. The existing [network evidence](08-live-network-evidence.md) retains its original scope.

## Reproducible evidence

Local review revision `6d1bc6412bcd198f32e7f860044ae022cd10d674` combined the seven PRs at the heads below. This is a local integration snapshot. The recovery test, the later #263 test-only synchronization and this report postdate it. Use a clean checkout of each PR for review. Rebuild the integrated candidate before making any release decision.

| PR | Issue | Snapshot head | Scope |
|---|---|---|---|
| [249](https://github.com/reseed-labs/reseed/pull/249) | #244 | `b9123b8` | Onboarding and polling |
| [254](https://github.com/reseed-labs/reseed/pull/254) | #253 | `a3b46f7` | Archive permissions |
| [255](https://github.com/reseed-labs/reseed/pull/255) | #245 | `a92da84` | Candidate gates and audit |
| [260](https://github.com/reseed-labs/reseed/pull/260) | #256 | `7c5d84b` | Owner decisions and intake |
| [261](https://github.com/reseed-labs/reseed/pull/261) | #258 | `abd5c53` | Caller environment preflight |
| [262](https://github.com/reseed-labs/reseed/pull/262) | #257 | `6f48e04` | Path settlement |
| [263](https://github.com/reseed-labs/reseed/pull/263) | #259 | `92232f8` | Production inventory and archive identity |

The initial [Node 24 job on #263](https://github.com/reseed-labs/reseed/actions/runs/50523765016/job/155894682509) crossed a second boundary in the same polling mock previously corrected on #249. The isolated test-only change was applied to #263 at `7190b5f`. All 29 composition tests passed locally on Node 24 followed by 1,100 Vitest cases, four security tests and consumer verification. The combined snapshot already contained the same fixture. The release workflow test now imports its file reader locally to allow both workflow guards to integrate cleanly.

The combined snapshot passed `npm ci`, `npm run check`, `npm run build`, `npm run release:check`, `node --test .github/actions/reseed/integration.test.mjs` and `npm audit`. The runs covered 1,112 Vitest cases across 100 files, ten release, contract and security cases, four workflow checks, six example fixtures and 1,050 relative links. npm reported zero vulnerabilities at the time of the run. The full disposable Quickstart run passed 36 tests in 11 files in 711.55 seconds. These four test suites total 1,162 passes. Count repeated runs once. The new lost-response scenario was exercised separately after this snapshot.

After `npm run release:pack -- --output artifacts/verified-packages`, run `npm run security:verify -- --release artifacts/verified-packages --output artifacts/verified-security` with fresh output paths. A clean consumer installed the three archives. Version, help, tutorial validation and offer planning passed with Node 22.12.0, 24.13.0 and 26.5.1. The following SHA-256 digests bind only the local snapshot built with Node 26.5.1 and npm 11.17.0.

| File | SHA-256 |
|---|---|
| Stellar archive | `e6d22177de1777e9df660e2cdbc8411bbf301a01832243464abd40ab784c7daa` |
| Core archive | `73966ed4a44ebdda977acbaf537d98579fe8cced8f9010e696d6423a6b44e86f` |
| CLI archive | `321b6cb1570ffd58ac788e28183a3ac04ba58cca541bdb4fcf7e15f59b6e58b7` |
| Release manifest | `528111dbb440c81b1b97b42486d0813db05f0ca3372a7bcb6893d016ca9da066` |
| CycloneDX SBOM | `d3381b50fa96864d2ecd89e28a3a0e5d69eb4b3e27a5ae0961de48281fc34e12` |

The previous SBOM omitted three shared runtime dependencies. npm 10 and 11 now retain `debug`, `ms` and `@types/json-schema`. All 44 component references matched the installed packages at locked versions. The 41 external production packages had 38 MIT, two Apache-2.0 and one BSD-3-Clause declarations. A notice text check located matching text for all 41, including README notices for `agent-base` and `https-proxy-agent`. Three negative controls rejected an altered archive with a matching edited manifest, a stale version and a symlinked package.

## Review sequence

A different authorized maintainer must review the earlier same-author merges and the seven changes. Review #249 and #254 first, then #260–263 and the final audit on #255. Refresh the base and rerun each required check after integration. Record the final remote main SHA, full tests and artifact verification before reconsidering [release readiness](12-release-readiness.md). No permission change, publication, stable tag or later-phase work is authorized by this record.
