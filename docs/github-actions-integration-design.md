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

The `reseed-testnet.yml` reusable workflow skips execution unless `execute` is true. Configure a protected `reseed-testnet` environment in the caller repository, including required reviewers and trusted deployment branches. Use a dedicated test-only seed stored as `RESEED_TEST_SEED`. Never use a production key. The workflow accepts only testnet manifests with the environment seed reference and account, asset, trustline or data steps. Account creation through a source account and value-moving operations are excluded.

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

A separate job first [reads the caller environment](https://docs.github.com/en/rest/deployments/environments#get-an-environment) using Actions read access. A missing or inaccessible environment, absent deployment branch policy or missing required reviewer blocks the apply job. The preflight runs without a checkout or fixture secret. Reviewers must inspect the allowed branches, the exact caller and tool commits, and the evidence selection. The environment itself enforces the branch match and deployment approval. This check cannot determine whether a particular reviewer or branch is trustworthy. Keep environment configuration under administrative control.

Use `initialize-evidence: true` only for a deliberate first run. For subsequent runs, set it to false and provide `evidence-run-id` from the prior run in the same caller repository. The workflow restores the `reseed-testnet-evidence` artifact, validates the store during execution and uploads the updated store even after an execution failure when a file exists. Retain a protected copy before the seven-day artifact retention expires. A missing artifact blocks execution. Investigate unresolved evidence before resuming. Avoid concurrent runs against the same fixture.

The workflow has no payment authorization flag. It does not upload seeds, raw CLI output or transaction envelopes. Evidence contains public account and transaction metadata. Restrict artifact access and review retention requirements. A checksum detects corruption and does not authenticate evidence. Review the pinned source revision and caller workflow before approving an environment deployment.

## Verification

The repository CI exercises the composite action against a checked-in fixture and runs guard tests. Disposable Quickstart integration tests cover live execution locally. Testnet execution requires a configured environment and funded test-only credentials and is not part of pull-request CI.

See [GitHub reusable workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows) and [GitHub secure use guidance](https://docs.github.com/en/actions/reference/security/secure-use).
