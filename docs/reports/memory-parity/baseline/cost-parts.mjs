// A .mjs script, like those under scripts/, so it cannot carry TypeScript return types.
/* eslint-disable @typescript-eslint/explicit-function-return-type */
// The runner's own main(), with the adapter's cost() also written down part by part: a result file
// keeps only the sum (`chars.text`), and the baseline report needs its four parts. Nothing else of
// the run changes. Run from the repository root, with the runner's arguments, `--out` included:
//
//   nice -n 19 taskset -c 0,1 node docs/reports/memory-parity/baseline/cost-parts.mjs --tool ...
//
// (the runner lowers its priority and takes 2 CPUs only when started as a command, so the line
// above does both). The parts go beside the result, as `<out>-cost-parts.json`.

import { writeFileSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const script = (name) => import(pathToFileURL(path.resolve('scripts', `${name}.mjs`)).href)
const argv = process.argv.slice(2)
const out = argv[argv.indexOf('--out') + 1]
if (!argv.includes('--out') || !out) throw new Error('--out is required: the parts go beside it')

const load = async (tool) => {
  const adapter = await script(`memory-bench-${tool.replaceAll('-', '')}`)
  const create = async (context) => {
    const made = await adapter.create(context)
    const cost = made.cost.bind(made)
    made.cost = async () => {
      const parts = await cost()
      const file = out.replace(/\.json$/, '-cost-parts.json')
      writeFileSync(file, `${JSON.stringify(parts, null, 2)}\n`)
      return parts
    }
    return made
  }
  return { ...adapter, create }
}

const { main } = await script('memory-bench-parity')
await main(argv, { load })
