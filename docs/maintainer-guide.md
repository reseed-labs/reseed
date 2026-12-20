# Maintainer guide

Reseed is solo-led. The repository owner makes release and governance decisions. This guide describes the workflow for that role and does not assign additional maintainers.

## Triage

1. Check whether a report contains a suspected vulnerability. Move the discussion to the [private reporting channel](../SECURITY.md) and avoid repeating sensitive details publicly.
2. Reproduce ordinary bugs with test-only inputs. Record the version, network, expected and actual behavior, and a minimal reproduction. Request missing information in the issue.
3. Check [repository scope](../AGENTS.md), the [roadmap](roadmap/MASTER_ROADMAP.md) and [documentation ownership](wave-backlog/INDEX.md). Record the phase, dependencies and acceptance criteria in the issue.
4. Separate independent concerns. Close duplicates with a link to the original, and explain decisions on out-of-scope requests. Track blocked issues with the missing dependency and owner of the next action.

Use the issue templates for bugs, features, tasks and feedback. Labels can help organize work, but the issue body remains the record until the owner approves a label scheme.

### Developer feedback

The [feedback form](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md) asks for the task, experience, suggested improvement and test environment. Keep private material out of the public issue. Reproduce a report with disposable data, identify the affected guide or command, then link the verified fix back to the report. If the report concerns a vulnerability, use the [private channel](../SECURITY.md) instead.

On 19 December 2026 the GitHub repository query for `issueTemplates` returned the Developer feedback form with its task, experience, environment and private reporting link. This verifies the intake path. No independent developer submission was observed. Use a real submission to evaluate response quality. Do not count an internal rehearsal as community adoption.

## Review and roadmap changes

Review one concern per PR. Verify tests exercise the changed behavior, documentation matches the implementation, SDK boundaries hold, and no secrets appear in the diff. Check required CI and record any unverified environments. Authors do not merge their own changes.

Propose changes to phase scope or ordering in a tracking issue with the motivation, dependencies, risks and acceptance criteria. Record the owner's decision before updating the master roadmap. Changes to guardrails, CLI contracts, manifest schemas or evidence formats require an ADR before implementation. Preserve historical audits and record the actual branch, verification date and remaining limitations.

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
