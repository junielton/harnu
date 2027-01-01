/**
 * A lesson's result, delivered as a user turn to the session the viewer names (spec docs/specs/2026-12-30-artifacts,
 * "Answers go to the owner"). The route a page event takes: the renderer pastes, main wakes a parked session first.
 */
import { ipcMain } from 'electron'
import { deliverUserTurn, type DeliveryDeps, type DeliveryOutcome } from '../browser/page-delivery'

/** Far above any lesson's summary; a bigger body is not one. */
export const MAX_LESSON_CHARS = 64 * 1024

const text = (v: unknown, max: number): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max

export function registerLessonDeliver(
  deps: DeliveryDeps,
  isTrusted: (url: string) => boolean
): void {
  ipcMain.handle('lesson:deliver', async (e, args: unknown): Promise<DeliveryOutcome> => {
    if (!isTrusted(e.senderFrame?.url ?? '')) return { status: 'failed', reason: 'not the app' }
    const turn = (args ?? {}) as Record<string, unknown>
    if (
      !text(turn.sessionId, 200) ||
      !text(turn.folder, 4096) ||
      !text(turn.text, MAX_LESSON_CHARS)
    )
      return { status: 'failed', reason: 'bad arguments' }
    return deliverUserTurn(deps, {
      sessionId: turn.sessionId,
      folder: turn.folder,
      text: turn.text,
      source: 'lesson'
    })
  })
}
