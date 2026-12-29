# Maintainer guide

The repository owner makes release and governance decisions. Scoped Code Owners can review the paths listed in [CODEOWNERS](../.github/CODEOWNERS). Release, registry and environment approvals follow their own gates.

## Triage

1. Check whether a report contains a suspected vulnerability. Move the discussion to the [private reporting channel](../SECURITY.md) and avoid repeating sensitive details publicly.
2. Reproduce ordinary bugs with test-only inputs. Record the version, network, expected and actual behavior, and a minimal reproduction. Request missing information in the issue.
3. Check [repository scope](../AGENTS.md), the [roadmap](roadmap/MASTER_ROADMAP.md) and [documentation ownership](wave-backlog/INDEX.md). Record the phase, dependencies and acceptance criteria in the issue.
4. Separate independent concerns. Close duplicates with a link to the original, and explain decisions on out-of-scope requests. Track blocked issues with the missing dependency and owner of the next action.

Use the issue templates for bugs, features, tasks and feedback. Labels can help organize work, but the issue body remains the record until the owner approves a label scheme.

### Developer feedback

1. Offer the [developer trial](external-developer-trial.md) with an agreed full commit SHA. Let the developer choose the task and whether to share a [public report](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md). Use the [private channel](../SECURITY.md) for vulnerabilities.
2. Acknowledge the report. Confirm that a developer outside the implementation team tried the task themselves. Record their observations separately from a code review. An invitation, an approval or a maintainer rehearsal alone cannot demonstrate community use.
3. Reproduce the task on the reported revision using disposable data. Reply with the environment, result and next action. Record any difference or inability to reproduce openly. Distinguish a recovery walkthrough from a real pending attempt.
4. Link the issue, a fix if needed and any subsequent retest. Invite the reporter to check the result without assuming a successful retest. In the release record, retain the date, revision, task, report URL or consented sanitized reference, reproduction and response. Keep logs, journals and personal details out of the record.

## Review and roadmap changes

Review one concern per PR. Verify tests exercise the changed behavior, documentation matches the implementation, SDK boundaries hold, and no secrets appear in the diff. Check required CI and record any unverified environments. Authors do not merge their own changes.

Propose changes to phase scope or ordering in a tracking issue with the motivation, dependencies, risks and acceptance criteria. Record the owner's decision before updating the master roadmap. Changes to guardrails, CLI contracts, manifest schemas or evidence formats require an ADR before implementation. Preserve historical audits and record the actual branch, verification date and remaining limitations.

### Independent review and past merges

Before merging, compare the PR author's account with the intended merger. Stop if they match. A different authorized maintainer reviews the actual diff and merges only after the [required checks](release-readiness.md#pull-request-review) pass and discussions are resolved. Compare the SHA the reviewer examined with the current head. After a refresh, identify changes since review, rerun checks and ask the reviewer to confirm what they examined. A mergeable PR or a green check alone cannot establish independent judgment.

For a CODEOWNERS change, GitHub evaluates the base branch's rules. Confirm the nominee's consent, write access, experience and scope. An existing eligible Code Owner reviews the new PR and a non-author merges it after all protection checks pass. The last matching rule determines the owners. On a shared path, GitHub accepts approval from either owner. Keep shared entries limited to reviewed SDK codec, evidence, test and operational documentation paths. Signing, key derivation, RPC safety, dependency and release inputs, repository workflows, and policy documents including [supply-chain](supply-chain.md) and [security model](security-model.md) stay under the repository owner. Any future reviewer team requires its own scope and access review. [GitHub Code Owners](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-code-owners#codeowners-and-branch-protection)

Before landing a change on protected main, require Code Owner review, approval covering the latest reviewable push by someone other than its pusher, current required checks and resolved threads. Dismiss stale approvals after reviewable changes. A required GitHub review controls who approves a PR. The maintainer still checks that the actual merger differs from the author and records the independent review and merge. A protected provenance run also requires a different authorized dispatcher and approver.

If a past change was merged by its author, keep the original finding and dates. Have an independent reviewer inspect the exact landed change. The following example uses the historical squash of [#246](https://github.com/reseed-labs/reseed/pull/246). Start on current main in a fresh, full clone of `reseed-labs/reseed`. Check the PR, its final head and its merge commit against the [release record](https://github.com/reseed-labs/reseed/issues/252) before using the values. Use Node and [Git with local object checks](https://git-scm.com/docs/git).

```bash
set -eu
git fetch --no-tags origin main:refs/remotes/origin/main
git fetch --no-tags origin refs/pull/246/head
parent=7e767aefaf0174e5a66e6476016a9e91a6e521c6
head=28dc0df701c20a79ef763875bd0bcc772893d6a1
landed=cfaf466b12303b9d8d3d7ef8724ec8be40a0a721
test "$(git rev-parse FETCH_HEAD)" = "$head"
node scripts/retrospective-diff.mjs "$parent" "$head" "$landed"
```

For another squash, replace the PR number and all three full SHAs. The script reads local Git objects, checks the single parent, main's first-parent history, ancestry of the final PR head and matching nonempty changes. It prints a diff command. Inspect and run that command to read the patch. The script cannot prove which PR supplied a SHA, who reviewed it or whether the code is safe. If the check fails or the PR was rebased or merged with multiple parents, stop and reconstruct the actual range from the repository history before reviewing.

Record two separate entries in the tracking issue. One reply can cover several PRs if each has its own evidence.

1. **Reviewer** — Give the UTC date, PR, actual parent and landed commit, your relationship to the change, files checked, commands and results, risks, findings and anything untested. State your judgment in your own words. Send suspected vulnerabilities through [private reporting](../SECURITY.md). Omit credentials, logs and journals.
2. **Owner** — Link the dated finding, record the decision and unresolved risk, then link any correction and retest. Leave unresolved work open. A retrospective cannot provide approval before the original merge or authorize a release.

## Release procedure

1. Review the [release checklist](release-readiness.md), changes since the previous release and migration notes.
2. Run the clean-install, test, security and archive checks described in the checklist and [distribution guide](package-distribution.md). Verify hosted checks against the candidate commit.
3. Record the candidate commit, version, artifact hashes, known issues and any accepted exceptions in the release issue. Obtain explicit owner approval before tagging or publishing.
4. After approval, use the authorized publication process and verify published artifacts and provenance. Record the results and announce supported versions and migrations. If verification fails, stop publication and document the incident.

## Support and deprecation

Pre-1.0 security fixes target `main` only, as described in [SECURITY.md](../SECURITY.md). Pre-1.0 breaking changes require a minor version change and migration guidance. No support is promised for older tags.

The owner approved the stable support policy on 19 December 2026. At stable launch, support the latest minor release of each explicitly supported major version. The release announcement must name the supported major versions and current minor lines. Update the [security policy](../SECURITY.md) and release notes together at each change. A change to the support window requires an owner decision and public notice. This policy takes effect at stable launch. Release candidates remain under the pre-1.0 policy.

For example, if the supported majors are 1 and 2 and their latest minors are 1.4 and 2.1, those two lines receive fixes. After the next 1.5 release, the supported 1.x line becomes 1.5. This example makes no claim that these versions exist.

For a public API or CLI deprecation, record the replacement, rationale, affected versions and migration steps in the changelog and reference documentation. Mark the interface where practical. For stable releases, propose removal only in a subsequent major version after the announced notice period. Security issues may require an accelerated change with a documented rationale and migration guidance.
