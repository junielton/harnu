/**
 * The boot wave (design.md §6 "Boot wave"): what a terminal pane shows while its CLI session
 * boots. This module holds the record's type; `session-host.ts` owns every record.
 */

/** One boot of one session. `id` tells two boots apart; `done` turns true once and stays. */
export interface SessionBoot {
  id: number
  done: boolean
}

/** How long the wave takes to leave: `--dur-boot-fade` (design.md §9). */
export const BOOT_WAVE_FADE_MS = 700

/** The space between dots, in CSS pixels. */
const DOT_PITCH = 24

/**
 * Draw one frame of the wave: a dot grid whose size ripples outward from the centre. `width` and
 * `height` are the canvas size in device pixels, `t` is milliseconds since mount, and every dot
 * takes `color`.
 */
export function drawBootWave(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  dpr: number,
  t: number,
  color: string
): void {
  ctx.clearRect(0, 0, width, height)
  const pitch = DOT_PITCH * dpr
  const nx = Math.ceil(width / pitch)
  const ny = Math.ceil(height / pitch)
  ctx.fillStyle = color
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < ny; j++) {
      const x = ((i + 0.5) * width) / nx
      const y = ((j + 0.5) * height) / ny
      // 1.6 makes the ripple an ellipse, wider than tall, to suit a wide pane.
      const d = Math.hypot(x - width / 2, (y - height / 2) * 1.6) / dpr
      const w = Math.sin(d / 38 - t / 260) * 0.5 + 0.5
      ctx.globalAlpha = 0.12 + 0.3 * w
      ctx.beginPath()
      ctx.arc(x, y, (1.1 + 1.6 * w) * dpr, 0, 2 * Math.PI)
      ctx.fill()
    }
  }
}
