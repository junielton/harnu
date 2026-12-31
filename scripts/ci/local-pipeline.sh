#!/usr/bin/env bash
# Local mirror of the gate jobs in .github/workflows/ci.yml (`gates`, `typecheck`, `lint`,
# `test` + `coverage`), and of eval.yml when the diff touches what it watches.
#
# Runs the same gates with the same commands CI runs: the static checks at the same time, then
# the Vitest suite on its own (CI shards it) — so a green local run means the same thing a green
# CI run means. The production build (`npm run build`, CI's `build` job) is skipped by
# default; the `e2e` job is opt-in via --with-e2e because it needs build output to exist.
#
# Unlike CI, this collects every failure instead of stopping at the first one:
# you fix the whole batch in one pass rather than one push per gate.
#
# Usage:
#   scripts/ci/local-pipeline.sh [options]
#
# Options:
#   --base <ref>     git ref the contract gates diff against (default: origin/main).
#                    CI passes the PR base sha here.
#   --labels <list>  PR labels, comma-separated (e.g. no-user-docs) so escape
#                    hatches behave exactly as they do on the real PR.
#   --fast           run `npm run test` instead of `npm run test:coverage`
#                    (skips coverage-threshold enforcement — NOT CI parity).
#   --with-e2e       also run the `e2e` job: `npm run build` + xvfb-run npm run e2e:ci.
#                    Implies a build, since e2e loads out/.
#   --with-cli       also run the real-CLI integration suites (tests/cli) as step `cli`,
#                    with HARNU_WITH_CLI=1. Needs `claude` on PATH.
#   --skip <step>    skip a step by id (repeatable). Ids: format, i18n, english,
#                    changelog, awareness, user-docs, spec-gate, typecheck, lint, mod, test, eval, cli.
#                    `mod` is the companion plugin's validate + test (needs `claude`);
#                    skipping it is recorded as `skipped`, never as a pass.
#   --json <path>    write a machine-readable summary for an orchestrator to read.
#
# Exit code: 0 only when every step that ran passed.

set -uo pipefail

cd "$(dirname "$0")/../.." || exit 1

BASE="origin/main"
LABELS=""
FAST=0
WITH_E2E=0
WITH_CLI=0
JSON_OUT=""
SKIPPED=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --labels) LABELS="$2"; shift 2 ;;
    --fast) FAST=1; shift ;;
    --with-e2e) WITH_E2E=1; shift ;;
    --with-cli) WITH_CLI=1; shift ;;
    --skip) SKIPPED="$SKIPPED,$2"; shift 2 ;;
    --json) JSON_OUT="$2"; shift 2 ;;
    -h|--help) sed -n '2,40p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

if ! git rev-parse --verify --quiet "$BASE" >/dev/null; then
  echo "!! base ref '$BASE' not found — run: git fetch origin main" >&2
  exit 2
fi

export CHANGELOG_GATE_BASE="$BASE"
export AWARENESS_GATE_BASE="$BASE"
export USER_DOCS_GATE_BASE="$BASE"
export GATE_PR_LABELS="$LABELS"

BOLD=$'\033[1m'; DIM=$'\033[2m'; RED=$'\033[31m'; GREEN=$'\033[32m'; YELLOW=$'\033[33m'; OFF=$'\033[0m'

LOG_DIR="$(mktemp -d -t harnu-local-ci-XXXXXX)"
declare -a RESULT_IDS=() RESULT_STATES=() RESULT_SECS=() RESULT_LOGS=()
# Steps launched by run_step and not yet reported by settle, in launch order.
declare -a QUEUED_IDS=() QUEUED_LABELS=() QUEUED_PIDS=()

is_skipped() { [[ ",$SKIPPED," == *",$1,"* ]]; }

# Print a pid and all its descendants. The steps stay in this script's own process group, so a
# caller that kills the group still takes them down.
process_tree() {
  local child
  echo "$1"
  for child in $(pgrep -P "$1" 2>/dev/null); do process_tree "$child"; done
}

