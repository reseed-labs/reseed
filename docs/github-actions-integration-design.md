# GitHub Actions integration

Reseed provides an offline composite action and reusable workflows for validation and explicitly approved testnet fixtures. Pin the action and workflow to a reviewed full commit SHA. The examples use `FULL_COMMIT_SHA` as a placeholder for that SHA.

## Offline validation

Check out the caller repository before using the action.

```yaml
name: Validate fixtures
on: [pull_request]
permissions:
  contents: read
jobs:
  validate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
      - uses: reseed-labs/reseed/.github/actions/reseed@FULL_COMMIT_SHA
        with:
          manifest: examples/projects/basic/reseed.json
          profile: local
          command: validate
```

The action accepts one workspace-relative file. Symlinks outside the workspace are rejected. Commands are limited to `validate` and `plan`. Project files require an explicit profile. The action builds the pinned source with Node 22 and runs offline. It exposes `exit-code` and `diagnostics-path` and writes a job summary. The diagnostics file contains the command, exit code and diagnostic codes only. A nonzero CLI result fails the step.

To validate a generated fixture, commit the two files from
`reseed init fixtures --network quickstart --template trustline` and use
`manifest: fixtures/reseed.json` and `profile: default` in the action above.
The validation job only reads fixture files and does not need a seed.

The reusable workflow accepts `reseed-ref`, `manifest`, optional `profile` and optional `upload-diagnostics`. Its source revision must be a full SHA.

```yaml
jobs:
  validate:
    uses: reseed-labs/reseed/.github/workflows/reseed-validate.yml@FULL_COMMIT_SHA
    with:
      reseed-ref: FULL_COMMIT_SHA
      manifest: fixtures/reseed.json
      profile: local
      upload-diagnostics: true
```

## Approved testnet fixtures

The `reseed-testnet.yml` reusable workflow skips execution unless `execute` is true. Confirm a protected `reseed-testnet` environment exists in the caller repository, including required reviewers and trusted deployment branches. Use a dedicated test-only seed stored as `RESEED_TEST_SEED`. Never use a production key. The workflow accepts only testnet manifests with the environment seed reference and account, asset, trustline or data steps. Account creation through a source account and value-moving operations are excluded.

```yaml
jobs:
  fixture:
    permissions:
      contents: read
      actions: read
    uses: reseed-labs/reseed/.github/workflows/reseed-testnet.yml@FULL_COMMIT_SHA
    with:
      reseed-ref: FULL_COMMIT_SHA
      manifest: fixtures/reseed.json
      profile: test
      execute: true
      initialize-evidence: true
    secrets:
      RESEED_TEST_SEED: ${{ secrets.RESEED_TEST_SEED }}
```

A separate job first [reads the caller environment](https://docs.github.com/en/rest/deployments/environments#get-an-environment) using Actions read access. The apply job stops if the environment is inaccessible, its deployment branch policy or reviewer is missing, or it permits self-approval or administrator bypass. Live apply runs only on the first attempt of a fresh manual dispatch. Use a new dispatch with verified prior evidence for recovery. The preflight runs without a checkout or fixture secret. Reviewers must inspect the allowed branches, the exact caller and tool commits, and the evidence selection. The environment itself enforces the branch match and deployment approval. This check cannot determine whether a particular reviewer or branch is trustworthy. Keep environment configuration under administrative control.

Use `initialize-evidence: true` only for a deliberate first run. For subsequent runs, set it to false and provide `evidence-run-id` from the prior run in the same caller repository. The workflow restores the `reseed-testnet-evidence` artifact, validates the store during execution and uploads the updated store even after an execution failure when a file exists. Retain a protected copy before the seven-day artifact retention expires. A missing artifact blocks execution. Investigate unresolved evidence before resuming. Avoid concurrent runs against the same fixture.

The workflow has no payment authorization flag. It does not upload seeds, raw CLI output or transaction envelopes. Evidence contains public account and transaction metadata. Restrict artifact access and review retention requirements. A checksum detects corruption and does not authenticate evidence. Review the pinned source revision and caller workflow before approving an environment deployment.

## Verification

The repository CI exercises the composite action against a checked-in fixture and runs guard tests. Disposable Quickstart integration tests cover live execution locally. Testnet execution requires a configured environment and funded test-only credentials and is not part of pull-request CI.

See [GitHub reusable workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) and [GitHub secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use).

### First-party manual smoke run

After review and integration, use the [manual workflow](../.github/workflows/testnet-smoke.yml) from protected main. Its [fixture](../examples/tutorials/hosted-testnet.json) funds one disposable account through [Testnet Friendbot](https://developers.stellar.org/docs/learn/fundamentals/networks#friendbot) and writes one data entry. The default `validate` mode makes no ledger calls. See [ADR 0017](adr/0017-testnet-deployment-approval.md) for the change to the caller requirements.

1. In [Environments](https://github.com/reseed-labs/reseed/settings/environments), create `reseed-testnet`. Under deployment protection rules, require a trusted independent reviewer, enable **Prevent self-review** and disable administrator bypass. Allow only the selected branch `main`. Confirm its branch rules remain active. Do not create a tag rule.
2. Set the environment secret `RESEED_TEST_SEED` to newly generated disposable test-only entropy. Do not reuse a wallet secret or define a repository or organization fallback. Pass only the named secret as shown above. The environment is attached to the called job. See [GitHub's reusable workflow guidance](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows).
3. Verify the reviewer, prevention of self-review and selected branch using the environment API. Review the exact main SHA and fixture. Run the offline validation first.

```bash
repo=reseed-labs/reseed
gh api "repos/$repo/environments/reseed-testnet" --jq '{deployment_branch_policy,protection_rules}'
gh api "repos/$repo/environments/reseed-testnet/deployment-branch-policies" --jq '.branch_policies[] | [.type,.name]'
gh workflow run testnet-smoke.yml -R "$repo" --ref main -f mode=validate
gh run list -R "$repo" --workflow testnet-smoke.yml --limit 3
```

4. Only after explicit public Testnet authorization, set `approved` to the reviewed full SHA. In [Actions](https://github.com/reseed-labs/reseed/actions/workflows/testnet-smoke.yml), choose **Run workflow** on main and supply that SHA in `expected-sha`. Choose `initialize` once for a new fixture, leaving the prior run ID empty. A separate reviewer checks the commit, environment, fixture and evidence before approving. Verify validation and preflight succeed and the fixture job waits for review. Stop if it starts without approval.
5. Check the step summary, require a successful apply and retain the `reseed-testnet-evidence` artifact and run URL securely. Use `gh run download "$id" -R "$repo" -n reseed-testnet-evidence -D "$private_dir"` with a new private directory. Inspect locally with `node apps/cli/dist/bin.js inspect --network testnet --evidence-store "$private_dir/evidence.json" --json` from the same built revision. Keep raw evidence private.
6. Start a new `resume` dispatch using the most recent reviewed run ID. Expect no new submission for unchanged state. Compare attempt hashes and funding history privately. If an apply failed, inspect its latest evidence before deciding whether recovery is safe. A missing journal, an unconfirmed operation or expired evidence requires investigation. Never rerun or reinitialize to clear an error.

The preflight checks the [workflow run metadata](https://docs.github.com/en/rest/actions/workflow-runs#get-a-workflow-run) before artifact download. A matching workflow ID alone cannot determine the most recent valid journal. The reviewer must also check the source revision, secret continuity and whether a later dispatch has run. Never approve concurrent changes to the same fixture.
