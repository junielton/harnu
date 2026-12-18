import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'node:events'
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  startUpdaterFlow,
  type UpdaterFlowDeps
} from '../src/main/updater-flow'

/**
 * T89 — the updater's event wiring (docs/specs/2026-12-17-mac-auto-update, Decisions 3 and 4),
 * driven with a fake electron-updater, a fake Squirrel.Mac and fake timers.
 */

class FakeUpdater extends EventEmitter {
  autoDownload = true
  autoInstallOnAppQuit = true
  checks = 0
  notifyChecks = 0
  /** What the next checkForUpdates resolves to. */
  next: { downloadPromise?: Promise<unknown> | null } | null = null
  checkForUpdates = vi.fn(async () => {
    this.checks++
    return this.next
  })
  checkForUpdatesAndNotify = vi.fn(async () => {
    this.notifyChecks++
    return null
  })
}

const SIGNED = { developerIdSigned: true, readOnly: false }

function setup(over: Partial<UpdaterFlowDeps> = {}) {
  const updater = new FakeUpdater()
  const native = new EventEmitter()
  const sent: [string, unknown][] = []
  const logs: string[] = []
  const flow = startUpdaterFlow({
    platform: 'darwin',
    updater,
    nativeUpdater: native,
    mac: SIGNED,
    send: (c, p) => sent.push([c, p]),
    log: (m) => logs.push(m),
    timers: {
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (h) => clearInterval(h as NodeJS.Timeout)
    },
    ...over
  })
  const channels = (): string[] => sent.map(([c]) => c)
  const of = (c: string): unknown[] => sent.filter(([x]) => x === c).map(([, p]) => p)
  return { updater, native, sent, logs, flow, channels, of }
}

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('choosing the flow', () => {
  it('a signed Mac app on a writable volume is automatic and downloads by itself', () => {
    const { flow, updater } = setup()
    expect(flow.kind).toBe('mac-auto')
    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it('an ad-hoc Mac app is manual and downloads nothing (AC-16)', () => {
    const { flow, updater } = setup({ mac: { developerIdSigned: false, readOnly: false } })
    expect(flow.kind).toBe('manual')
    expect(updater.autoDownload).toBe(false)
    expect(updater.autoInstallOnAppQuit).toBe(false)
  })

  it('Windows is manual (AC-6)', () => {
    const { flow, updater } = setup({ platform: 'win32', nativeUpdater: null, mac: undefined })
    expect(flow.kind).toBe('manual')
    expect(updater.autoDownload).toBe(false)
  })

  it('Linux keeps the silent flow (AC-6)', () => {
    const { flow, updater } = setup({ platform: 'linux', nativeUpdater: null, mac: undefined })
    expect(flow.kind).toBe('silent')
    expect(updater.autoDownload).toBe(true)
    expect(updater.autoInstallOnAppQuit).toBe(true)
  })

  it('a Mac with no native updater falls back to manual', () => {
    expect(setup({ nativeUpdater: null }).flow.kind).toBe('manual')
  })
})

describe('Linux: the same checks and events as before (AC-6)', () => {
  it('checks with checkForUpdatesAndNotify at 5 s and hourly, and forwards every event', async () => {
    const { updater, channels, of } = setup({
      platform: 'linux',
      nativeUpdater: null,
      mac: undefined
    })
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    expect(updater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(updater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(2)
    expect(updater.checkForUpdates).not.toHaveBeenCalled()

    updater.emit('error', new Error('offline'))
    expect(of('updater:error')).toEqual([])

    updater.emit('update-available', { version: '0.4.0' })
    updater.emit('download-progress', { percent: 50 })
    updater.emit('update-downloaded', { version: '0.4.0' })
    updater.emit('update-not-available')
    updater.emit('error', new Error('disk full'))
    expect(channels()).toEqual([
      'updater:available',
      'updater:progress',
      'updater:downloaded',
      'updater:none',
      'updater:error'
    ])
    expect(of('updater:error')).toEqual([{ message: 'Error: disk full' }])
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(updater.checkForUpdatesAndNotify).toHaveBeenCalledTimes(3)
  })
})

describe('the manual flow', () => {
  it('Windows: update-available sends the release page, without the move advice', () => {
    const { updater, of } = setup({ platform: 'win32', nativeUpdater: null, mac: undefined })
    updater.emit('update-available', { version: '0.4.0' })
    expect(of('updater:manualAvailable')).toEqual([
      {
        version: '0.4.0',
        releaseUrl: 'https://github.com/junielton/harnu/releases/tag/v0.4.0'
      }
    ])
  })

  it('a signed Mac app on a read-only volume is told to move to Applications (AC-18)', () => {
    const { updater, of, flow } = setup({ mac: { developerIdSigned: true, readOnly: true } })
    expect(flow.kind).toBe('manual')
    updater.emit('update-available', { version: '0.4.0' })
    expect(of('updater:manualAvailable')).toEqual([
      {
        version: '0.4.0',
        releaseUrl: 'https://github.com/junielton/harnu/releases/tag/v0.4.0',
        moveToApplications: true
      }
    ])
  })

  it("an ad-hoc Mac app gets today's text (AC-18)", () => {
    const { updater, of } = setup({ mac: { developerIdSigned: false, readOnly: true } })
    updater.emit('update-available', { version: '0.4.0' })
    expect(of('updater:manualAvailable')[0]).not.toHaveProperty('moveToApplications')
  })
})

describe('the automatic macOS flow', () => {
  it('checks with checkForUpdates, never checkForUpdatesAndNotify, and catches the download', async () => {
    const { updater, logs } = setup()
    updater.checkForUpdates.mockImplementationOnce(async () => {
      updater.checks++
      return { downloadPromise: Promise.reject(new Error('network gone')) }
    })
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(updater.checkForUpdatesAndNotify).not.toHaveBeenCalled()
    expect(logs.some((l) => l.includes('network gone'))).toBe(true)
  })

  it('"Update ready" waits for Squirrel.Mac, not electron-updater, and is sent once (AC-7)', () => {
    const { updater, native, of, flow } = setup()
    updater.emit('update-available', { version: '0.3.91' })
    updater.emit('update-downloaded', { version: '0.3.91', files: [] })
    expect(of('updater:downloaded')).toEqual([])
    expect(flow.installTarget()).toBeNull()

    native.emit('update-downloaded')
    native.emit('update-downloaded')
    expect(of('updater:downloaded')).toEqual([{ version: '0.3.91', files: [] }])
    expect(flow.installTarget()).toBe('0.3.91')
  })

  it('stops the hourly check once an update is ready (AC-8)', async () => {
    const { updater, native } = setup()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    expect(updater.checks).toBe(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(updater.checks).toBe(2)

    updater.emit('update-available', { version: '0.3.91' })
    updater.emit('update-downloaded', { version: '0.3.91' })
    native.emit('update-downloaded')
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 5)
    expect(updater.checks).toBe(2)
  })

  it('a failure after an update was found shows one toast with the release page (AC-9)', async () => {
    const { updater, of } = setup()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    updater.emit('update-available', { version: '0.3.91' })
    // One Squirrel.Mac rejection reaches `error` twice.
    updater.emit('error', new Error('code failed to satisfy specified code requirement(s)'))
    updater.emit('error', new Error('code failed to satisfy specified code requirement(s)'))
    expect(of('updater:error')).toEqual([
      {
        message: 'Error: code failed to satisfy specified code requirement(s)',
        version: '0.3.91',
        releaseUrl: 'https://github.com/junielton/harnu/releases/tag/v0.3.91'
      }
    ])

    // The next hourly check finds the same version and fails the same way: still one toast.
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    updater.emit('update-available', { version: '0.3.91' })
    updater.emit('error', new Error('again'))
    expect(of('updater:error')).toHaveLength(1)
  })

  it('a check that fails before finding an update shows nothing, even after an earlier find (AC-10)', async () => {
    const { updater, of, logs } = setup()
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    updater.emit('error', new Error('offline'))
    expect(of('updater:error')).toEqual([])

    updater.emit('update-available', { version: '0.3.91' })
    // A later check: the Mac is offline now.
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    updater.emit('error', new Error('offline'))
    expect(of('updater:error')).toEqual([])
    expect(logs.filter((l) => l.includes('offline'))).toHaveLength(2)
  })
})

describe('the run after a "Restart now" that did not install (AC-11)', () => {
  it('uses the manual flow and shows the failure toast for that version, once', async () => {
    const { updater, flow, of } = setup({ failedAttempt: '0.3.91' })
    expect(flow.kind).toBe('manual')
    expect(updater.autoDownload).toBe(false)
    await vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS)
    expect(of('updater:error')).toEqual([
      {
        message: 'the update to 0.3.91 was not installed',
        version: '0.3.91',
        releaseUrl: 'https://github.com/junielton/harnu/releases/tag/v0.3.91'
      }
    ])
    // The same version found again does not stack an "Update available" toast on it...
    updater.emit('update-available', { version: '0.3.91' })
    expect(of('updater:manualAvailable')).toEqual([])
    // ...but a newer one does.
    updater.emit('update-available', { version: '0.3.92' })
    expect(of('updater:manualAvailable')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS)
    expect(of('updater:error')).toHaveLength(1)
  })

  it('without a failed attempt the same Mac is automatic again', () => {
    expect(setup({ failedAttempt: null }).flow.kind).toBe('mac-auto')
  })

  it('is ignored off macOS', () => {
    const { flow } = setup({
      platform: 'linux',
      nativeUpdater: null,
      mac: undefined,
      failedAttempt: '9.9.9'
    })
    expect(flow.kind).toBe('silent')
  })
})
