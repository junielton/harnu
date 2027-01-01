import type { InjectionKey } from 'vue'

/** Ctrl/⌘+S from a popover of the properties panel: the pane's Save. */
export const CANVAS_POPOVER_SAVE: InjectionKey<() => void> = Symbol('canvas-popover-save')
