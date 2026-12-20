# Verification ledger

The local environment was macOS arm64 with Node 26.5.1, npm 11.17.0 and Docker 28.5.1. Node 24 rows used the separate 24.13.0 executable. The minimum packaged runtime was exercised through pinned Node 22.12.0 npm exec. Each table groups commands by base SHA. An asterisk denotes uncommitted changes on that base. Temporary directory names are parameterized to avoid tying reproduction to one machine. Times are seconds. Counts are per invocation. The aggregate release check repeats the same Vitest suite. Do not sum reruns.

## Reading the results

* Original clean run — 1,084 Vitest tests in 98 files, 2 action integration checks and 7 release, contract and security tests. Baseline Quickstart passed 36 tests in 11 files.
* Combined functional run at `ee403f3c3b0bf30ea946223646b88a2dc946f769` — 1,101 Vitest tests in 98 files plus 2 action checks and 7 release tests. Disposable Quickstart passed all 36 tests in 11 files in 726.82 seconds. No skips or failures in those suites. The additional workflow-order test is recorded separately. Vitest mixes unit, integration and governance tests. The runner does not classify all of them individually.
* Clean combined audit snapshot `a3bf3db1c8f94b3637930011ed0ecab0b03de116` includes the onboarding Windows fix, four process-interruption cases, signer tie-breaking and the workflow guard. The build, examples, documentation check (95 files and 1,036 relative links), 1,106 Vitest cases in 98 files, 7 release cases and 3 workflow tests passed. No failures or skips in these runs. npm reported zero vulnerabilities. The separate clean install matched all three expected archive hashes and passed help, version, validation and planning.
* Current clean main at `06df87d` passed 1,100 Vitest cases, seven release library and contract cases, two workflow tests and a separate command-line consumer. Hosted [main workflows](11-github-sync-report.md) passed. The onboarding, archive modes and audit branches add coverage beyond that revision.
* `npm run check` includes typecheck, lint and Vitest. `npm run release:check` adds example validation, documentation drift, release, API and contract verification, isolated install, reproducibility and security library tests. Six example cases include expected negative fixtures. Local SBOM verification uses the production lockfile and checks archive integrity.
* The read-only [network record](08-live-network-evidence.md) and [security review](05-security-audit.md) explain expected negative results and boundaries. No secret material, signed envelopes or raw command output are retained in this report.

## Exceptions and reruns

| Runs | Interpretation |
|---|---|
| red241, red242, red243, red244, red245, red250 | Intentional negative controls on the original implementations. Respectively missing authorization, cache/order and resource omissions, preview mismatches, onboarding drift, missing archive gates and pending timing. Follow the corresponding green, final or gates rows. |
| fix241 | The full run caught an outdated authorized signer fixture after rebuilding. The initial targeted invocation alone used stale workspace output. Rebuilt and reran both after updating explicit fixture opt-in. |
| green250 | A new assertion inspected the first sorted attempt instead of selecting the observed hash. Corrected the assertion to check exactly that transaction and reran both suites. |
| readme, walk | Early failed live trials. The first reached RPC before the faucet. The second reached pending ledger results. Both were resolved in finalwalk and lifecycle. |
| Initial verify and payment verify | Exit 5 was expected for missing initial state and for read-only payment reconciliation. |
| cli-invalid | Exit 2 and a structured usage error were required for all 13 commands. |
| registry | E404 on three public name lookups. No registry ownership conclusion. |
| crash-2 | The focused interruption and ordering tests passed. The full run caught missing links while the audit was being assembled on a branch without the new readiness script. The integrated audit-preview rerun passed 1,106 tests, all 3 action guard tests and 1,020 relative links. |
| windows-delay, windows-control | Reproduced the hosted failure with a real 1.2 second delay and a simulated one-second change before the send. Delaying with a frozen date did not reproduce it. Matching the two test-only timeout settings passed all 29 cases under simulated elapsed time, then 1,101 tests and the documentation check. |
| permissions-red-4 | A clean build and a second build after npm relinked the existing bin on the same commit had different tar modes and CLI hashes. The discrepancy is documented in [candidate integrity](12-release-readiness.md). Both manifest comparisons passed after normalization. |
| permissions-test-1 | npm pack could not use its cache in the restricted environment. The retry with normal cache access and a fresh output directory produced all three packages. |
| Consumer allowlist | An initial custom pre-install assertion excluded all TypeScript sources. The packager deliberately ships those sources with maps. Reviewed the allowlist and reran actual clean installs, entrypoint, help, validation and planning. |
| architecture | The first scan included a type-only edge. A second pass excluded it and confirmed the emitted modules. |

## Command record

