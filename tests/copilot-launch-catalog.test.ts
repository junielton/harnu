/**
 * T545 D5 (plan Task 6, D-3..D-5): Copilot CLI's launch options. Every flag a catalog row names is
 * declared in the contract (so the drift watcher sees it), reserved flags never leave extra
 * arguments, and a posture the probe no longer lists launches with no posture flag at all.
 */
import { describe, it, expect } from 'vitest'
import { COPILOT_LAUNCH_CATALOG } from '../src/main/providers/copilot/launch-catalog'
import { COPILOT_DECLARED_FLAGS } from '../src/main/providers/copilot/contract/contract'
import { copilotLaunchArgs } from '../src/main/providers/copilot/launch-args'
import { buildCatalogArgs, catalogRows, stripReserved } from '../src/shared/client-settings'
import { resolveLaunchPosture } from '../src/shared/client-settings'

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e'
const declared = new Set(COPILOT_DECLARED_FLAGS.map((f) => f.flag))

describe("Copilot CLI's launch catalog", () => {
  it('names only declared flags', () => {
    for (const r of catalogRows(COPILOT_LAUNCH_CATALOG)) {
      if (r.flag) expect(declared.has(r.flag), r.flag).toBe(true)
      if (r.negFlag) expect(declared.has(r.negFlag), r.negFlag).toBe(true)
    }
  })

  it('offers the three postures the manifest declares, with no accept-edits or auto', () => {
    const posture = catalogRows(COPILOT_LAUNCH_CATALOG).find((r) => r.normalized === 'posture')
    expect(posture?.options?.map((o) => o.posture)).toEqual(['ask', 'plan', 'bypass'])
  })

  it('reserves the flags Harnu owns on the command line', () => {
    expect(COPILOT_LAUNCH_CATALOG.reservedFlags).toEqual(
      expect.arrayContaining([
        '--session-id',
        '--resume',
        '-r',
        '--plugin-dir',
        '--interactive',
        '-i',
        '--no-auto-update'
      ])
    )
  })
})

describe('buildCatalogArgs', () => {
  it('repeats a list flag per item and passes each value as one argument', () => {
    expect(buildCatalogArgs(COPILOT_LAUNCH_CATALOG, { addDirs: ['a', 'b'] })).toEqual([
      '--add-dir=a',
      '--add-dir=b'
    ])
  })

  it('writes a negatable switch set off as its negative flag, and leaves an unset one out', () => {
    expect(buildCatalogArgs(COPILOT_LAUNCH_CATALOG, { experimental: false })).toEqual([
      '--no-experimental'
    ])
    expect(buildCatalogArgs(COPILOT_LAUNCH_CATALOG, { experimental: true })).toEqual([
      '--experimental'
    ])
    expect(buildCatalogArgs(COPILOT_LAUNCH_CATALOG, {})).toEqual([])
  })

  it('passes tool allow and deny rules, never letting a rule swallow the next flag', () => {
    expect(
      buildCatalogArgs(COPILOT_LAUNCH_CATALOG, {
        toolAllow: ['shell(git:*)'],
        toolDeny: ['shell(git push)']
      })
    ).toEqual(['--allow-tool=shell(git:*)', '--deny-tool=shell(git push)'])
  })

  it('leaves the normalized model, effort and posture rows to the launch request', () => {
    expect(
      buildCatalogArgs(COPILOT_LAUNCH_CATALOG, { model: 'gpt-5', effort: 'high', posture: 'plan' })
    ).toEqual([])
  })
})

describe('stripReserved', () => {
  it('drops a reserved flag and its value, in both spellings', () => {
    expect(
      stripReserved(
        ['--resume', 'x', '--foo', '--session-id=abc', '-r', 'y', '--bar'],
        COPILOT_LAUNCH_CATALOG.reservedFlags
      )
    ).toEqual(['--foo', '--bar'])
  })
})

describe('resolveLaunchPosture', () => {
  it('launches with no posture when the saved one is not in the manifest (never a near one)', () => {
    expect(resolveLaunchPosture(COPILOT_LAUNCH_CATALOG, 'plan', ['ask', 'bypass'])).toBeUndefined()
    expect(resolveLaunchPosture(COPILOT_LAUNCH_CATALOG, 'plan', ['ask', 'plan'])).toBe('plan')
    expect(resolveLaunchPosture(COPILOT_LAUNCH_CATALOG, 'nonsense', ['ask'])).toBeUndefined()
  })
})

describe('copilotLaunchArgs with catalog options', () => {
  it('puts the catalog flags after the posture and before the extra arguments', () => {
    expect(
      copilotLaunchArgs(
        { kind: 'new', nativeId: ID },
        {
          harnuSessionId: 'h',
          cwd: '/w',
          posture: 'plan',
          options: { addDirs: ['/x'] },
          extraArgs: ['--resume', 'other', '--debug']
        },
        null
      )
    ).toEqual(['--session-id', ID, '--no-auto-update', '--plan', '--add-dir=/x', '--debug'])
  })
})
