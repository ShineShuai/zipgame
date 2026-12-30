#!/usr/bin/env bash
# Regenerate derived files from their sources and stage them (pre-commit hooks).
#   pre-commit-refresh.sh labels        ratings.json / pairs.json -> check, fit-trap, gotd-fit, version bump, tests
#   pre-commit-refresh.sh bin-edge      src/core/hist.js          -> server/turso/schema.sql
#   pre-commit-refresh.sh bench-report  bench/report.template.html -> bench/report.html
# Env: FORCE=1 treat ratings.json as changed (catch-up run), SKIP_TESTS=1 skip `npm run test:all`.
set -euo pipefail

root=$(git rev-parse --show-toplevel)
cd "$root/webapp"

changed() { ! git diff --cached --quiet -- "$@"; }   # staged change under these paths
step() { echo "• $*"; }

run() {  # run CMD...: last lines on success, full output on failure
  local log rc=0
  log=$(mktemp)
  "$@" >"$log" 2>&1 || rc=$?
  if [ "$rc" -eq 0 ]; then tail -n 3 "$log"; else cat "$log"; fi
  rm -f "$log"
  return "$rc"
}

# A refit has to show what the new ratings do and nothing else: before it, the code as it is now
# must give the committed models (HEAD, not the tree: a failed earlier run leaves its refit there)
# from the committed ratings. A merge is let through: it brings code, ratings and models of both
# sides, each checked where it was committed. FORCE=1, the catch-up run, does not come here.
committed_models_hold() {  # committed_models_hold TMPDIR
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then return 0; fi
  git show HEAD:webapp/tools/ratings.json >"$1/ratings.json"
  git show HEAD:webapp/src/core/trap.js >"$1/trap.js"
  if node tools/fit-trap.mjs "$1/ratings.json" --all --check --target "$1/trap.js" \
    --cache "$1/metrics.json" >/dev/null 2>"$1/err"; then
    return 0
  fi
  if ! grep -o '^STALE in trap.js: [A-Z_, ]*' "$1/err"; then  # something else went wrong
    cat "$1/err"
    return 1
  fi
  cat <<'EOF'
The code no longer gives the committed models from the committed ratings, so a change of the code
moves them. Commit that with its own refit first. From the repository root:
  git stash push -- webapp/tools/ratings.json
  FORCE=1 pre-commit run refresh-labels --all-files
  git commit
  git stash pop
  git add webapp/tools/ratings.json && git commit
EOF
  return 1
}

labels() {
  step "check-ratings"
  run node tools/check-ratings.mjs
  if [ -z "${FORCE:-}" ] && ! changed tools/ratings.json; then
    echo "pairs.json only: nothing to refit"
    return
  fi

  local tmp
  tmp=$(mktemp -d)
  trap "rm -rf '$tmp'" EXIT
  if [ -z "${FORCE:-}" ]; then
    step "the committed models, from the committed ratings"
    committed_models_hold "$tmp"  # not after || or &&: that would switch `set -e` off in it
  fi

  step "fit-trap --all --write"
  run node tools/fit-trap.mjs --all --write --cache "$tmp/metrics.json"
  local trap_changed=0
  git diff --quiet -- src/core/trap.js || trap_changed=1

  if [ "$trap_changed" = 1 ] || ! node tools/gotd-fit.mjs --check >/dev/null 2>&1; then
    step "gotd-fit"
    run node tools/gotd-fit.mjs
  fi
  git add src/core/trap.js tools/gotd-models.json

  # The trap model changes the grades the app shows: bump unless the bump hook already did.
  if [ "$trap_changed" = 1 ] && ! changed src/version.js; then
    step "bump webapp VERSION"
    (cd "$root" && ./auto_bump_version.sh webapp webapp/src/version.js VERSION)
    git add src/version.js
  fi

  if [ -z "${SKIP_TESTS:-}" ]; then
    step "npm run test:all"
    run npm run test:all --silent
  fi
}

bin_edge() {
  step "print-bin-edge --write"
  run node tools/print-bin-edge.mjs --write
  git add server/turso/schema.sql
}

bench_report() {
  step "report.mjs build"
  run node bench/report.mjs build
  git add bench/report.html
}

case "${1:-}" in
  labels) labels ;;
  bin-edge) bin_edge ;;
  bench-report) bench_report ;;
  *) echo "usage: $0 labels|bin-edge|bench-report" >&2; exit 2 ;;
esac
