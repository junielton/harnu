import { OpenCodeServer } from './oc-adapter.mjs'
import fs from 'node:fs/promises'
const s = new OpenCodeServer({ url: 'http://127.0.0.1:47811', password: 'spikepw' })
const out = process.argv[2]
if (!out) throw new Error('usage: node tap.mjs <out.jsonl>')
s.subscribe(async (e, at) => {
  await fs.appendFile(out, JSON.stringify({ at: Math.round(at), wall: Date.now(), ...e }) + '\n')
})
