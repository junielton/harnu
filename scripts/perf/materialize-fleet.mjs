/**
 * Puts the reference fleet on disk for a live stall-monitor run (T545 D8, plan Task 4): the same
 * fixture the perf suite builds, Claude transcripts plus the Copilot session store, kept under
 * `--out` instead of a temp dir. Prints the HOME and COPILOT_HOME a Harnu instance must run with.
 * The procedure is `scripts/perf/live-run.md`.
 *
 *   npx vite-node scripts/perf/materialize-fleet.mjs -- --out <empty dir> [--scale 0.25]
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { refuseFleetOut } from './materialize-guard.mjs'
import { REFERENCE_SCALE, buildScaleFixture, scaled } from '../../tests/perf/support/scale-fixture'

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const out = arg('out')
const scale = Number(arg('scale') ?? '1')
const refused = refuseFleetOut(out, homedir())
if (refused) {
  console.error(refused)
  process.exit(2)
}
if (!(scale > 0 && scale <= 1)) {
  console.error('--scale must be above 0 and at most 1.')
  process.exit(2)
}
const root = resolve(out)
const spec = scale === 1 ? REFERENCE_SCALE : scaled(REFERENCE_SCALE, scale)
const f = await buildScaleFixture(spec, { copilot: true, root })
const lines = [
  `HOME=${f.home}`,
  `COPILOT_HOME=${f.copilotHome}`,
  `MAIN_CHECKOUT=${f.repoRoot}`,
  `WORKTREE=${f.worktrees[0]?.path ?? ''}`,
  `SPEC=${JSON.stringify(spec)}`
]
console.log(lines.join('\n'))
await import('node:fs/promises').then((fs) =>
  fs.writeFile(join(root, 'fleet.env'), lines.join('\n') + '\n')
)
