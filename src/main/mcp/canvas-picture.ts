/**
 * Asking the window for the picture of a board (canvas map S-4). The window builds the board off
 * screen with the pane's own code and answers a PNG and the problem list; here the request gets its
 * own deadline, and every way of getting no picture gets one of the codes the verbs answer with.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { dirname } from 'node:path'
import type { CanvasDocument } from '../canvas-core'
import { CommandBridgeError, type CommandBridge } from '../command-bridge'
import { asRecord, textResult } from './tool-result'

/** The renderer command (`stores/command-router.ts`). */
export const CANVAS_PICTURE_COMMAND = 'canvas.picture'
/** The bridge has one deadline for every command; a picture has its own, shorter one. */
export const CANVAS_PICTURE_TIMEOUT_MS = 10_000

export type CanvasPictureCode =
  'NO_WINDOW' | 'PICTURE_TIMEOUT' | 'PICTURE_FAILED' | 'EMPTY_BOARD' | 'BOARD_TOO_BIG'

export type CanvasPicture =
  | {
      ok: true
      /** The PNG, base64. */
      data: string
      /** Image pixels, and image pixels per board unit. */
      size: { width: number; height: number; scale: number }
      problems: unknown[]
    }
  /** `reason`: what the window said went wrong, when it said anything. */
  | { ok: false; code: CanvasPictureCode; reason?: string }

/** The picture of `doc`, the board saved at `path`, zoomed on `ids` when given. */
export async function requestCanvasPicture(
  bridge: CommandBridge | undefined,
  path: string,
  doc: CanvasDocument,
  ids?: string[]
): Promise<CanvasPicture> {
  if (doc.nodes.length === 0) return { ok: false, code: 'EMPTY_BOARD' }
  if (!bridge) return { ok: false, code: 'NO_WINDOW' }
  let answer: unknown
  try {
    answer = await bridge.dispatch(
      CANVAS_PICTURE_COMMAND,
      { doc, dir: dirname(path), ...(ids ? { ids } : {}) },
      CANVAS_PICTURE_TIMEOUT_MS
    )
  } catch (err) {
    const code = err instanceof CommandBridgeError ? err.code : ''
    // A reload drops what was asked of the old page: there is no window to draw with yet.
    if (code === 'NO_WINDOW' || code === 'renderer-reload') return { ok: false, code: 'NO_WINDOW' }
    return { ok: false, code: code === 'TIMEOUT' ? 'PICTURE_TIMEOUT' : 'PICTURE_FAILED' }
  }
  const { ok, code, data, width, height, scale, problems, error } = asRecord(answer)
  // The window counts the work before it draws (`lib/canvas-work.ts`), and this board is over the limit.
  if (code === 'BOARD_TOO_BIG') return { ok: false, code }
  if (
    ok !== true ||
    typeof data !== 'string' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    typeof scale !== 'number' ||
    !Array.isArray(problems)
  ) {
    const reason = typeof error === 'string' ? error : undefined
    return { ok: false, code: 'PICTURE_FAILED', ...(reason ? { reason } : {}) }
  }
  return { ok: true, data, size: { width, height, scale }, problems }
}

/** A JSON answer with the picture after it, so a reader of the first block still gets the JSON. */
export function resultWithPicture(payload: unknown, data: string): CallToolResult {
  const { content } = textResult(payload)
  return { content: [...content, { type: 'image', data, mimeType: 'image/png' }] }
}
