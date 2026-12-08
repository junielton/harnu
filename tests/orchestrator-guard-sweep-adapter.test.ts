/**
 * T545 C6: the boot sweep asks the adapter that owns each armed session (ADR-0028 §4). Only a
 * definite `false` disarms; `true`, `'unknown'`, an adapter without `sessionExists`, a throwing
 * adapter and a provider Harnu has no adapter for all keep the arm.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { realTmpdir } from './helpers/tmp'

let userDataDir = ''
vi.mock('electron', () => ({
  app: {
    getPath: () => userDataDir,
    isPackaged: false,
    getAppPath: () => process.cwd()
  }
}))

import {
  askSessionExists,
  sweepOnBoot,
  type AdapterLookup,
  type ArmedMap
} from '../src/main/orchestrator-guard'
import type { AgentAdapter, SessionRef } from '../src/shared/agent-adapter'
import { BARE_MANIFEST, createFakeAdapter } from './helpers/fake-adapter'

const UUID = '0b9d2f64-6c1e-4a52-9d0e-3f6a8c1b7e21'

function armedPath(): string {
  return join(userDataDir, 'orchestrator-guard', 'armed.json')
}

function writeArmedMap(map: ArmedMap): void {
  mkdirSync(join(userDataDir, 'orchestrator-guard'), { recursive: true })
  writeFileSync(armedPath(), JSON.stringify(map), 'utf8')
}

function armedIds(): string[] {
  return Object.keys(JSON.parse(readFileSync(armedPath(), 'utf8')) as ArmedMap).sort()
}

/** A fake adapter of `provider` answering `sessionExists` with `answer`, or lacking it. */
function fakeWith(
  provider: string,
  answer?: (ref: SessionRef) => Promise<boolean | 'unknown'>
): AgentAdapter & { refs: SessionRef[] } {
  const refs: SessionRef[] = []
  const base = createFakeAdapter({ ...BARE_MANIFEST, provider })
  const adapter = Object.assign(Object.create(base), { id: provider, refs }) as AgentAdapter & {
    refs: SessionRef[]
  }
  if (answer) {
    adapter.sessionExists = async (ref) => {
      refs.push(ref)
      return answer(ref)
    }
  } else {
    adapter.sessionExists = undefined
  }
  return adapter
}

function lookupOf(...adapters: AgentAdapter[]): AdapterLookup {
  return (provider) => {
    const a = adapters.find((x) => x.id === provider)
    if (!a) throw new Error(`No adapter for provider "${provider}"`)
    return a
  }
}

beforeEach(() => {
  userDataDir = mkdtempSync(join(realTmpdir(), 'guard-sweep-adapter-userdata-'))
})

describe('askSessionExists', () => {
  it('asks the owning adapter with the row id and the native id', async () => {
    const fake = fakeWith('fake', async () => true)
    expect(await askSessionExists('fake:ses_1', lookupOf(fake))).toBe(true)
    expect(fake.refs).toEqual([{ harnuSessionId: 'fake:ses_1', nativeId: 'ses_1' }])
  })

  it('routes a bare id to claude', async () => {
    const claude = fakeWith('claude', async () => false)
    expect(await askSessionExists(UUID, lookupOf(claude))).toBe(false)
    expect(claude.refs).toEqual([{ harnuSessionId: UUID, nativeId: UUID }])
  })

  it('is unknown for an id that does not parse, a provider with no adapter, no method, or a throw', async () => {
    const throwing = fakeWith('boom', async () => {
      throw new Error('server down')
    })
    const lookup = lookupOf(fakeWith('bare'), throwing)
    expect(await askSessionExists('BAD:x', lookup)).toBe('unknown')
    expect(await askSessionExists('nobody:x', lookup)).toBe('unknown')
    expect(await askSessionExists('bare:x', lookup)).toBe('unknown')
    expect(await askSessionExists('boom:x', lookup)).toBe('unknown')
  })
})

describe('sweepOnBoot asks the owning adapter', () => {
  it('disarms only on a definite false', async () => {
    writeArmedMap({
      'fake:gone': { folder: '/w', armedAt: 1 },
      'fake:alive': { folder: '/w', armedAt: 2 },
      'fake:unsure': { folder: '/w', armedAt: 3 }
    })
    const verdicts: Record<string, boolean | 'unknown'> = {
      gone: false,
      alive: true,
      unsure: 'unknown'
    }
    const fake = fakeWith('fake', async (ref) => verdicts[ref.nativeId!]!)
    await sweepOnBoot(lookupOf(fake))
    expect(armedIds()).toEqual(['fake:alive', 'fake:unsure'])
  })

  it('keeps the arm when the adapter has no sessionExists', async () => {
    writeArmedMap({ 'bare:x': { folder: '/w', armedAt: 1 } })
    await sweepOnBoot(lookupOf(fakeWith('bare')))
    expect(armedIds()).toEqual(['bare:x'])
  })

  it('keeps the arm of a provider Harnu has no adapter for', async () => {
    writeArmedMap({
      'copilot:abc': { folder: '/w', armedAt: 1 },
      [UUID]: { folder: '/w', armedAt: 2 }
    })
    await sweepOnBoot(lookupOf(fakeWith('claude', async () => false)))
    expect(armedIds()).toEqual(['copilot:abc'])
  })

  it('asks each provider about its own sessions only', async () => {
    writeArmedMap({
      [UUID]: { folder: '/w', armedAt: 1 },
      'fake:one': { folder: '/w', armedAt: 2 }
    })
    const claude = fakeWith('claude', async () => true)
    const fake = fakeWith('fake', async () => true)
    await sweepOnBoot(lookupOf(claude, fake))
    expect(claude.refs.map((r) => r.nativeId)).toEqual([UUID])
    expect(fake.refs.map((r) => r.nativeId)).toEqual(['one'])
  })

  it('leaves armed.json byte for byte when nothing is dropped', async () => {
    writeArmedMap({ 'fake:a': { folder: '/w', armedAt: 1 } })
    const before = readFileSync(armedPath(), 'utf8')
    await sweepOnBoot(lookupOf(fakeWith('fake', async () => 'unknown')))
    expect(readFileSync(armedPath(), 'utf8')).toBe(before)
  })
})
