# GitHub Actions Integration — Design Note

**Status:** Design only (Phase 5). No action, reusable workflow, or
marketplace listing exists yet. Implementation is roadmap
Phase 14 (§17 of the [Master Roadmap](roadmap/MASTER_ROADMAP.md)), gated on
the package-distribution work in Phase 15 for some consumption modes.

## 1. Context

This repository's own workflows are project CI, not a distributable user
integration:

| Workflow | Purpose |
|---|---|
| `CI` (`.github/workflows/ci.yml`) | Typecheck, lint, build, and test on Linux + Windows for this repo |
| `E2E Quickstart` (`.github/workflows/e2e-quickstart.yml`) | Disposable Quickstart integration suite for this repo |
| `Dependency Review` (`.github/workflows/dependency-review.yml`) | Dependency-change review for this repo |

Phase 14 users instead need a small, safe way to run Reseed validation in
*their* repositories. Roadmap Phase 14 completion criteria: the action is
versioned, inputs are validated, logs do not expose secrets, offline
behavior is safe by default, and integration tests pass. Its safety policy
is the starting point here: automated workflows default to offline
validation/planning; live network mutations require explicit authorization
and deliberate configuration.

## 2. Options considered

| Option | Shape | Trade-offs |
|---|---|---|
| **A. Composite action in this repo** (recommended) | `.github/actions/reseed/action.yml` consumed as `uses: reseed-labs/reseed/.github/actions/reseed@<tag>` | No separate repository or bundled runtime to maintain; runs the real CLI built from the pinned ref; users pin tags/SHAs. Needs a source checkout + `npm ci` + build step inside the action (slower cold runs, cacheable). |
| B. Reusable workflow (`workflow_call`) | Caller triggers a shared workflow in this repo | Good for whole-pipeline standardization, but heavier caller coupling (job-level permissions, secrets/context propagation) and a poorer fit for a single-purpose validation step. Useful later as an optional example, not the primary surface. |
| C. Docker action | `Dockerfile` + `action.yml` | Reproducible toolchain, but slow cold starts, architecture-image maintenance, and opaque layering for a Node CLI that already declares `engines.node >=22.12.0`. |
| D. JavaScript action in a separate repo | Bundled `dist` index running the CLI | Fastest invocation, but adds a second repository, bundling/release ceremony, and drift risk against the monorepo — premature before Phase 15 publication exists. |

**Recommendation: Option A** (composite action in-repo), with Option B
kept as a possible Phase 14 convenience example. Revisit a dedicated
action repository only after npm publication (Phase 15) makes a thin
wrapper worthwhile.

## 3. Proposed interface (Phase 14 implementation)

Consumption sketch (not yet real):

```yaml
- uses: reseed-labs/reseed/.github/actions/reseed@v1
  with:
    manifests: fixtures/*.json
    command: validate
```

| Input | Default | Notes |
|---|---|---|
| `manifests` | required | Workspace-relative manifest path(s)/glob. Validated to exist inside the workspace before use; passed to the CLI as argv (never interpolated into a shell string). |
| `command` | `validate` | Allowlist only: `validate` or `plan`. `apply`/`seed` are not offered by v1 of the action (live execution in CI needs the deferred evidence/checkpoint decisions in §5). |
| `rpc-url` | _(empty)_ | Only meaningful for `plan` with `--checkpoint`. Public endpoints only; the CLI already rejects credential-bearing RPC URLs. |
| `upload-diagnostics` | `false` | When true, uploads the `--json` diagnostics payload as a workflow artifact. Off by default; artifacts must never contain evidence stores or seeds. |

Outputs: `exit-code`, plus a job-summary section listing per-manifest
PASS/FAIL with diagnostic codes (no PR comments in v1 — see §4).

Execution sketch (composite steps):

1. `actions/setup-node` with Node `>=22.12.0` and npm caching.
2. Check out this repository at the action's pinned ref into a tool
   directory (the caller's workspace checkout is left untouched), then
   `npm ci` + `npm run build` there (cache keyed on `package-lock.json`).
3. For each manifest, run the built CLI `validate` (or `plan`) with
   `--json`, capture exit code + diagnostics, render the summary, and fail
   the job if any manifest exits non-zero.
4. Optionally upload diagnostics artifacts (`actions/upload-artifact`).

## 4. Security posture

- **No secrets required.** Offline `validate`/`plan` never read seed
  material (env-seed manifests validate from metadata alone), so the action
  takes no token/seed inputs and needs no `secrets.*` context.
- **Least-privilege permissions in examples:** `contents: read` only.
  No PR-comment or issue-write permissions in v1 (summary + artifacts are
  sufficient and avoid token-scope creep).
- **Input validation:** command allowlist (`validate`/`plan`), workspace-
  confined manifest paths, argv-array process spawning (no shell
  interpolation of inputs), and CLI-side URL/credential rules unchanged.
- **No secret leakage by construction:** the CLI sanitizes output
  (see [Error-Code Registry](error-codes.md)); the action adds no logging
  of env vars or file contents beyond CLI diagnostics.
- **Pinning guidance:** examples pin the action by tag (`@v1`) and
  third-party helper actions by full commit SHA, mirroring this repo's
  Dependabot-managed workflow updates.

## 5. Deferred decisions (Phase 14 must resolve explicitly)

- **Live execution in CI:** whether/when a testnet `apply` mode exists,
  including evidence-store artifact retention, `--allow-payments`
  authorization handling, and checkpoint handling. Recommendation: keep
  live mode out of the action until those are designed; offline
  validate/plan is the v1 surface.
- **Consumption before/after npm publication:** source-build composite
  (now) vs. `npm install @reseed/cli@<version>` post-Phase-15; the input
  surface should stay identical across the switch.
- **Versioning:** action tags aligned with CLI releases (Phase 15 tags);
  major-version tags (`@v1`) maintained by maintainers only.
- **PR feedback mode:** job summary + artifacts (recommended v1) vs. PR
  comments (needs `pull-requests: write` and spam/maintenance policy).
- **Example-manifest verification:** reuse `npm run validate:examples`
  as the action's self-test fixture set for Phase 14 integration tests.

## 6. Phase 14 rollout sketch

1. Composite action (`validate` only) + fixture-workflow integration tests
   in this repo (valid/invalid manifests, missing-input failures).
2. `plan` mode with optional `--checkpoint` reset preview; job summaries.
3. Example-manifest verification job modeled on `validate:examples`.
4. Optional reusable-workflow example and testnet dry-run workflow
   template in docs (still no live mutation by default).
5. Versioned tags + changelog entry per release-readiness gates
   ([Release Readiness](release-readiness.md)).

## 7. References

- Roadmap Phase 14: [Master Roadmap §17](roadmap/MASTER_ROADMAP.md)
- Current repo CI: [Quickstart & CI Guide](quickstart-ci.md)
- CLI contract being wrapped: [CLI Usage Guide](cli-usage.md) ·
  [Manifest Specification](manifest-specification.md) ·
  [Error-Code Registry](error-codes.md)
- Publication gates any release must pass first:
  [Release Readiness](release-readiness.md)
