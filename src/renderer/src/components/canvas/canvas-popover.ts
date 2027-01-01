import type { InjectionKey } from 'vue'

/** Ctrl/⌘+S from a popover of the properties panel, or from a field of the text sheet: Save. */
export const CANVAS_POPOVER_SAVE: InjectionKey<() => void> = Symbol('canvas-popover-save')
