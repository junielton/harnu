import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { Prec, type Extension } from '@codemirror/state'
import { keymap } from '@codemirror/view'

/**
 * Auto-close of brackets and quotes. It lives in its own module so the dynamic `import()` in
 * `languages.ts` puts `@codemirror/autocomplete` in a lazy chunk shared by every code language,
 * instead of the editor's initial chunk. Backspace must delete an auto-closed pair before the
 * default single-character delete sees it, hence the raised precedence on the keymap.
 */
export const autoClose: Extension = [closeBrackets(), Prec.high(keymap.of(closeBracketsKeymap))]
