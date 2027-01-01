/**
 * The Codex cases (T545 F11), apart from `scale.perf.ts`: the adapter asks Electron for Harnu's version,
 * and the stand-in for it stays out of the file that measures Claude.
 */
import { vi } from 'vitest'
import { CODEX_MAIN_CASES } from './codex-cases'
import { registerCases } from './support/run-cases'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '0.0.0' } }))

registerCases('scale fixture: Codex on the reference fleet', CODEX_MAIN_CASES)
