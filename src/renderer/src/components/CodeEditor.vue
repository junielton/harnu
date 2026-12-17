<script setup lang="ts">
/**
 * CodeEditor — the file pane's edit surface (and, read-only, its code view) (design.md §6 "Markdown pane" → "Editor"): a
 * CodeMirror 6 view with the VS Code keymap, multiple cursors and search/replace, wrapped as a
 * plain v-model component so the pane's draft/dirty/save state stays in `MarkdownPane.vue`.
 * The language comes from the file's extension and loads lazily, one chunk per language; code
 * files also get line numbers, folding and auto-close. Every colour comes from `themes.css`
 * tokens (see `lib/code-editor/theme.ts` and `highlight.ts`).
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { EditorState, Transaction } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  codeEditorExtensions,
  destroyEditor,
  setFilePath,
  setReadOnly,
  setWrap
} from '../lib/code-editor'
import { imagePasteExtension, type AttachImage } from '../lib/code-editor/image-paste'

const props = defineProps<{
  /** The buffer (v-model). */
  modelValue: string
  /** Soft-wrap long lines. */
  wrap: boolean
  /** Accessible name of the editing surface. */
  editorLabel: string
  /** View mode of a code file: highlighted, selectable and copyable, but not editable. */
  readOnly?: boolean
  /** The file being edited: picks the language, and decides line numbers, folding, auto-close. */
  filePath?: string
  /** Stores a pasted or dropped image and returns the text to insert. Absent ⇒ images are not handled. */
  attachImage?: AttachImage
}>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const { t } = useI18n()
const host = ref<HTMLDivElement | null>(null)
let view: EditorView | null = null

/** CodeMirror's built-in search strings → the app's localized copy. */
function searchPhrases(): Record<string, string> {
  return {
    Find: t('codeEditor.search.find'),
    Replace: t('codeEditor.search.replace'),
    next: t('codeEditor.search.next'),
    previous: t('codeEditor.search.previous'),
    all: t('codeEditor.search.all'),
    'match case': t('codeEditor.search.matchCase'),
    'by word': t('codeEditor.search.byWord'),
    regexp: t('codeEditor.search.regexp'),
    replace: t('codeEditor.search.replaceOne'),
    'replace all': t('codeEditor.search.replaceAll'),
    close: t('codeEditor.search.close'),
    'current match': t('codeEditor.search.currentMatch'),
    'on line': t('codeEditor.search.onLine'),
    'replaced match on line $': t('codeEditor.search.replacedMatchOnLine'),
    'replaced $ matches': t('codeEditor.search.replacedMatches'),
    'Go to line': t('codeEditor.search.goToLine'),
    go: t('codeEditor.search.go')
  }
}

onMounted(() => {
  if (!host.value) return
  view = new EditorView({
    parent: host.value,
    state: EditorState.create({
      doc: props.modelValue,
      extensions: [
        codeEditorExtensions({
          wrap: props.wrap,
          phrases: searchPhrases(),
          ariaLabel: props.editorLabel,
          readOnly: props.readOnly,
          filePath: props.filePath
        }),
        imagePasteExtension(() => props.attachImage),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) emit('update:modelValue', update.state.doc.toString())
        })
      ]
    })
  })
  // The language arrives a moment later (its chunk is fetched the first time it is needed).
  if (props.filePath) void setFilePath(view, props.filePath)
})

onBeforeUnmount(() => {
  if (view) destroyEditor(view)
  view = null
})

// The pane swaps the buffer from outside (reload, re-target, stale-banner reload): mirror it
// into the view without making it an undoable edit or echoing it back.
watch(
  () => props.modelValue,
  (next) => {
    if (!view || next === view.state.doc.toString()) return
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: next },
      annotations: Transaction.addToHistory.of(false)
    })
  }
)

// The pane re-targets another file without remounting: switch language and code-file chrome.
watch(
  () => props.filePath,
  (filePath) => {
    if (view && filePath) void setFilePath(view, filePath)
  }
)

watch(
  () => props.readOnly,
  (readOnly) => {
    if (view) setReadOnly(view, readOnly === true)
  }
)

watch(
  () => props.wrap,
  (wrap) => {
    if (view) setWrap(view, wrap)
  }
)

/** Focus the editor with the caret at the end, so a file opens ready to type after its last line. */
function focusEnd(): void {
  if (!view) return
  const end = view.state.doc.length
  view.dispatch({ selection: { anchor: end }, scrollIntoView: true })
  view.focus()
}

/** Focus without moving the selection (F6 pane-focus ring). */
function focus(): void {
  view?.focus()
}

defineExpose({ focus, focusEnd })
</script>

<template>
  <div ref="host" class="code-editor min-h-0 flex-1 overflow-hidden bg-bg"></div>
</template>

<style scoped>
.code-editor :deep(.cm-editor) {
  height: 100%;
}

/* Scrollbars follow the app's `.scrollable` convention (main.css): thin, invisible until the
   area is hovered, then `--color-border-2`. The editor scrolls inside `.cm-scroller`, so it
   cannot take the class itself. */
.code-editor :deep(.cm-scroller) {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
.code-editor :deep(.cm-scroller:hover) {
  scrollbar-color: var(--color-border-2) transparent;
}
.code-editor :deep(.cm-scroller::-webkit-scrollbar) {
  width: 8px;
  height: 8px;
}
.code-editor :deep(.cm-scroller::-webkit-scrollbar-track),
.code-editor :deep(.cm-scroller::-webkit-scrollbar-corner) {
  background: transparent;
}
.code-editor :deep(.cm-scroller::-webkit-scrollbar-thumb) {
  background: transparent;
  border-radius: 4px;
}
.code-editor :deep(.cm-scroller:hover::-webkit-scrollbar-thumb) {
  background: var(--color-border-2);
}
</style>
