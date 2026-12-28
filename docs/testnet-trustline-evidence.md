# Verify a disposable Testnet trustline

Use the [Testnet recipe](../examples/recipes/testnet-trustline.manifest.json)
to confirm a classic trustline change and record whether an unchanged rerun
submits anything. The recipe has two disposable derived accounts, a declared
RST asset, and one trustline. It requests Friendbot funding for the two
accounts and does not transfer the issued asset.

Before live execution, have the reviewer approve the exact tool commit and
fixture. Keep a dedicated test-only seed in the approved environment.
For GitHub Actions, follow the [protected Testnet workflow requirements](github-actions-integration-design.md).
The current first-party smoke caller uses its own fixed account-data fixture.

## Validate and preview

From the built checkout, set `RESEED_TEST_SEED` through the approved
environment and create a private working directory for the fixture evidence.
Retain the same seed and evidence store through the entire exercise.

```sh
fixture=examples/recipes/testnet-trustline.manifest.json
work=$(mktemp -d)
node apps/cli/dist/bin.js validate "$fixture"
node apps/cli/dist/bin.js plan "$fixture" --json
node apps/cli/dist/bin.js apply "$fixture" --dry-run --json
```

## Apply, repeat, and change the limit

After approval, use a new report filename for each invocation.

```sh
node apps/cli/dist/bin.js apply "$fixture" --evidence-store "$work/evidence.json" \
  --report "$work/initial-report.json" --json
node apps/cli/dist/bin.js verify "$fixture" --evidence-store "$work/evidence.json" --json
node apps/cli/dist/bin.js apply "$fixture" --evidence-store "$work/evidence.json" \
  --report "$work/repeat-report.json" --json
```

Check that the repeat reports `signed: false` and `submitted: false`.
Use the [reviewed limit-update fixture](../examples/recipes/testnet-trustline-limit-update.manifest.json),
which changes only `trustlines[0].limit` from `"1000"` to `"2000"`, and run verify
against it. The trustline should report
drift. The original journal protects the prior intent and blocks the changed
payload. Preserve that journal and confirm every recorded attempt has reached
a terminal outcome. For this disposable, payment-free fixture, the separately
approved limit change is a new intent with its own journal. Preview and apply
the approved copy with a new journal path, then verify against the same new
journal. Expect one confirmed `changeTrust`, a live limit of 2,000, and zero
submissions on the unchanged rerun.

If an attempt is unresolved, use the [recovery procedure](cli-usage.md#recovery-and-evidence).
Review the original transaction hash and preserve the evidence store before
resuming. Do not create another fixture or journal to get around uncertainty.

## Record the proof

Record the exact commit, network, observation time, public issuer and
holder IDs, asset code, old and new limits, transaction hashes, and
confirmed ledgers. Capture an independent trustline read after each
confirmed change using the [read-only SDK example](integration-guide.md#inspect-public-ledger-state).
Keep proof of the zero-submission reruns. Review the
sanitized reports before sharing and keep the original journal private.

Use [getTransaction](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getTransaction)
for terminal confirmation and [getLedgerEntries](https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getLedgerEntries)
for current trustline state. RPC retains a bounded transaction history.
Record the result while it is available and treat an expired lookup as
unknown. A skipped GitHub Actions execution job proves no mutation.