The temporary helper for public reads performs the four calls in [the SAC evidence](08-live-network-evidence.md#network-and-sac-inspection) using the Stellar package. The architecture helper enumerates tracked production TypeScript with the compiler API. Their local paths describe one-off audit probes. They are not package scripts. Individual CLI calls in the walkthrough and smoke records used fresh, non-persisted test-only environment entropy.

### `7e767aefaf0174e5a66e6476016a9e91a6e521c6`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| baseline-0 | `npm ci` | 0 | 1.62 | found 0 vulnerabilities |
| baseline-1 | `npm run check` | 0 | 19.77 | Test Files  98 passed (98) · Tests  1084 passed (1084) |
| baseline-2 | `npm run build` | 0 | 0.16 | — |
| baseline-3 | `npm run validate:examples` | 0 | 1.19 | — |
| baseline-4 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| baseline-5 | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 2 · pass 2 · fail 0 · skipped 0 |
| baseline-6 | `npm audit` | 0 | 0.57 | found 0 vulnerabilities |
| baseline-7 | `npm run release:check` | 0 | 24.81 | Test Files  98 passed (98) · Tests  1084 passed (1084) · tests 2 · pass 2 · fail 0 · skipped 0 · tests 3 · pass 3 · fail 0 · skipped 0 · tests 2 · pass 2 · fail 0 · skipped 0 |
| baseline-8 | `npm run release:pack` | 0 | 0.96 | — |
| baseline-9 | `npm run security:verify -- --release artifacts/packages` | 0 | 0.29 | — |
| baseline-live-0 | `npm ci` | 0 | 1.31 | found 0 vulnerabilities |
| baseline-live-1 | `npm run build` | 0 | 1.49 | — |
| red241-0\* | `npm test -- packages/stellar/test/signing.test.ts` | 1 | 0.85 | Test Files  1 failed (1) · Tests  1 failed / 9 passed (10) |
| fix241-0\* | `npm test -- packages/stellar/test/signing.test.ts packages/stellar/test/claimable-builder.test.ts apps/cli/test/claimable-execution.test.ts` | 0 | 0.59 | Test Files  3 passed (3) · Tests  30 passed (30) |
| fix241-1\* | `npm run check` | 1 | 17.84 | Test Files  1 failed / 97 passed (98) · Tests  1 failed / 1084 passed (1085) |
| fix241-2\* | `npm run build` | 0 | 0.15 | — |
| fix241-3\* | `npm run release:contract` | 0 | 0.26 | — |
| fix241-4\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| green241-0\* | `npm run build` | 0 | 0.14 | — |
| green241-1\* | `npm test -- packages/stellar/test/signing.test.ts packages/stellar/test/claimable-builder.test.ts apps/cli/test/claimable-execution.test.ts` | 0 | 0.58 | Test Files  3 passed (3) · Tests  30 passed (30) |
| green241-2\* | `npm run check` | 0 | 17.45 | Test Files  98 passed (98) · Tests  1085 passed (1085) |
| red242-0\* | `npm test -- packages/core/test/project.test.ts` | 1 | 0.47 | Test Files  1 failed (1) · Tests  9 failed / 8 passed (17) |
| fix242-0\* | `npm run build` | 0 | 1.2 | — |
| fix242-1\* | `npm test -- packages/core/test/project.test.ts apps/cli/test/project-profiles.test.ts` | 0 | 0.76 | Test Files  2 passed (2) · Tests  22 passed (22) |
| fix242-2\* | `npm run check` | 0 | 17.49 | Test Files  98 passed (98) · Tests  1093 passed (1093) |
| fix242-3\* | `npm run release:contract` | 0 | 0.26 | — |
| fix242-4\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| green242-0\* | `npm run check` | 0 | 17.45 | Test Files  98 passed (98) · Tests  1094 passed (1094) |
| green242-1\* | `npm run build` | 0 | 0.15 | — |
| red243-0\* | `npm test -- packages/core/test/plan-preview.test.ts packages/core/test/pool-manifest.test.ts` | 1 | 0.86 | Test Files  2 failed (2) · Tests  3 failed / 5 passed (8) |
| green243-0\* | `npm run build` | 0 | 0.76 | — |
| green243-1\* | `npm test -- packages/core/test/plan-preview.test.ts packages/core/test/pool-manifest.test.ts` | 0 | 0.78 | Test Files  2 passed (2) · Tests  8 passed (8) |
| green243-2\* | `npm run check` | 0 | 17.79 | Test Files  98 passed (98) · Tests  1087 passed (1087) |
| green243-3\* | `npm run release:contract` | 0 | 0.27 | — |
| green243-4\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| red244-0\* | `npm test -- test/adoption-examples.test.ts` | 1 | 0.69 | Test Files  1 failed (1) · Tests  1 failed / 1 passed (2) |
| green244-0\* | `npm run build` | 0 | 0.69 | — |
| green244-1\* | `npm test -- test/adoption-examples.test.ts test/docs-drift.test.ts` | 0 | 0.57 | Test Files  2 passed (2) · Tests  9 passed (9) |
| green244-2\* | `npm run check` | 0 | 16.95 | Test Files  98 passed (98) · Tests  1085 passed (1085) |
| green244-3\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| baseline-live-2 | `npm run test:e2e` | 0 | 611.38 | Test Files  11 passed (11) · Tests  36 passed (36) |

### `818ad7c785a54d5f0070250c2183e274cb1c7bbd`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| combined-0 | `npm ci` | 0 | 1.54 | found 0 vulnerabilities |
| combined-1 | `npm run check` | 0 | 19.54 | Test Files  98 passed (98) · Tests  1099 passed (1099) |
| combined-2 | `npm run build` | 0 | 0.14 | — |
| combined-3 | `npm run validate:examples` | 0 | 1.18 | — |
| combined-4 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| combined-5 | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 2 · pass 2 · fail 0 · skipped 0 |
| combined-6 | `npm audit` | 0 | 0.62 | found 0 vulnerabilities |
| public-0 | `node apps/cli/dist/bin.js doctor --network testnet --rpc-url https://soroban-testnet.stellar.org --json` | 0 | 0.47 | — |
| public-1 | `node apps/cli/dist/bin.js doctor --network futurenet --rpc-url https://rpc-futurenet.stellar.org --json` | 0 | 1.21 | — |
| combined-7 | `npm run release:check` | 0 | 23.97 | Test Files  98 passed (98) · Tests  1099 passed (1099) · tests 2 · pass 2 · fail 0 · skipped 0 · tests 3 · pass 3 · fail 0 · skipped 0 · tests 2 · pass 2 · fail 0 · skipped 0 |
| combined-8 | `npm run release:pack` | 0 | 0.94 | — |
| combined-9 | `npm run security:verify -- --release artifacts/packages` | 0 | 0.29 | — |
| readme-start | `docker run -d --rm -p 127.0.0.1:8000:8000 --name reseed-quickstart docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b --local --enable rpc` | 0 | 0.11 | — |
| readme-health | `curl -fsS -H 'Content-Type: application/json' http://127.0.0.1:8000/rpc -d '{"jsonrpc":"2.0","id":1,"method":"getHealth","params":{}}'` | 0 | 0.01 | — |
| readme-0 | `node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json` | 0 | 0.19 | — |
| readme-1 | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.18 | — |
| readme-plan-again | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.18 | — |
| readme-initial | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --json` | 5 | 0.22 | — |
| readme-2 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run` | 0 | 0.23 | — |
| readme-3 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 4 | 0.24 | — |
| readme-recover | `node apps/cli/dist/bin.js recover --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --resolve --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.22 | — |
| readme-resume | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 4 | 0.24 | — |
| readme-stop | `docker stop reseed-quickstart` | 0 | 1.2 | — |
| archive-install | `npm install --prefix <evidence>/clean-install-<temporary> --prefer-offline --ignore-scripts --no-audit --no-fund <candidate>/artifacts/packages/reseed-stellar-1.0.0-rc.1.tgz <candidate>/artifacts/packages/reseed-core-1.0.0-rc.1.tgz <candidate>/artifacts/packages/reseed-cli-1.0.0-rc.1.tgz` | 0 | 2.18 | — |
| archive-bin0 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.48 | — |
| archive-bin1 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.17 | — |
| archive-bin2 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.17 | — |
| archive-bin3 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| combined-10 | `npm run test:e2e` | 0 | 595.9 | Test Files  11 passed (11) · Tests  36 passed (36) |

### `6ac56d7710d5ad5130577e31f19063dbcf991287`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| warm244-0\* | `npm run build` | 0 | 0.15 | — |
| readme-start\* | `docker run -d --rm -p 127.0.0.1:8000:8000 --name reseed-quickstart docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b --local --enable rpc` | 0 | 0.14 | — |
| warm244-1\* | `npm run check` | 0 | 16.71 | Test Files  98 passed (98) · Tests  1085 passed (1085) |
| warm244-2\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| walk-ready\* | `node scripts/wait-quickstart.mjs` | 0 | 15.85 | — |
| walk-0\* | `node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json` | 0 | 0.18 | — |
| walk-1\* | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.18 | — |
| walk-plan-again\* | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.18 | — |
| walk-initial\* | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --json` | 5 | 0.22 | — |
| walk-2\* | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run` | 0 | 0.23 | — |
| walk-3\* | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 4 | 2.19 | — |
| walk-recover\* | `node apps/cli/dist/bin.js recover --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --resolve --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.22 | — |
| walk-resume\* | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 4 | 0.28 | — |
| walk-stop\* | `docker stop reseed-quickstart` | 0 | 1.25 | — |

### `cfaf466b12303b9d8d3d7ef8724ec8be40a0a721`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| red250-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 1 | 1.09 | Test Files  1 failed (1) · Tests  2 failed / 27 passed (29) |
| green250-0\* | `npm run build` | 0 | 0.93 | — |
| green250-1\* | `npm test -- apps/cli/test/executor-composition.test.ts apps/cli/test/executor-runner.test.ts` | 1 | 1.05 | Test Files  1 failed / 1 passed (2) · Tests  1 failed / 52 passed (53) |
| green250-2\* | `npm run check` | 1 | 17.28 | Test Files  1 failed / 97 passed (98) · Tests  1 failed / 1086 passed (1087) |
| green250-3\* | `npm run release:contract` | 0 | 0.26 | — |
| green250-4\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| final250-0\* | `npm test -- apps/cli/test/executor-composition.test.ts apps/cli/test/executor-runner.test.ts` | 0 | 0.82 | Test Files  2 passed (2) · Tests  53 passed (53) |
| final250-1\* | `npm run check` | 0 | 16.61 | Test Files  98 passed (98) · Tests  1087 passed (1087) |
| final250-2\* | `npm run build` | 0 | 0.15 | — |
| final250-3\* | `npm run release:contract` | 0 | 0.26 | — |
| final250-4\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| red245-0\* | `node --test .github/actions/reseed/integration.test.mjs` | 1 | 0.08 | tests 3 · pass 2 · fail 1 · skipped 0 |
| gates245-0\* | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 3 · pass 3 · fail 0 · skipped 0 |
| gates245-1\* | `npm run build` | 0 | 0.68 | — |
| gates245-2\* | `npm run validate:examples` | 0 | 1.3 | — |
| gates245-3\* | `node scripts/check-docs-drift.mjs` | 0 | 0.06 | — |

### `0477399c13834a95eeced28108f882cc9ab6ff76`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| smoke-validate | `node apps/cli/dist/bin.js validate <evidence>/public-test-only-<temporary>/payment.json --json` | 0 | 0.18 | — |
| smoke-plan | `node apps/cli/dist/bin.js plan <evidence>/public-test-only-<temporary>/payment.json --json` | 0 | 0.18 | — |
| smoke-dry | `node apps/cli/dist/bin.js apply <evidence>/public-test-only-<temporary>/setup.json --rpc-url https://soroban-testnet.stellar.org --dry-run --json` | 0 | 3.18 | — |
| smoke-setup | `node apps/cli/dist/bin.js apply <evidence>/public-test-only-<temporary>/setup.json --rpc-url https://soroban-testnet.stellar.org --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --friendbot-url https://friendbot.stellar.org/ --json` | 0 | 19.39 | — |
| smoke-setup-verify | `node apps/cli/dist/bin.js verify <evidence>/public-test-only-<temporary>/setup.json --rpc-url https://soroban-testnet.stellar.org --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --json` | 0 | 2.02 | — |
| smoke-payment | `node apps/cli/dist/bin.js apply <evidence>/public-test-only-<temporary>/payment.json --rpc-url https://soroban-testnet.stellar.org --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --allow-payments --json` | 0 | 8.26 | — |
| smoke-repeat | `node apps/cli/dist/bin.js apply <evidence>/public-test-only-<temporary>/payment.json --rpc-url https://soroban-testnet.stellar.org --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --allow-payments --json` | 0 | 3.91 | — |
| smoke-verify-payment | `node apps/cli/dist/bin.js verify <evidence>/public-test-only-<temporary>/payment.json --rpc-url https://soroban-testnet.stellar.org --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --json` | 5 | 2.28 | — |
| smoke-inspect\* | `node apps/cli/dist/bin.js inspect --network testnet --evidence-store <evidence>/public-test-only-<temporary>/evidence.json --export --json` | 0 | 0.18 | — |

### `7f8bd2794075426989f2272b0ea4d04f6cd56bd8`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| walkthrough-0 | `npm ci` | 0 | 1.93 | found 0 vulnerabilities |
| walkthrough-1 | `npm run build` | 0 | 0.2 | — |
| finalwalk-start | `docker run -d --rm -p 127.0.0.1:8000:8000 --name reseed-quickstart docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b --local --enable rpc` | 0 | 0.11 | — |
| finalwalk-ready | `node scripts/wait-quickstart.mjs` | 0 | 16.67 | — |
| finalwalk-0 | `node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json` | 0 | 0.19 | — |
| finalwalk-1 | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.17 | — |
| finalwalk-plan-again | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.17 | — |
| finalwalk-initial | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --json` | 5 | 0.21 | — |
| finalwalk-2 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run` | 0 | 0.22 | — |
| finalwalk-3 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 0 | 6.03 | — |
| finalwalk-4 | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc` | 0 | 0.22 | — |
| finalwalk-5 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 0 | 0.23 | — |
| finalwalk-6 | `node apps/cli/dist/bin.js status examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --json` | 0 | 0.22 | — |
| finalwalk-7 | `node apps/cli/dist/bin.js inspect --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --json` | 0 | 0.17 | — |
| finalwalk-export | `node apps/cli/dist/bin.js inspect --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --export --json` | 0 | 0.18 | — |
| finalwalk-resolve | `node apps/cli/dist/bin.js recover --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --resolve --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.21 | — |
| finalwalk-stop | `docker stop reseed-quickstart` | 0 | 1.22 | — |
| read-0 | `node <evidence>/public-read.mjs` | 0 | 2.66 | — |
| read-1 | `node examples/integrations/plan.mjs examples/tutorials/local-fixture.json` | 0 | 0.16 | — |

### `ee403f3c3b0bf30ea946223646b88a2dc946f769`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| candidate-0 | `npm ci` | 0 | 1.96 | found 0 vulnerabilities |
| candidate-1 | `npm run check` | 0 | 17.53 | Test Files  98 passed (98) · Tests  1101 passed (1101) |
| architecture-0 | `node <evidence>/architecture.mjs` | 0 | 0.23 | — |
| candidate-2 | `npm run build` | 0 | 0.15 | — |
| candidate-3 | `npm run validate:examples` | 0 | 1.18 | — |
| candidate-4 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| candidate-5 | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 2 · pass 2 · fail 0 · skipped 0 |
| candidate-6 | `npm audit` | 0 | 0.63 | found 0 vulnerabilities |
| architecture2-0 | `node <evidence>/architecture.mjs` | 0 | 0.51 | — |
| candidate-7 | `npm run release:check` | 0 | 23.51 | Test Files  98 passed (98) · Tests  1101 passed (1101) · tests 2 · pass 2 · fail 0 · skipped 0 · tests 3 · pass 3 · fail 0 · skipped 0 · tests 2 · pass 2 · fail 0 · skipped 0 |
| candidate-8 | `npm run release:pack -- --output artifacts/verified-packages` | 0 | 0.96 | — |
| candidate-9 | `npm run security:verify -- --release artifacts/verified-packages --output artifacts/verified-security` | 0 | 0.29 | — |
| candidate-cli-install | `npm install --prefix <evidence>/clean-install-<temporary> --prefer-offline --ignore-scripts --no-audit --no-fund <candidate>/artifacts/verified-packages/reseed-stellar-1.0.0-rc.1.tgz <candidate>/artifacts/verified-packages/reseed-core-1.0.0-rc.1.tgz <candidate>/artifacts/verified-packages/reseed-cli-1.0.0-rc.1.tgz` | 0 | 1.96 | — |
| candidate-cli-bin0 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.23 | — |
| candidate-cli-bin1 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.17 | — |
| candidate-cli-bin2 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.17 | — |
| candidate-cli-bin3 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| lifecycle-start | `docker run -d --rm -p 127.0.0.1:8000:8000 --name reseed-quickstart docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b --local --enable rpc` | 0 | 0.12 | — |
| lifecycle-ready | `node scripts/wait-quickstart.mjs` | 0 | 16.0 | — |
| lifecycle-0 | `node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json` | 0 | 0.17 | — |
| lifecycle-1 | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.17 | — |
| lifecycle-plan-again | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json` | 0 | 0.17 | — |
| lifecycle-initial | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --json` | 5 | 0.22 | — |
| lifecycle-2 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run` | 0 | 0.22 | — |
| lifecycle-3 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 0 | 6.69 | — |
| lifecycle-4 | `node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc` | 0 | 0.22 | — |
| lifecycle-5 | `node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json` | 0 | 0.23 | — |
| lifecycle-6 | `node apps/cli/dist/bin.js status examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --json` | 0 | 0.21 | — |
| lifecycle-7 | `node apps/cli/dist/bin.js inspect --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --json` | 0 | 0.17 | — |
| lifecycle-export | `node apps/cli/dist/bin.js inspect --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --export --json` | 0 | 0.17 | — |
| lifecycle-resolve | `node apps/cli/dist/bin.js recover --network quickstart --evidence-store <evidence>/reseed-readme-<temporary>/evidence.json --resolve --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.2 | — |
| data-update | `node apps/cli/dist/bin.js apply <evidence>/reseed-readme-<temporary>/update.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/update-evidence.json --json` | 0 | 4.27 | — |
| data-update-verify | `node apps/cli/dist/bin.js verify <evidence>/reseed-readme-<temporary>/update.json --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.22 | — |
| data-update-repeat | `node apps/cli/dist/bin.js apply <evidence>/reseed-readme-<temporary>/update.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/update-evidence.json --json` | 0 | 0.22 | — |
| data-delete | `node apps/cli/dist/bin.js apply <evidence>/reseed-readme-<temporary>/delete.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/delete-evidence.json --json` | 0 | 4.27 | — |
| data-delete-verify | `node apps/cli/dist/bin.js verify <evidence>/reseed-readme-<temporary>/delete.json --rpc-url http://127.0.0.1:8000/rpc --json` | 0 | 0.22 | — |
| data-delete-repeat | `node apps/cli/dist/bin.js apply <evidence>/reseed-readme-<temporary>/delete.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store <evidence>/reseed-readme-<temporary>/delete-evidence.json --json` | 0 | 0.22 | — |
| lifecycle-stop | `docker stop reseed-quickstart` | 0 | 1.15 | — |
| registry-0 | `npm view @reseed/stellar name version --json --registry=https://registry.npmjs.org` | 1 | 0.62 | — |
| registry-1 | `npm view @reseed/core name version --json --registry=https://registry.npmjs.org` | 1 | 0.5 | — |
| registry-2 | `npm view @reseed/cli name version --json --registry=https://registry.npmjs.org` | 1 | 1.11 | — |
| candidate-10 | `npm run test:e2e` | 0 | 726.82 | Test Files  11 passed (11) · Tests  36 passed (36) |
| cli-use-0 | `node apps/cli/dist/bin.js init <evidence>/cli-<temporary>/new --network quickstart --json` | 0 | 0.33 | — |
| cli-use-1 | `node apps/cli/dist/bin.js doctor --json` | 0 | 0.19 | — |
| cli-use-2 | `node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| cli-use-3 | `node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json --json` | 0 | 0.19 | — |
| cli-use-4 | `node apps/cli/dist/bin.js export examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| cli-use-5 | `node apps/cli/dist/bin.js resolve <evidence>/cli-<temporary>/new/reseed.json --profile default --json` | 0 | 0.18 | — |
| cli-use-6 | `node apps/cli/dist/bin.js diff examples/tutorials/local-fixture.json --compare examples/tutorials/local-fixture.json --json` | 0 | 0.19 | — |
| cli-use-7 | `node apps/cli/dist/bin.js plan examples/manifests/valid-offers.json --json` | 0 | 0.19 | — |
| cli-invalid-init | `node apps/cli/dist/bin.js init --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-validate | `node apps/cli/dist/bin.js validate --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-resolve | `node apps/cli/dist/bin.js resolve --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-plan | `node apps/cli/dist/bin.js plan --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-apply | `node apps/cli/dist/bin.js apply --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-seed | `node apps/cli/dist/bin.js seed --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-verify | `node apps/cli/dist/bin.js verify --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-inspect | `node apps/cli/dist/bin.js inspect --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-recover | `node apps/cli/dist/bin.js recover --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-diff | `node apps/cli/dist/bin.js diff --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-status | `node apps/cli/dist/bin.js status --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-export | `node apps/cli/dist/bin.js export --unsupported --json` | 2 | 0.18 | — |
| cli-invalid-doctor | `node apps/cli/dist/bin.js doctor --unsupported --json` | 2 | 0.18 | — |
| node24-0 | `/usr/local/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.48 | — |
| node24-1 | `/usr/local/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.18 | — |
| node24-2 | `/usr/local/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate examples/tutorials/local-fixture.json --json` | 0 | 0.24 | — |
| node24-3 | `/usr/local/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan examples/manifests/valid-offers.json --json` | 0 | 0.32 | — |
| node26-0 | `/opt/homebrew/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.18 | — |
| node26-1 | `/opt/homebrew/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.19 | — |
| node26-2 | `/opt/homebrew/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| node26-3 | `/opt/homebrew/bin/node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan examples/manifests/valid-offers.json --json` | 0 | 0.18 | — |
| node2212-0 | `npm exec --yes --package=node@22.12.0 -- node --version` | 0 | 9.51 | — |
| node2212-1 | `npm exec --yes --package=node@22.12.0 -- node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.47 | — |
| node2212-2 | `npm exec --yes --package=node@22.12.0 -- node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.4 | — |
| node2212-3 | `npm exec --yes --package=node@22.12.0 -- node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate examples/tutorials/local-fixture.json --json` | 0 | 0.4 | — |
| node2212-4 | `npm exec --yes --package=node@22.12.0 -- node <evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan examples/manifests/valid-offers.json --json` | 0 | 0.42 | — |
| audit-preview-0\* | `npm run check` | 0 | 17.2 | Test Files  98 passed (98) · Tests  1106 passed (1106) |
| audit-preview-1\* | `npm run build` | 0 | 0.15 | — |
| audit-preview-2\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| audit-preview-3\* | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 3 · pass 3 · fail 0 · skipped 0 |
| audit-preview-4\* | `npm run release:contract` | 0 | 0.27 | — |

### `ab9e2363bb80fd48f90fb1cb28b76e758f994844`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| sync249-0 | `npm ci` | 0 | 1.62 | found 0 vulnerabilities |
| sync249-1 | `npm run check` | 0 | 19.43 | Test Files  98 passed (98) · Tests  1099 passed (1099) |
| sync249-2 | `npm run build` | 0 | 0.15 | — |
| sync249-3 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| docs249-0\* | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| docs249-1\* | `node apps/cli/dist/bin.js diff examples/projects/basic/reseed.json --profile local --compare-profile local-dev --json` | 0 | 0.18 | — |
| docs249-2\* | `npm test -- test/docs-drift.test.ts test/adoption-examples.test.ts` | 0 | 0.56 | Test Files  2 passed (2) · Tests  9 passed (9) |

### `e2fdf2571f3adce124e7fdc42687bd9ed7cae39a`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| audit-tests-0\* | `npm test -- apps/cli/test/setoptions-execution.test.ts` | 0 | 1.48 | Test Files  1 passed (1) · Tests  53 passed (53) |
| audit-tests-1\* | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 3 · pass 3 · fail 0 · skipped 0 |
| crash-0\* | `npm run build` | 0 | 0.71 | — |
| crash-1\* | `npm test -- apps/cli/test/executor-evidence-store.test.ts apps/cli/test/setoptions-execution.test.ts` | 0 | 1.73 | Test Files  2 passed (2) · Tests  76 passed (76) |
| crash-2\* | `npm run check` | 1 | 17.92 | Test Files  1 failed / 97 passed (98) · Tests  1 failed / 1102 passed (1103) |

### `68b63b644aaa36e50ce3a0076cd815f3656f23af`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| integrated249-0 | `npm run build` | 0 | 0.66 | — |
| integrated249-1 | `npm run check` | 0 | 16.84 | Test Files  98 passed (98) · Tests  1101 passed (1101) |
| integrated249-2 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| integrated249-3 | `npm run release:contract` | 0 | 0.26 | — |
| windows-clock-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 0 | 0.72 | Test Files  1 passed (1) · Tests  29 passed (29) |
| windows-boundary-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 0 | 1.98 | Test Files  1 passed (1) · Tests  29 passed (29) |
| windows-delay-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 1 | 2.0 | Test Files  1 failed (1) · Tests  1 failed / 28 passed (29) |
| windows-control-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 1 | 0.74 | Test Files  1 failed (1) · Tests  1 failed / 28 passed (29) |
| windows-fixed-0\* | `npm test -- apps/cli/test/executor-composition.test.ts` | 0 | 0.73 | Test Files  1 passed (1) · Tests  29 passed (29) |
| windows-fixed-1\* | `npm run check` | 0 | 22.98 | Test Files  98 passed (98) · Tests  1101 passed (1101) |
| windows-fixed-2\* | `node scripts/check-docs-drift.mjs` | 0 | 0.08 | — |

### `a3bf3db1c8f94b3637930011ed0ecab0b03de116`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| report-combined-0 | `npm ci` | 0 | 1.91 | found 0 vulnerabilities |
| report-combined-1 | `npm run check` | 0 | 25.08 | Test Files  98 passed (98) · Tests  1106 passed (1106) |
| report-combined-2 | `npm run build` | 0 | 0.17 | — |
| report-combined-3 | `npm run validate:examples` | 0 | 1.17 | — |
| report-combined-4 | `node scripts/check-docs-drift.mjs` | 0 | 0.05 | — |
| report-combined-5 | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.08 | tests 3 · pass 3 · fail 0 · skipped 0 |
| report-combined-6 | `npm audit` | 0 | 0.55 | found 0 vulnerabilities |
| report-combined-7 | `npm run release:check` | 0 | 32.11 | Test Files  98 passed (98) · Tests  1106 passed (1106) · tests 2 · pass 2 · fail 0 · skipped 0 · tests 3 · pass 3 · fail 0 · skipped 0 · tests 2 · pass 2 · fail 0 · skipped 0 |
| report-combined-8 | `npm run release:pack -- --output artifacts/report-packages` | 0 | 0.95 | — |
| report-combined-9 | `npm run security:verify -- --release artifacts/report-packages --output artifacts/report-security` | 0 | 0.29 | — |
| report-combined-cli-install | `npm install --prefix <evidence>/clean-install-<temporary> --prefer-offline --ignore-scripts --no-audit --no-fund <candidate>/artifacts/report-packages/reseed-stellar-1.0.0-rc.1.tgz <candidate>/artifacts/report-packages/reseed-core-1.0.0-rc.1.tgz <candidate>/artifacts/report-packages/reseed-cli-1.0.0-rc.1.tgz` | 0 | 1.98 | — |
| report-combined-cli-bin0 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.54 | — |
| report-combined-cli-bin1 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.17 | — |
| report-combined-cli-bin2 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.17 | — |
| report-combined-cli-bin3 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan <candidate>/examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |

### `06df87d67a86316011e5b74a2e667e9152ed034c`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| main-06df87d-0 | `npm ci` | 0 | 1.48 | found 0 vulnerabilities |
| main-06df87d-1 | `npm run check` | 0 | 31.99 | Test Files  98 passed (98) · Tests  1100 passed (1100) |
| main-06df87d-2 | `npm run build` | 0 | 0.19 | — |
| main-06df87d-3 | `npm run validate:examples` | 0 | 1.41 | — |
| main-06df87d-4 | `node scripts/check-docs-drift.mjs` | 0 | 0.06 | — |
| main-06df87d-5 | `node --test .github/actions/reseed/integration.test.mjs` | 0 | 0.09 | tests 2 · pass 2 · fail 0 · skipped 0 |
| main-06df87d-6 | `npm audit` | 0 | 0.63 | found 0 vulnerabilities |
| main-06df87d-7 | `npm run release:check` | 0 | 35.48 | Test Files  98 passed (98) · Tests  1100 passed (1100) · tests 2 · pass 2 · fail 0 · skipped 0 · tests 3 · pass 3 · fail 0 · skipped 0 · tests 2 · pass 2 · fail 0 · skipped 0 |
| main-06df87d-8 | `npm run release:pack -- --output artifacts/initial-main-packages` | 0 | 1.18 | — |
| main-06df87d-9 | `npm run security:verify -- --release artifacts/initial-main-packages --output artifacts/initial-main-security` | 0 | 0.37 | — |
| main-06df87d-cli-install | `npm install --prefix <evidence>/clean-install-<temporary> --prefer-offline --ignore-scripts --no-audit --no-fund <main>/artifacts/initial-main-packages/reseed-stellar-1.0.0-rc.1.tgz <main>/artifacts/initial-main-packages/reseed-core-1.0.0-rc.1.tgz <main>/artifacts/initial-main-packages/reseed-cli-1.0.0-rc.1.tgz` | 0 | 2.22 | — |
| main-06df87d-cli-bin0 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.21 | — |
| main-06df87d-cli-bin1 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.18 | — |
| main-06df87d-cli-bin2 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate <main>/examples/tutorials/local-fixture.json --json` | 0 | 0.18 | — |
| main-06df87d-cli-bin3 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan <main>/examples/tutorials/local-fixture.json --json` | 0 | 0.19 | — |
| permissions-red-0 | `npm ci` | 0 | 1.34 | found 0 vulnerabilities |
| permissions-red-1 | `npm run release:pack -- --output artifacts/red-clean` | 0 | 2.77 | — |
| permissions-red-2 | `npm ci` | 0 | 2.21 | found 0 vulnerabilities |
| permissions-red-3 | `npm run release:pack -- --output artifacts/red-linked` | 0 | 1.23 | — |
| permissions-red-4 | `cmp artifacts/red-clean/release-manifest.json artifacts/red-linked/release-manifest.json` | 1 | 0.0 | — |
| permissions-test-0\* | `npm run release:test` | 0 | 0.15 | tests 3 · pass 3 · fail 0 · skipped 0 |
| permissions-test-1\* | `npm run release:pack -- --output artifacts/green-linked` | 1 | 0.39 | — |
| permissions-linked-0\* | `npm run release:pack -- --output artifacts/linked` | 0 | 0.93 | — |
| permissions-linked-1\* | `npm run check` | 0 | 35.24 | Test Files  98 passed (98) · Tests  1100 passed (1100) |
| permissions-linked-2\* | `node scripts/check-docs-drift.mjs` | 0 | 0.06 | — |
| permissions-linked-3\* | `npm run release:verify` | 0 | 5.86 | — |

### `a3b46f755719ce3374b2f0792555c69d086038f8`

| Run | Command | Exit | Seconds | Test output |
|---|---|---:|---:|---|
| permissions-linked-4 | `npm run security:verify -- --release artifacts/linked --output artifacts/linked-security` | 0 | 0.56 | — |
| permissions-clean-0 | `npm ci` | 0 | 2.12 | found 0 vulnerabilities |
| permissions-clean-1 | `npm run release:pack -- --output artifacts/clean` | 0 | 3.63 | — |
| permissions-clean-2 | `cmp artifacts/clean/release-manifest.json <packaging>/artifacts/linked/release-manifest.json` | 0 | 0.0 | — |
| permissions-clean-3 | `npm exec --yes --package=node@22.12.0 -- node --test scripts/release-lib.test.mjs` | 0 | 0.67 | # tests 3 · # pass 3 · # fail 0 · # skipped 0 |
| permissions-clean-4 | `npm ci` | 0 | 2.08 | found 0 vulnerabilities |
| permissions-clean-5 | `npm run release:pack -- --output artifacts/relinked` | 0 | 1.47 | — |
| permissions-clean-6 | `cmp artifacts/clean/release-manifest.json artifacts/relinked/release-manifest.json` | 0 | 0.0 | — |
| permissions-clean-7 | `npm run security:verify -- --release artifacts/clean --output artifacts/clean-security` | 0 | 0.39 | — |
| permissions-cli-install | `npm install --prefix <evidence>/clean-install-<temporary> --prefer-offline --ignore-scripts --no-audit --no-fund <clean-archive>/artifacts/clean/reseed-stellar-1.0.0-rc.1.tgz <clean-archive>/artifacts/clean/reseed-core-1.0.0-rc.1.tgz <clean-archive>/artifacts/clean/reseed-cli-1.0.0-rc.1.tgz` | 0 | 2.2 | — |
| permissions-cli-bin0 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --version` | 0 | 0.5 | — |
| permissions-cli-bin1 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed --help` | 0 | 0.23 | — |
| permissions-cli-bin2 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed validate <clean-archive>/examples/tutorials/local-fixture.json --json` | 0 | 0.23 | — |
| permissions-cli-bin3 | `<evidence>/clean-install-<temporary>/node_modules/.bin/reseed plan <clean-archive>/examples/tutorials/local-fixture.json --json` | 0 | 0.27 | — |
