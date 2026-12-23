#!/usr/bin/env bash
# Disposable Quickstart only. Never evaluate commands extracted from Markdown.
set +x
set -euo pipefail
umask 077
unset RESEED_TEST_SEED
scratch="$(mktemp -d)"
started=false
step="start container"
# An EXIT trap can run while the failing command group's stderr is suppressed.
exec 3>&2
cleanup() {
  local status=$?
  unset RESEED_TEST_SEED
  if (( status != 0 )); then
    printf 'README Quick Start failed at %s (exit %s).\n' "$step" "$status" >&3
  fi
  if [[ $started == true ]]; then
    docker stop "$container_id" >/dev/null || true
  fi
  rm -rf -- "$scratch"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

# A completed operation must leave only a regular journal, including when
# hidden temporary files or a stale lock would otherwise escape comparison.
check_journal() (
  shopt -s dotglob
  set -- "$fixture_dir"/*
  [[ $# == 1 && "$1" == "$fixture_dir/evidence.json" && -f "$1" && ! -L "$1" ]] || exit 1
)

# The job already ran npm ci and npm run build. Keep evidence inside scratch.
export TMPDIR="$scratch"
container_id="$(docker run -d --rm \
  -p 127.0.0.1:8000:8000 \
  --name reseed-quickstart \
  docker.io/stellar/quickstart@sha256:d44068b0032099bb3722c95f5ded46b715393a1a977edc56512aea79b44e3f8b \
  --local --enable rpc)"
[[ $container_id =~ ^[a-f0-9]{64}$ ]] || exit 1
started=true

step="readiness"
node scripts/wait-quickstart.mjs

# Fresh test-only entropy. Suppress CLI output on failure as well as success.
step="test fixture setup"
export RESEED_TEST_SEED="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
[[ $RESEED_TEST_SEED =~ ^[a-f0-9]{64}$ ]] || exit 1
fixture_dir="$(mktemp -d)"
echo "Running README validation, planning, dry run, initial apply and verification"
{
  step="validate"
  node apps/cli/dist/bin.js validate examples/tutorials/local-fixture.json
  step="plan"
  node apps/cli/dist/bin.js plan examples/tutorials/local-fixture.json
  step="dry run"
  node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --dry-run
  step="initial apply"
  node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store "$fixture_dir/evidence.json"
  step="verify"
  node apps/cli/dist/bin.js verify examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc
} >/dev/null 2>&1

echo "Checking repeat apply, status and evidence inspection"
# The README uses human output. Compare the journal without printing it.
step="initial journal check"
check_journal
cp "$fixture_dir/evidence.json" "$scratch/before-repeat.json"
step="repeat apply"
{
  node apps/cli/dist/bin.js apply examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --friendbot-url http://127.0.0.1:8000/friendbot --evidence-store "$fixture_dir/evidence.json"
} >/dev/null 2>&1
step="repeat journal check"
check_journal
cmp -s "$scratch/before-repeat.json" "$fixture_dir/evidence.json" || {
  echo "Repeat apply changed the evidence journal." >&2
  exit 1
}
step="status"
{
  node apps/cli/dist/bin.js status examples/tutorials/local-fixture.json --rpc-url http://127.0.0.1:8000/rpc --evidence-store "$fixture_dir/evidence.json" --json
} > "$scratch/status" 2>/dev/null
jq -se 'length == 1 and (.[0] | .command == "status" and .exitCode == 0 and .signed == false and .submitted == false)' "$scratch/status" >/dev/null 2>&1
step="inspect"
{
  node apps/cli/dist/bin.js inspect --network quickstart --evidence-store "$fixture_dir/evidence.json" --json
} > "$scratch/inspect" 2>/dev/null
jq -se '
  length == 1 and (.[0] |
    .command == "inspect" and .exitCode == 0
    and (.format.attemptCount | type == "number" and . > 0)
    and (.funding | type == "array" and length == 2
      and all(.[]; .stage == "verified" and (.accountId | type == "string" and length == 56 and test("^G[A-Z2-7]{55}$")))
      and (map(.accountId) | unique | length == 2))
  )
' "$scratch/inspect" >/dev/null 2>&1

step="final journal check"
check_journal
cmp -s "$scratch/before-repeat.json" "$fixture_dir/evidence.json"
step="container identity"
[[ $(docker inspect --format '{{.Id}}' reseed-quickstart) == "$container_id" ]] || exit 1
step="stop container"
docker stop "$container_id"
started=false
unset RESEED_TEST_SEED
echo "README Quick Start passed with unchanged repeat evidence and two verified accounts."
