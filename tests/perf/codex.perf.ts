/**
 * The Codex cases (T545 F11), apart from `scale.perf.ts`: the adapter asks Electron for Harnu's version,
 * and the stand-in for it stays out of the file that measures Claude.
 */
import { vi } from 'vitest'
import { registerCases } from './support/run-cases'

vi.mock('electron', () => ({ app: { getPath: () => '/ud', getVersion: () => '0.0.0' } }))

// The suite's files share one process: a file that ran before may have loaded the adapter without the stand-in.
vi.resetModules()
const { CODEX_MAIN_CASES } = await import('./codex-cases')

registerCases('scale fixture: Codex on the reference fleet', CODEX_MAIN_CASES)
