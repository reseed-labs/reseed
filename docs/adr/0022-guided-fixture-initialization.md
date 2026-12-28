# ADR 0022 · Guided fixture initialization

## Decision

Extend `reseed init <new-directory> --network <name>` with a fixed list of
fixture templates. `--template <name>` selects one without prompts.
`--interactive` presents the same list on a terminal. The modes are
mutually exclusive. Interactive initialization cannot be combined with
`--json`. The existing invocation still generates a single-account project.

Templates use ordinary manifests and the existing `default` project
profile. Generated files reference the test-only seed environment variable.
Initialization validates the planned fixture before creating the directory
and does not contact the network. A template never grants authorization to
fund accounts, sign, or submit. Payment templates require the normal
explicit payment approval when applied.

Use derived disposable accounts in templates that can execute. Existing
external addresses can be declared in a manifest for inspection. External
signing remains outside this workflow.

## Consequences

The flag and prompt are two ways to generate the same reproducible JSON.
Developers can edit the manifest to customize public account aliases, asset
codes, trust limits and amounts. Document expected missing state, intentional
payment failure, and reset recovery separately from the successful recipes.
Existing CLI output and exit codes continue to apply.
