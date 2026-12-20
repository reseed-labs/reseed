# Documentation review

The original first example could fund a deployer and halt at SAC deployment. [Quick Start](../../../../README.md#quick-start) now uses an environment-backed two-account fixture and explicitly separates the SAC example. The [local walkthrough](08-live-network-evidence.md) covers a cold start, deterministic plans, pending recovery and repeat execution. The onboarding regression checks the referenced fixture and the two identical live commands.

## Interface verification

| Commands | Observed behavior |
|---|---|
| `init`, `resolve`, `export` | Created a fresh project, resolved its default profile and exported the tutorial fixture. Tests cover non-overwrite and inline seed refusal. |
| `validate`, `plan`, `diff` | Validation, identical plans and same-fixture comparison passed. The offer example produced a plan. Changed reserve aliases now affect pool comparisons. |
| `doctor` | Local runtime and public development RPC identity checks passed. |
| `apply`, `seed` | Live apply passed. The deprecated alias is covered in CLI tests. Dry run does not fund, sign or submit. Explicit report output is a file side effect. |
| `verify`, `status` | The missing initial state yielded 5. The complete local fixture yielded 0. An ordinary transfer stays unknown in read-only reconciliation. |
| `inspect`, `recover` | Version 2 history, export and resolution were exercised. Migration and corruption guards have integration coverage. |

The executable rejected an unsupported flag with exit 2 and parseable JSON on all 13 commands. The version and help snapshots passed. Use the [CLI guide](../../../cli-usage.md) for options and exit codes. Timing and live ledger fields are naturally variable.

## Reconciliation

The root and package guides now distinguish live offers from initial offline validation, describe data and pool resources, explain account option reconciliation, track funding separately and reflect the longer Quickstart budget. The integration planning example executed on the tutorial fixture. The roadmap and progress ledger point here. Original phase audits and retired backlog notes remain historical so their contemporaneous evidence can be checked.

The existing project name, description and Apache badge remain appropriate. No endorsement, team, branding asset or user adoption was invented. Issue and PR templates cover scope, verification and attribution. Existing contribution drafts remain available. Link verification checks repository paths. It does not guarantee future availability of every external page or every fragment.
