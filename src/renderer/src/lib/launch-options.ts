/**
 * The models and efforts Harnu offers where a session is launched or planned: the startup dialog
 * with its form and routing table, the roadmap board's dispatch confirm, and the canvas pane's
 * planned model. One list. A value is what is passed on (`--model`, `--effort`) and is shown as it
 * is written.
 */
import { RUN_EFFORTS } from '../../../shared/canvas-box-extras'

export const LAUNCH_MODELS: readonly string[] = ['opus', 'sonnet', 'haiku', 'fable']

/** The efforts the board file takes, so that a planned one can always be written. */
export const LAUNCH_EFFORTS: readonly string[] = RUN_EFFORTS