# Background children of a script ignore Ctrl-C, so stopping has to end them explicitly, and npm
# does not reliably forward a signal: take every descendant, ask, then insist.
stop_steps() {
  local code="$1" pid pids="" tries=0 alive
  trap '' INT TERM HUP
  for pid in $(jobs -p); do pids="$pids $(process_tree "$pid")"; done
  if [[ -n "$pids" ]]; then
    # shellcheck disable=SC2086
    kill -TERM $pids 2>/dev/null
    while [[ $tries -lt 20 ]]; do
      alive=0
      for pid in $pids; do kill -0 "$pid" 2>/dev/null && alive=1; done
      [[ $alive -eq 0 ]] && break
      sleep 0.1
      tries=$((tries + 1))
    done
    # shellcheck disable=SC2086
    kill -KILL $pids 2>/dev/null
  fi
  printf '\n%sinterrupted%s — logs in %s\n' "$RED" "$OFF" "$LOG_DIR" >&2
  exit "$code"
}
trap 'stop_steps 130' INT
trap 'stop_steps 143' TERM
trap 'stop_steps 129' HUP

# Launch a step in the background. Its result is printed by the next `settle`.
run_step() {
  local id="$1" label="$2"; shift 2
  local pid=""
  if ! is_skipped "$id"; then
    (
      start=$SECONDS
      rc=0
      "$@" >"$LOG_DIR/$id.log" 2>&1 </dev/null || rc=$?
      echo $((SECONDS - start)) >"$LOG_DIR/$id.secs"
      exit "$rc"
    ) &
    pid=$!
  fi
  QUEUED_IDS+=("$id"); QUEUED_LABELS+=("$label"); QUEUED_PIDS+=("$pid")
}

