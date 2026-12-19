# Phase-by-phase findings

> Read the [verification update](FOLLOW-UP.md) for the later owner decisions, path recovery, package evidence and outstanding release gates. The assessment below preserves the earlier snapshot.

The initial column is the historical label from the progress ledger. The assessment uses the narrower evidence available on the combined implementation. Each phase links to its detailed acceptance rows, tests, changes and documentation.

| Phase | Historical | Assessed | Finding and remaining work |
|---|---|---|---|
| [1. Initial architecture](02-requirements-traceability.md#p01) | Complete | VERIFIED COMPLETE | No runtime import cycle. Consumers need all three archives. |
| [2. Execution engine](02-requirements-traceability.md#p02) | Complete | VERIFIED COMPLETE | A fresh NOT_FOUND used to halt immediately. #251 bounds reads. Expired evidence remains unresolved. |
| [3. Engineering hardening](02-requirements-traceability.md#p03) | Complete | BLOCKED | Copyright attribution requires owner confirmation. No new labels or license edits. |
| [4. Manifest schema and validation](02-requirements-traceability.md#p04) | Complete | VERIFIED COMPLETE | Schema parity tests cover fixtures. Cross-reference checks remain runtime responsibilities. |
| [5. Contributor and CI experience](02-requirements-traceability.md#p05) | Complete | VERIFIED COMPLETE | Historical Windows timeout has a 30 second allowance. The polling fixture now crosses a second boundary deliberately. #245 adds explicit Linux drift and example gates. |
| [6. Account data management](02-requirements-traceability.md#p06) | Complete | VERIFIED COMPLETE | Creation, update and deletion verified on disposable Quickstart. Distinct intents retained separate evidence. |
| [7. Claimable balance management](02-requirements-traceability.md#p07) | Complete | VERIFIED COMPLETE | #246 checks create opt-in independently. Orphan IDs cannot be discovered from balances. |
| [8. Signer and threshold convergence](02-requirements-traceability.md#p08) | Complete | VERIFIED COMPLETE | Ledger authorization can change between preflight and inclusion. A synthetic equal-hint ordering test checks the full-key tie-break. This is narrower than an on-ledger collision. External signing remains unsupported. |
| [9. Classic operation coverage](02-requirements-traceability.md#p09) | Complete with exceptions | PARTIALLY IMPLEMENTED | See family table. No inferred path settlement, account merge or legacy AllowTrust. |
| [10. Manifest profiles and environments](02-requirements-traceability.md#p10) | Complete | VERIFIED COMPLETE | #247 covers shared imports and six version 2 arrays. Public variables are visible. |
| [11. Advanced planning and preview](02-requirements-traceability.md#p11) | Complete | VERIFIED COMPLETE | Fixed reserve alias changes, sponsored windows and SAC disposition. Fees are estimates. |
| [12. Recovery and evidence management](02-requirements-traceability.md#p12) | Complete | VERIFIED COMPLETE | Checksums detect corruption. Directory sync is best effort and lost evidence may block further execution. |
| [13. Project tooling](02-requirements-traceability.md#p13) | Complete | VERIFIED COMPLETE | Updated flags and operation descriptions. Deprecated seed is still an alias. |
| [14. GitHub Actions integration](02-requirements-traceability.md#p14) | Complete with exceptions | BLOCKED | Repository environment was absent. Configure and approve protected Testnet separately before hosted execution. |
| [15. Package distribution](02-requirements-traceability.md#p15) | Complete with exceptions | PARTIALLY IMPLEMENTED | Private distribution passed. #254 normalizes archive modes. npm ownership and actual registry publication are separate. |
| [16. Compatibility and supply-chain security](02-requirements-traceability.md#p16) | Complete with exceptions | PARTIALLY IMPLEMENTED | Unsigned inputs only. Sign-off and any required attestations are outstanding. |
| [17. Execution reporting](02-requirements-traceability.md#p17) | Complete | VERIFIED COMPLETE | Durations and ledgers vary. An execution result does not certify ledger convergence. |
| [18. Ecosystem adoption](02-requirements-traceability.md#p18) | Complete | IMPLEMENTED BUT UNVERIFIED | The tutorial and recovery checks passed. The [feedback channel](../../../../.github/ISSUE_TEMPLATE/feedback.md) exists. Community use was not independently verified. |
| [19. Governance and sustainability](02-requirements-traceability.md#p19) | Complete | PARTIALLY IMPLEMENTED | Single owner. Independent review coverage and support duration require real maintainers. |
| [20. Reseed 1.0](02-requirements-traceability.md#p20) | Release candidate | BLOCKED | RC only. See the release decision. No stable approval, tag or publication. |

## Operation-level assessment

The [trace](02-requirements-traceability.md#p09) covers the common validation, planning, authorization and verification obligations. [Live results](08-live-network-evidence.md) distinguish direct RPC observations from adapter tests. Each family links to a runnable example. Use the [manifest reference](../../../manifest-specification.md) to interpret the fixture fields. After `npm ci` and `npm run build`, run `npm run test:e2e` with Docker available. The tests create disposable networks, exercise each operation and assert the observed state. Run `node apps/cli/dist/bin.js plan examples/manifests/valid-offers.json --json` to inspect an offer offline.

| Family | Evidence and decision |
|---|---|
| [Accounts, credit and trust](../../../../test/e2e/quickstart-tutorial.e2e.ts) | Friendbot funding, a signed create-account, credit trustline and issuer payment passed on public Testnet. Plain transfers discharge by attempt identity only. |
| [Account data](../../../../test/e2e/quickstart-tutorial.e2e.ts) | Quickstart created, updated, then deleted the named entry. Each changed intent had its own retained journal after the previous scope verified. Each repeat had zero submissions. Missing values are rejected. A null value explicitly removes an entry. |
| [Claimable balances](../../../../test/e2e/quickstart-claimable-recovery.e2e.ts) | Builder prediction includes the operation index. Result decoding iterates successful create operations. The recovery path matches the predicted ID against transaction result evidence. Predicate tests cover ledger time. Alias recovery cannot recreate missing history. |
| [Signers](../../../../test/e2e/quickstart-signer-convergence.e2e.ts) | The differential engine normalizes weights and thresholds, preserves undeclared signers, evaluates reachable authority and emits an atomic change. Direct tests cover lockout, authorization and signature handling. Quickstart exercises co-signer continuity and removal. External signers are unsupported. |
| [Flags and sequence](../../../../test/e2e/quickstart-bump-trustline-flags.e2e.ts) | Live tests exercise issuer flag prerequisites, authorization, an absolute bump target and a repeat. A bump can invalidate another pending transaction. |
| [Strict send and receive](../../../../test/e2e/quickstart-path-payments.e2e.ts) | Both execute with explicit bounds. The live test measures the receiving account and duplicate refusal. A successful operation can leave a nonzero command result. ADR-0011 D3 deliberately keeps these steps unknown. Extending ordinary payment checkpoint discharge to path transfers requires identity and migration design. |
| [Managed and passive offers](../../../../test/e2e/quickstart-offers.e2e.ts) | Live CLI sell creation, update and cancellation plus SDK-bound buy, passive and execution effects. Passive creation can return a managed sell result. An exact seller/offer read and bound transaction history are required. No order-book search. |
| [Sponsorship](../../../../test/e2e/quickstart-sponsorship.e2e.ts) | Required and implemented for declared targets in atomic begin/target/end windows. Live trustline and data sponsorship plus revocation. Other target combinations have less live evidence. RPC entry data alone does not identify the current sponsor. Claimable sponsorship transfer is outside the revocation design. |
| [Clawbacks](../../../../test/e2e/quickstart-clawbacks.e2e.ts) | Both issuer burns have dedicated evidence checks and disposable tests. Changed or unresolved burns block replay. |
| [Pool shares and liquidity](../../../../test/e2e/quickstart-pool-operations.e2e.ts) | [Live share limits](../../../../test/e2e/quickstart-pool-share.e2e.ts), deposits and withdrawals bind canonical reserve IDs, authorization and attempt evidence. #248 brings plan comparison into line. |
| Exclusions | Deprecated AllowTrust is superseded by SetTrustLineFlags. Account merge is excluded by ADR-0011. Arbitrary multi-transaction steps and live SAC deployment need further design. Atomic multi-operation execution is supported where explicitly modeled. Earlier steps can finish before an unsupported step halts. |

## Earlier exceptions

Historical unmerged stacks, a broken local Docker environment, missing balance codecs and unconfirmed BalanceIDs have subsequent implementation or test evidence. The v1 and v2 schema tests are fixture-based, with runtime reference validation. No third-party schema engine was introduced. The label taxonomy remains an optional maintainer choice. Funding now records intent separately from signed attempts. The credential origin of a faucet transaction cannot be inferred from a funded account. Version support, attribution, registry control and release approval remain open decisions.
