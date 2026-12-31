#!/bin/sh
# Probe rows of the parity comparison, Harnu side: the chapter's own tests, run at the head under
# comparison. From the repository root. One worker, two CPUs, a throwaway HOME and temp folder.
set -e
base=${1:-/var/tmp/harnu-ch6/e-s8}
# Second argument: only the parts whose label matches it, to keep one call short.
only=${2:-.}
mkdir -p "$base/tmp" "$base/home"
run() {
  printf %s "$1" | grep -q -E -- "$only" || return 0
  echo "== $1"
  shift
  HOME="$base/home" TMPDIR="$base/tmp" nice -n 19 taskset -c 0,1 npx vitest run "$@" --maxWorkers=1 --reporter=verbose
}
run "R01 R03 R10" tests/digest-engine.test.ts tests/session-digests-handoff.test.ts tests/session-digests-live.test.ts tests/hook-installer.test.ts
run "R10 freshness" tests/handoff-freshness.test.ts
run "R06 R16 R30" tests/memory-links-core.test.ts tests/memory-links-store.test.ts tests/memory-page-cache.test.ts
run "R09 R33 R34" tests/handoff-boot-block.test.ts tests/hook-bridge.test.ts tests/handoff-injection.test.ts tests/handoff-core.test.ts tests/handoff-recap.test.ts tests/secret-patterns.test.ts
run "R12" tests/memory-handoff.test.ts tests/mcp-memory-core.test.ts tests/memory-placement.test.ts
run "R20 R23" tests/memory-runner/proposals.test.ts tests/memory-runner/rollup-store.test.ts
run "R30 R31" tests/memory-history.test.ts tests/memory-history-restore.test.ts tests/memory-backup.test.ts
run "R32" tests/memory-bench-harnu.test.ts
run "N1" tests/memory-reader-scope.test.ts tests/pty-spawn-mcp-withholding.test.ts tests/hook-settings-blob.test.ts tests/handoff-brief.test.ts
run "N2" tests/handoff-global.test.ts tests/handoff-unended.test.ts
