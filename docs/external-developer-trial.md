# Independent developer trial

This exercise tests first use and recovery on disposable local Quickstart. A maintainer can rehearse it, but only a real external developer can supply independent feedback. No wallet, npm login or public network is needed.

## Before the session

Ask the tester to record the full reviewed revision, platform, shell, Node version, Docker version and whether they have used Reseed before. Use a clean machine or disposable directory, Bash or zsh with tracing off, Node 22.13 or newer and Docker. Leave port 8000 and the container name `reseed-quickstart` available. Do not stop another person's container. Agree on whether the tester wants to share feedback publicly.

For a pre-merge trial use the head of [#249](https://github.com/reseed-labs/reseed/pull/249) for onboarding only. After integration test the exact reviewed main SHA. Confirm the full commit with the reviewer before building.

```bash
git clone https://github.com/reseed-labs/reseed.git reseed-trial
cd reseed-trial
git fetch origin pull/249/head
git switch --detach FETCH_HEAD
git rev-parse HEAD
git status --porcelain
node --version
docker version
```

For final main replace the fetch and switch lines with `git fetch origin main` and `git switch --detach "$approved"` where `approved` is the confirmed full main SHA. Require `git rev-parse FETCH_HEAD` to match. Stop for an unexpected commit or a nonempty working tree.

## Tasks for the tester

1. Follow the [Quick Start](../README.md#quick-start) through step 4 in the same shell. Run the documented install and build. Use only the pinned local image and readiness check. Record the first confusing instruction, any help needed, elapsed time and exit codes. Avoid copying raw output into an issue.
2. Check the plan against [the fixture](../examples/tutorials/local-fixture.json). Expect two account steps, one asset, one trustline and one data entry. The preview must submit nothing. The first successful apply provisions the accounts and writes ledger state. Verification should find all five steps present. Repeat apply with the same evidence and test-only seed. Expect no signing or submission. Inspect status and the attempt history.
3. Leave the container running. Open another shell in the same checkout. Run `node apps/cli/dist/bin.js --help` and identify how to inspect an unresolved attempt without submitting a new transaction. Return to the original shell for the following read-only check.

```bash
node apps/cli/dist/bin.js inspect --network quickstart --evidence-store "$fixture_dir/evidence.json" --json
```

4. If a real attempt is pending, keep the original shell, seed and evidence. Use the [recovery guide](tutorial-local-fixture.md#apply-and-verify) with the existing evidence path. Wait for the ledger and resolve the same hash before another apply. Do not create a new store, alter the journal or force a reset. If nothing was pending, report recovery as a walkthrough only.
5. Follow the README cleanup instructions. Retain evidence privately until investigation ends. Stop immediately for an unexpected network, suspected secret exposure, duplicate send or unexplained reset. Report security issues [privately](https://github.com/reseed-labs/reseed/security/advisories/new).

## Record a real result

Use [Developer feedback](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md) with the tester's own consent and words. Include the task, commit, environment, run duration, earliest unexpected step, expected and actual behavior, sanitized diagnostic code, repeat result and a proposed improvement. Recording a blocker is useful even if the trial could not finish. Never attach keys, seeds, environment dumps, journal files, envelopes, sensitive screenshots or private paths.

The maintainer checks that the submission is independent, acknowledges it, records a minimal reproduction, links any fix and invites the original tester to verify it. Keep the public issue URL or a consented sanitized reference, revision, date and follow-up outcome in the release record. Distinguish the initial report from a successful retest. Internal runs, template availability and invitations alone do not satisfy community feedback.
