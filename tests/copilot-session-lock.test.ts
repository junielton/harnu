/**
 * Copilot's session lock is undocumented, and the adapter's liveness rests on it (T545 D1): the
 * contract pins it, and the drift watcher checks it on every new release, so an update that drops
 * it files a provider-break instead of quietly turning every idle session to "no signal".
 */
import { afterEach, describe, expect, it } from 'vitest'
import { chmodSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  COPILOT_BEHAVIOUR_PINS,
  COPILOT_SESSION_LOCK
} from '../src/main/providers/copilot/contract/contract'
import { copilotDrift } from '../src/main/providers/copilot/contract/drift-report'
import {
  sessionLockBreaks,
  withBehaviourBreaks
} from '../src/main/providers/copilot/contract/session-lock'
import { hasBreak, type SurfaceDiff } from '../src/main/providers/contract/surface-core'
import { probeSessionLock } from '../scripts/provider-drift/copilot-drift'
import { mkRealTmp } from './helpers/tmp'

const cleanDiff = (): SurfaceDiff => ({
  from: '1.0.124',
  to: '1.0.130',
  removedDeclared: [],
  added: { options: [], commands: [], hookEvents: [] },
  removedOther: { options: [], commands: [], hookEvents: [] }
})

describe('the pinned session lock', () => {
  it('names inuse.<pid>.lock under session-state/<id>, and nothing else', () => {
    expect(COPILOT_SESSION_LOCK.path).toBe('session-state/<id>/inuse.<pid>.lock')
    expect(COPILOT_SESSION_LOCK.pattern.test('inuse.4242.lock')).toBe(true)
    for (const n of ['inuse.4242.hold', 'inuse.lock', 'inuse.x.lock', 'events.jsonl']) {
      expect(COPILOT_SESSION_LOCK.pattern.test(n)).toBe(false)
    }
  })

  it('is a behaviour pin: written at spawn, removed at exit, checked by the drift watcher', () => {
    const pin = COPILOT_BEHAVIOUR_PINS.find((p) => p.id === 'session-lock-at-spawn')
    expect(pin?.observed).toMatch(/at spawn/)
    expect(pin?.observed).toMatch(/at exit/)
    expect(pin?.evidence).toMatch(/drift/)
  })
})

describe('sessionLockBreaks', () => {
  it('claimed and released: nothing to report', () => {
    expect(sessionLockBreaks({ claimed: true, released: true })).toEqual([])
  })

  it('never claimed: a behaviour break naming the lock and what it feeds', () => {
    const [b, ...rest] = sessionLockBreaks({ claimed: false, released: true })
    expect(rest).toEqual([])
    expect(b).toMatchObject({ kind: 'behaviour', name: COPILOT_SESSION_LOCK.path, gates: [] })
    expect(b.usedBy).toMatch(/not written at spawn/)
    expect(b.usedBy).toMatch(/liveness/)
  })

  it('claimed but left behind at exit: a behaviour break', () => {
    const [b] = sessionLockBreaks({ claimed: true, released: false })
    expect(b.usedBy).toMatch(/still there after exit/)
  })

  it('folded into the diff, a break files a provider-break issue with a behaviour row', () => {
    const diff = withBehaviourBreaks(
      cleanDiff(),
      sessionLockBreaks({ claimed: false, released: true })
    )
    expect(hasBreak(diff)).toBe(true)
    const [issue] = copilotDrift.driftIssues(diff)
    expect(issue.label).toBe('provider-break')
    expect(issue.body).toContain(`| behaviour | \`${COPILOT_SESSION_LOCK.path}\` |`)
    expect(withBehaviourBreaks(cleanDiff(), []).removedDeclared).toEqual([])
  })
})

// POSIX only: the probe runs Copilot under Python's `pty` module and the stand-in CLI is a `#!/bin/sh`
// script; neither exists on Windows, and the drift job that calls the probe runs on Linux. The app's own
// lock detection (`locksIn` in adapter.ts, a readdir and a name match) is covered on every platform by
// the boot-watch tests in copilot-adapter.test.ts.
describe.skipIf(process.platform === 'win32')(
  'probeSessionLock (the drift job, against a stand-in CLI)',
  () => {
    const dirs: string[] = []
    afterEach(() => {
      for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
    })
    /** A fake `copilot` that takes `--session-id <id>` and does `body` with $D its session folder. The
     *  probe stops it as soon as the lock is there, so a body sets its trap before it writes the lock. */
    function fakeCli(body: string): string {
      const dir = mkRealTmp('harnu-fake-copilot-')
      dirs.push(dir)
      const bin = join(dir, 'copilot')
      writeFileSync(bin, `#!/bin/sh\nD="$COPILOT_HOME/session-state/$2"\nmkdir -p "$D"\n${body}\n`)
      chmodSync(bin, 0o755)
      return bin
    }
    const fast = { claimMs: 3000, exitMs: 5000 }

    it('a CLI that claims and releases its lock under a terminal: claimed and released', async () => {
      const bin = fakeCli(
        '[ -t 0 ] || exit 3\ntrap \'rm -f "$D/inuse.$$.lock"; exit 0\' HUP\ntouch "$D/inuse.$$.lock"\nwhile :; do sleep 0.05; done'
      )
      expect(await probeSessionLock(bin, fast)).toEqual({ claimed: true, released: true })
    }, 15_000)

    it('a CLI that never writes the lock: not claimed', async () => {
      const bin = fakeCli("trap 'exit 0' HUP\nwhile :; do sleep 0.05; done")
      expect(await probeSessionLock(bin, { ...fast, claimMs: 500 })).toEqual({
        claimed: false,
        released: true
      })
    }, 15_000)

    it('a CLI that leaves its lock behind at exit: claimed, not released', async () => {
      const bin = fakeCli(
        'trap \'exit 0\' HUP\ntouch "$D/inuse.$$.lock"\nwhile :; do sleep 0.05; done'
      )
      expect(await probeSessionLock(bin, fast)).toEqual({ claimed: true, released: false })
    }, 15_000)
  }
)
