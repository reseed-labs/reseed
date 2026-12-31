# Independent developer trial

Try planning a fixture and tell us what was clear or confusing. For the first exercise, use Git, Bash or zsh, `tar`, Node.js `24.13.0` and npm `11.6.2`. This matches the [clean-checkout setup](developer-onboarding.md#section-4-choose-a-task-safely). Docker is optional. You need no npm login, repository write access, wallet or public Stellar network.

## Choose a revision

Use a fresh directory in a disposable environment without credentials. Leave shell tracing off. Agree on a full commit SHA with the maintainer before the trial. For a trial of the latest main, compare with the commit shown on [main](https://github.com/reseed-labs/reseed/commits/main/).

```bash
git clone --branch main --single-branch https://github.com/reseed-labs/reseed.git reseed-trial
cd reseed-trial
git rev-parse HEAD
git status --porcelain
node --version
npm --version
```

For a pull request trial only, set `pr_number` to the agreed numeric PR number in the same shell. Fetch the public head and check the revision again.

```bash
git fetch origin "refs/pull/${pr_number:?set the PR number first}/head"
git switch --detach FETCH_HEAD
git rev-parse HEAD
git status --porcelain
```

Stop if a command fails, the final SHA differs from the agreed revision or the status output is nonempty. Inspect the source and build scripts before running code. Record the SHA, your platform, shell, tool versions and whether this is your first use. Start a timer and note the first instruction that requires help.

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build
```

## Plan offline

After installation these commands need no network, seed or Docker. Imagine your integration needs to decide when it can create a trustline. Read [the fixture](../examples/tutorials/local-fixture.json) and compare the compact example with the CLI plan. The compact example shows wave order. Use the `dependsOn` fields in the CLI JSON to identify direct prerequisites.

```bash
node examples/integrations/plan.mjs examples/tutorials/local-fixture.json
node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json --json
```

Which steps must finish before the trustline? Can you tell whether either command sent a transaction? Record your answer before checking below.

<details>
<summary>Check your interpretation</summary>

Both plans describe five steps in three waves on Quickstart. Read the wave numbers to find execution order. Wave 0 covers the issuer and holder accounts. Wave 1 resolves the USD asset and includes a separate data entry. In wave 2, the `dependsOn` field for `trustline:0` lists `account:holder` and `asset:usd`. The data entry is not a prerequisite. A [trustline](https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/accounts#trustlines) connects an account to an asset. The CLI reports a static preview and neither command submits anything.

</details>

You can [send feedback now](#share-your-experience). Mark the local execution, repeat and recovery steps as skipped if you stop here.

## Optional local Quickstart exercise

1. Check `docker version`, port 8000 and the container name `reseed-quickstart`. Stop if the port or name is in use. Use only the pinned local image and loopback endpoints in [Quick Start](../README.md#quick-start). Run steps 2 and 3 in the same shell. Wait for RPC and Friendbot readiness. Use the fresh test-only seed and new evidence directory throughout this run.
2. The dry run should submit nothing. After a successful first apply, run **only the first code block of step 4**. Check that all five steps are present and the repeat apply requires no new submission. Inspect status and attempt history. Leave the container running for the next step.
3. In another shell in the same checkout, run `node apps/cli/dist/bin.js --help`. Find how to investigate a pending attempt without sending anything. Return to the original shell and repeat this read-only check.

```bash
node apps/cli/dist/bin.js inspect --network quickstart --evidence-store "$fixture_dir/evidence.json" --json
```

If any attempt is pending, pause the exercise, keep the original shell, seed and evidence, and follow the [recovery guide](tutorial-local-fixture.md#apply-and-verify). Resolve the same hash before any further apply. Never replace the store, edit the journal or force a reset. If nothing was pending, record recovery as a walkthrough only.

Once finished, return to the shell that saved `container_id` in Quick Start step 2. Stop only that container. Keep evidence private if you need to investigate a result.

```bash
docker stop "$container_id"
unset RESEED_TEST_SEED
```

## Share your experience

With your consent, use [Developer feedback](https://github.com/reseed-labs/reseed/issues/new?template=feedback.md) to share your own observations. Include the full commit, environment, task, elapsed time, first confusing step, expected and observed behavior, repeat and recovery results where applicable, and one improvement. An unfinished attempt or a successful first run is useful. Include sanitized error codes only. Skip anything you prefer to keep private.

Stop for an unexpected network, possible exposed secret, duplicate send or unexplained reset. Report security concerns [privately](https://github.com/reseed-labs/reseed/security/advisories/new). Never attach credentials, seeds, raw logs, environment dumps, journals, signed envelopes, sensitive screenshots or private paths.

[Maintainers](maintainer-guide.md#developer-feedback) record independent reports and follow-up separately from internal rehearsals.
