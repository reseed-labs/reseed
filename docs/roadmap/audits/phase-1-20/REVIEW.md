# Independent review packets

Use the [release decision issue](https://github.com/reseed-labs/reseed/issues/252) to locate the latest head references and integrated results. A passing run is evidence about a revision. This document records no approvals. See the [original findings](09-remediation-report.md) and [follow-up](FOLLOW-UP.md) for the earlier test snapshots.

## Reviewer procedure

Use a separate checkout for each PR. Set `n` to the review number. Inspect the changes before installing dependencies. Do not supply credentials to PR code. For a retrospective review inspect the merged commit and its actual parent instead of treating today's base as the original diff.

```bash
set -eu
repo=reseed-labs/reseed
gh pr view "$n" -R "$repo" --json state,author,headRefOid,baseRefName,mergeCommit,reviews,reviewDecision
gh pr checks "$n" -R "$repo"
expected=$(gh pr view "$n" -R "$repo" --json headRefOid --jq .headRefOid)
git fetch --no-tags origin main:refs/remotes/origin/main
git fetch --no-tags origin "refs/pull/$n/head"
reviewed=$(git rev-parse FETCH_HEAD)
test "$reviewed" = "$expected"
git diff --stat "origin/main...$reviewed"
git worktree add --detach "../review-$n" "$reviewed"
cd "../review-$n"
test "$(git rev-parse HEAD)" = "$expected"
```

Use a fresh shell for each PR. Fetch the PR separately so that `FETCH_HEAD` resolves to its commit. A zero-file diff on an open change warrants investigation. Inspect the full diff, including scripts, before executing the tests. From the trusted review checkout run the following.

```bash
npm ci
npm run build
npm run check
```

Compare the fetched SHA with the GitHub head before proceeding. For each open PR, review the complete diff and the tests below. Require both protected checks, successful cross-platform and security checks, resolved discussions and the applicable CODEOWNERS review. After every merge, update the next base, recheck the diff and wait for fresh CI. Written policy prohibits authors merging their own changes. Confirm an eligible independent actor can satisfy the actual rules. Never use a bypass. Record reviewer, commit, test commands and findings in the PR. A new head requires another review.

## Retrospective reviews first

All four historical PRs had ten passing checks and were merged by the author account. No independent review was recorded in the observed snapshot. Inspect each change with `git show <merge-commit>`. Document a dated retrospective finding and any required correction in #252. Do not backdate an approval.

| PR and actual merge | Scope and security impact | Evidence to reproduce | Limits and reviewer checks |
|---|---|---|---|
| [#246](https://github.com/reseed-labs/reseed/pull/246/files) · `cfaf466b` | Claimable balance creation now requires payment authorization at builder, adapter and signing boundaries. | Run `npm test -- claimable-builder.test.ts claimable-execution.test.ts signing.test.ts`. | Check opt-in denial at each path and allowed creates. Confirm claims and unrelated operations retain their own policies. Missing claim IDs cannot be reconstructed from balances. |
| [#247](https://github.com/reseed-labs/reseed/pull/247/files) · `bf2062df` | Project resolver enforces traversal budgets and composes all six v2 collections. Limits repeated graph visits and unintended omission. | Run `npm test -- project.test.ts`. | Check memoized shared imports, cycles, depth and resource order. Ensure public variables contain no secrets. Composition cannot guarantee live support for every resulting step. |
| [#248](https://github.com/reseed-labs/reseed/pull/248/files) · `e2fdf257` | Planner compares shared pool identities and counts sponsorship windows. Corrects misleading cost and identity previews. | Run `npm test -- plan-preview.test.ts pool-manifest.test.ts`. | Check a changed pool reserve alias, operation counts and unsupported execution paths. Fees remain estimates. |
| [#251](https://github.com/reseed-labs/reseed/pull/251/files) · `06df87d6` | CLI polls a freshly submitted pending hash with bounded reads. Prevents retrying the transfer while RPC visibility catches up. | Run `npm test -- executor-composition.test.ts`. Repeat on the #249 fixture across a second boundary. | Confirm one send, bounded polling, durable evidence and a halt on exhaustion. Expired RPC history remains unresolved. |

## Open PRs in recommended order

Each PR originally targeted main. The order below minimizes duplicated fixture changes and leaves the audit until the combined implementation can be checked. Reproduce the relevant commands in addition to the baseline procedure. See each linked checks page for real hosted runs.

| PR and scope | Architecture and security | Focused checks | Limit and acceptance decision |
|---|---|---|---|
| 1 · [#249](https://github.com/reseed-labs/reseed/pull/249/checks) onboarding | First run uses the supported ledger fixture. Local readiness checks RPC and Friendbot. The deterministic mock uses consistent time bounds. | Run the [external trial](../../../external-developer-trial.md) and `npm test -- adoption-examples executor-composition`. | Require five present steps and a repeat without signing or resending. Check no production timeout changed. SAC remains preview only. This establishes the common fixture also present in #263 and #255. |
| 2 · [#254](https://github.com/reseed-labs/reseed/pull/254/checks) packaging | Staging normalizes executable and ordinary file modes. Avoids archive digest changes due to workspace link history. | Run `npm run release:test` and `npm run release:verify` after clean and previously linked installs. Compare the two manifests. | Verify the executable is 0755 and ordinary files 0644 on POSIX. Ensure the source tree stays unchanged. Different toolchains can produce different archives. Review before #263. |
| 3 · [#260](https://github.com/reseed-labs/reseed/pull/260/checks) governance | Source and lockfile licenses, approved support window, public feedback and private security routing. No runtime changes. | Run `npm test -- release-governance.test.ts`. Compare LICENSE and SECURITY.md with the two owner decisions. | Verify stable coverage begins only at launch and changes require public notice. Check the private reporting link. The template alone cannot prove participation. |
| 4 · [#261](https://github.com/reseed-labs/reseed/pull/261/checks) hosted Testnet | Preflight checks deployment controls and producer metadata before the environment job. Manual smoke caller pins the source and fixture. | Run `node --test .github/actions/reseed/integration.test.mjs`. Run `actionlint` on both Testnet workflows and inspect the default offline plan. | Require a protected branch, independent reviewer, trusted source and the most recent correct journal. Check refusals for a different workflow, fork, self-approval or retry. Synthetic cases do not establish live environment enforcement. Review ADR 0017. |
| 5 · [#262](https://github.com/reseed-labs/reseed/pull/262/checks) path settlement | CLI binds attempt identity to the SDK wrapper's exact transaction and delivery evidence. Executor blocks replay. | Run `npm test -- path-payment` and `npm run test:e2e -- test/e2e/quickstart-path-payments.e2e.ts`. Review the API and declaration snapshots. | Check both strict modes, route, source, sequence, asset and amount. Reject changed limits, duplicate history and missing results. Confirm a lost response discharges exactly once. Balances alone remain unknown. Review ADR 0016. |
| 6 · [#263](https://github.com/reseed-labs/reseed/pull/263/checks) supply chain | Restores shared production dependencies, compares repacked archives and independently checks downloaded evidence. Dormant provenance template isolates signing. | Run `npm run security:test`, `npm run release:verify` and both review modes per the [supply-chain guide](../../../supply-chain.md). | Check all 44 component identities on the current lock, graph edges, detached digest changes, symlink rejection, approved source and signer. Signed mode must fail without attestations. No OIDC activation or registry rights are implied. |
| 7 · [#255](https://github.com/reseed-labs/reseed/pull/255/checks) release audit | Preparation checks protected main and reviewed commit before checkout, executes contract and supply-chain gates, then tests the uploaded archives in three fresh consumers. | Run `npm run release:check`, the workflow guard tests and full disposable Quickstart. Review the [trace](02-requirements-traceability.md) and compare [updated findings](FOLLOW-UP.md). | Require the exact final version and SHA, no publication permissions and demonstrated failure on wrong refs. Recheck hosted main and the manual preparation workflow after integration. Earlier counts are historical. |

## Review record

For each review capture the full head and base or historical merge and parent, reviewer identity, files examined, commands, run URLs, observations, risk, changes requested, unresolved decisions, date and final disposition. Preserve failures and superseded run links. Open a scoped follow-up for confirmed defects. Never record a pending review as approved.