# Wait for every launched step and report them in launch order, whichever finished first.
settle() {
  local i
  for ((i = 0; i < ${#QUEUED_IDS[@]}; i++)); do
    report_step "${QUEUED_IDS[$i]}" "${QUEUED_LABELS[$i]}" "${QUEUED_PIDS[$i]}"
  done
  QUEUED_IDS=(); QUEUED_LABELS=(); QUEUED_PIDS=()
}

report_step() {
  local id="$1" label="$2" pid="$3"
  local log="$LOG_DIR/$id.log"

  if [[ -z "$pid" ]]; then
    printf '%s⏭️  %-22s%s %sskipped%s\n' "$DIM" "$label" "$OFF" "$DIM" "$OFF"
    RESULT_IDS+=("$id"); RESULT_STATES+=("skipped"); RESULT_SECS+=("0"); RESULT_LOGS+=("")
    return 0
  fi

  printf '%s▶  %-22s%s %s…%s' "$BOLD" "$label" "$OFF" "$DIM" "$OFF"
  local rc=0 secs
  wait "$pid" || rc=$?
  secs="$(cat "$LOG_DIR/$id.secs" 2>/dev/null || echo 0)"
  if [[ $rc -eq 0 ]]; then
    printf '\r%s✅ %-22s%s %s%ss%s\033[K\n' "$GREEN" "$label" "$OFF" "$DIM" "$secs" "$OFF"
    RESULT_IDS+=("$id"); RESULT_STATES+=("pass"); RESULT_SECS+=("$secs"); RESULT_LOGS+=("$log")
  elif [[ "$id" == "mod" && $rc -eq 3 ]]; then
    # The mod step's own exit code for "managed policy turned hook modules off": a FAILING
    # state with its own name, so a machine that cannot load the mod never reads as green.
    printf '\r%s❌ %-22s%s %s%ss — blocked-by-policy — %s%s\033[K\n' "$RED" "$label" "$OFF" "$DIM" "$secs" "$log" "$OFF"
    RESULT_IDS+=("$id"); RESULT_STATES+=("blocked-by-policy"); RESULT_SECS+=("$secs"); RESULT_LOGS+=("$log")
  else
    printf '\r%s❌ %-22s%s %s%ss — %s%s\033[K\n' "$RED" "$label" "$OFF" "$DIM" "$secs" "$log" "$OFF"
    RESULT_IDS+=("$id"); RESULT_STATES+=("fail"); RESULT_SECS+=("$secs"); RESULT_LOGS+=("$log")
  fi
}

echo
echo "${BOLD}Local CI — mirroring the 'verify' job${OFF}  ${DIM}(base: $BASE)${OFF}"
echo

# None of these writes anything another one reads, so they overlap, like CI's parallel jobs. A step
# that must not overlap the ones before it needs a `settle` in front of it.
run_step format    "format:check"      npm run format:check
run_step i18n      "i18n parity"       node scripts/ci/i18n-parity.mjs
run_step english   "English gate"      node scripts/ci/english-gate.mjs
run_step changelog "CHANGELOG gate"    node scripts/ci/changelog-gate.mjs
run_step awareness "self-awareness"    node scripts/ci/awareness-gate.mjs
run_step user-docs "user-docs gate"    node scripts/ci/user-docs-gate.mjs
run_step spec-gate "spec gate"         node scripts/ci/spec-gate.mjs
run_step typecheck "typecheck"         npm run typecheck
run_step lint      "lint"              npm run lint
run_step mod       "mod (validate+test)" node scripts/ci/mod-step.mjs

# The suite gets the machine to itself: it already fills every core, and its timing-sensitive
# tests fail when they are starved.
settle

if [[ $FAST -eq 1 ]]; then
  run_step test "test (no coverage)" npm run test
else
  run_step test "test:coverage" npm run test:coverage
fi

# eval.yml runs the bake-off tests only when something they read changed; so does this. The list
# mirrors its `paths`; tests/eval-paths.test.ts keeps the two equal.
EVAL_PATHS='^(scripts/eval/|tests/eval-bakeoff-[^/]*\.test\.ts$|tests/fixtures/eval-bakeoff/|tests/helpers/tmp\.ts$|tests/setup/|vitest\.config\.mts$|package(-lock)?\.json$|\.nvmrc$|\.github/workflows/eval\.yml$)'
CHANGED="$(git diff --name-only "$(git merge-base "$BASE" HEAD)")"
if grep -qE "$EVAL_PATHS" <<<"$CHANGED"; then
  # Subprocess work with deadlines: it must not overlap the suite either.
  settle
  run_step eval "test:eval" npm run test:eval
fi

if [[ $WITH_CLI -eq 1 ]]; then
  # Real `claude` against a fake host (tests/cli). The step log starts with the CLI version.
  settle
  run_step cli "cli (real claude)" bash -c 'claude --version; HARNU_WITH_CLI=1 npx vitest run tests/cli'
fi

if [[ $WITH_E2E -eq 1 ]]; then
  # The e2e job builds with VITE_HARNU_E2E (ci.yml), so --with-e2e does too.
  # Build and e2e each run alone, in this order: e2e loads the out/ that the build writes.
  settle
  run_step build "build" env VITE_HARNU_E2E=1 npm run build
  settle
  if command -v xvfb-run >/dev/null 2>&1; then
    run_step e2e "e2e (headless)" xvfb-run -a npm run e2e:ci
  else
    run_step e2e "e2e (headless)" npm run e2e:ci
  fi
fi

settle

FAILED=0
for state in "${RESULT_STATES[@]}"; do
  [[ "$state" != "pass" && "$state" != "skipped" ]] && FAILED=$((FAILED + 1))
done

echo
if [[ $FAILED -eq 0 ]]; then
  echo "${GREEN}${BOLD}verify: green${OFF} — same gates CI runs."
  [[ $WITH_E2E -eq 0 ]] && echo "${DIM}Not covered: npm run build, e2e job (rerun with --with-e2e).${OFF}"
else
  echo "${RED}${BOLD}verify: $FAILED failing${OFF} — logs in $LOG_DIR"
fi
[[ $FAST -eq 1 ]] && echo "${YELLOW}Coverage thresholds were NOT enforced (--fast).${OFF}"
echo

if [[ -n "$JSON_OUT" ]]; then
  {
    printf '{"base":"%s","failed":%d,"logDir":"%s","steps":[' "$BASE" "$FAILED" "$LOG_DIR"
    for i in "${!RESULT_IDS[@]}"; do
      [[ $i -gt 0 ]] && printf ','
      printf '{"id":"%s","state":"%s","seconds":%s,"log":"%s"}' \
        "${RESULT_IDS[$i]}" "${RESULT_STATES[$i]}" "${RESULT_SECS[$i]}" "${RESULT_LOGS[$i]}"
    done
    printf ']}\n'
  } > "$JSON_OUT"
fi

exit $((FAILED > 0 ? 1 : 0))
