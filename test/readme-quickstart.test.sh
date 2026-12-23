#!/usr/bin/env bash
# Offline regression tests. Neither Docker nor the real CLI runs.
set +x
set -euo pipefail
umask 077
root="$(mktemp -d)"
trap 'rm -rf -- "$root"' EXIT
mkdir "$root/bin" "$root/tmp"
export TMPDIR="$root/tmp" PATH="$root/bin:$PATH" trace="$root/operations"
export original_id="$(printf '%064d' 1)"

cat > "$root/bin/docker" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  run)
    if [[ $scenario == empty-id ]]; then exit 0; fi
    if [[ $scenario == malformed-id ]]; then printf '%063dx\n' 1; exit 0; fi
    printf '%s\n' "$original_id"
    if [[ $scenario == occupied ]]; then exit 125; fi ;;
  inspect)
    if [[ $scenario == replaced ]]; then printf '%064d\n' 2; else echo "$original_id"; fi ;;
  stop)
    echo "$2" >> "$trace"
    [[ $2 == "$original_id" ]] || exit 2 ;;
  *) exit 2 ;;
esac
STUB

cat > "$root/bin/node" <<'STUB'
#!/usr/bin/env bash
set -eu
# Test-only placeholder. No actual key material is needed.
if [[ $1 == -p ]]; then printf '%064d\n' 3; exit; fi
if [[ $1 == scripts/wait-quickstart.mjs ]]; then
  echo readiness >> "$trace"
  exit 0
fi
[[ $1 == apps/cli/dist/bin.js ]] || exit 2
echo private-diagnostic >&2
if [[ $2 == "$scenario" ]]; then exit 13; fi
case "$2" in
  validate|plan|verify) ;;
  apply)
    if [[ $* == *--dry-run* ]]; then exit 0; fi
    journal="${!#}"
    if [[ ! -f $journal ]]; then echo '{}' > "$journal"; exit 0; fi
    case "$scenario" in
      lock) touch "$journal.lock" ;;
      temporary) touch "$(dirname "$journal")/.evidence.json.tmp-1" ;;
      changed) echo 'private-diagnostic' >> "$journal" ;;
      repeat) exit 13 ;;
    esac ;;
  status) echo '{"command":"status","exitCode":0,"signed":false,"submitted":false}' ;;
  inspect)
    first="G$(printf '%055d' 0 | tr 0 A)"
    second="G$(printf '%055d' 0 | tr 0 B)"
    if [[ $scenario == malformed ]]; then second="invalid"; fi
    if [[ $scenario == duplicate ]]; then second="$first"; fi
    printf '{"command":"inspect","exitCode":0,"format":{"attemptCount":2},"funding":[{"accountId":"%s","stage":"verified"},{"accountId":"%s","stage":"verified"}]}\n' "$first" "$second" ;;
  *) exit 2 ;;
esac
STUB
chmod +x "$root/bin/docker" "$root/bin/node"

check() {
  export scenario="$1"
  local code=0
  : > "$trace"
  bash test/readme-quickstart.sh > "$root/output" 2>&1 || code=$?
  if [[ $code != "$2" ]] || grep -Fq private-diagnostic "$root/output"; then
    echo "Unexpected result or output for $scenario" >&2
    exit 1
  fi
  if [[ $code != 0 ]]; then
    grep -Fq "failed at $3 (exit $code)" "$root/output" || { echo "Missing label for $scenario" >&2; exit 1; }
  fi
  if [[ $scenario == occupied || $scenario == empty-id || $scenario == malformed-id ]]; then
    [[ ! -s "$trace" ]] || exit 1
  else
    [[ $(cat "$trace") == $'readiness\n'"$original_id" ]] || exit 1
  fi
  [[ -z $(ls -A "$TMPDIR") ]] || exit 1
  echo "Passed $scenario"
}
check success 0
check occupied 125 "start container"
check empty-id 1 "start container"
check malformed-id 1 "start container"
check replaced 1 "container identity"
check verify 13 verify
check repeat 13 "repeat apply"
check changed 1 "repeat journal check"
check lock 1 "repeat journal check"
check temporary 1 "repeat journal check"
check duplicate 1 inspect
check malformed 1 inspect
