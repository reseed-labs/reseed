# Manifest Recipes

Copy-pasteable starting points for realistic Reseed setups. Every recipe is
validated offline in CI (`test/recipes-ci.test.ts` runs schema validation,
reference resolution, and deterministic planning for each
`*.manifest.json` in this directory), so the examples below always compile
against the current validator.

Recipes use **test-only** placeholder material only: an environment
reference for the root seed (never a committed secret) and derived accounts.
Never reuse recipe seeds or keys with funded accounts.

## Asset and SAC (`asset-and-sac.manifest.json`)

A `quickstart` fixture with:

- an `env` test-only root seed (`RESEED_TEST_SEED`, `testOnly: true`);
- a Friendbot-funded derived `deployer` and a derived `issuer` funded via
  `createAccount` from the deployer;
- a `USDC` issued asset, a deployer trustline, one issued-asset payment
  (`first-transfer`), and SAC declarations for native XLM and USDC.

### Validate, plan, and preview (offline / read-only)

```bash
npm run sdk:prepare && npm run sdk:verify
npm ci --ignore-scripts
npm run build

# Use any local test-only value; never a real secret.
export RESEED_TEST_SEED="local-test-only-seed-for-quickstart"

# Schema + reference validation (offline)
node apps/cli/dist/bin.js validate examples/recipes/asset-and-sac.manifest.json

# Deterministic DAG plan (offline)
node apps/cli/dist/bin.js plan examples/recipes/asset-and-sac.manifest.json

# Dry-run preview against local Quickstart RPC (unsigned, unsubmitted)
node apps/cli/dist/bin.js apply examples/recipes/asset-and-sac.manifest.json \
  --dry-run \
  --rpc-url http://127.0.0.1:8000/rpc
```

### Live execution caveat

Live `reseed apply` is canonical (live runs require `--evidence-store`, and
payments require `--allow-payments`), but **SAC deployment steps are
unsupported live and halt with exit `7`**. Prefer `validate` / `plan` /
`--dry-run` for this recipe; do not run live `apply` against it expecting
the SAC steps to deploy. See the
[CLI Usage Guide](../../docs/cli-usage.md) for flags, exit codes, checkpoint
and evidence behavior.

## Disposable Testnet trustline

The [Testnet trustline recipe](testnet-trustline.manifest.json) declares
two Friendbot-funded accounts and one RST trustline. The
[evidence walkthrough](../../docs/testnet-trustline-evidence.md) describes
the approved execution, repeat, and limit-update checks.

## Adding a recipe

Drop a new `*.manifest.json` into this directory with test-only placeholders
only. CI validation picks it up automatically. Keep recipes focused on one
setup story, and document any live-execution caveats (for example exit `7`
steps) in this README.
