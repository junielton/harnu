// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createPinia, disposePinia, setActivePinia, type Pinia } from 'pinia'
import { nextTick } from 'vue'
import { useSessionsStore, type Folder } from '../src/renderer/src/stores/sessions'
import { useUiStore } from '../src/renderer/src/stores/ui'

let pinia: Pinia

function newStore() {
  pinia = createPinia()
  setActivePinia(pinia)
  return useSessionsStore()
}

function folder(alias: string, repoId?: string): Folder {
  return { path: `/repos/${alias}`, alias, repoId, pinned: true, sessions: [], expanded: false }
}

const names = (store: ReturnType<typeof useSessionsStore>) =>
  store.sidebarTree.map((row) => row.label)

beforeEach(() => localStorage.clear())
afterEach(() => disposePinia(pinia))

it('restores manual mode and order across mode changes and store reloads', async () => {
  let store = newStore()
  store.folders = [folder('alpha'), folder('beta')]
  store.setFolderSort('name')
  store.reorderFolders([...store.sidebarTree].reverse())
  expect(store.folderSort).toBe('manual')
  expect(names(store)).toEqual(['beta', 'alpha'])

  store.setFolderSort('name')
  expect(names(store)).toEqual(['alpha', 'beta'])
  store.setFolderSort('manual')
  expect(names(store)).toEqual(['beta', 'alpha'])
  await nextTick()

  disposePinia(pinia)
  store = newStore()
  store.folders = [folder('alpha'), folder('beta')]
  expect(store.folderSort).toBe('manual')
  expect(names(store)).toEqual(['beta', 'alpha'])
})

it('appends new folders and keeps a repo in place when its header becomes a group', async () => {
  const store = newStore()
  store.folders = [folder('alpha'), { ...folder('beta', '/repos/beta/.git'), isMainWorktree: true }]
  store.setFolderSort('name')
  store.reorderFolders([...store.sidebarTree].reverse())

  store.folders.unshift(folder('aardvark'))
  await nextTick()
  store.folders.unshift(folder('worktree', '/repos/beta/.git'))
  store.folders.unshift(folder('another'))
  expect(names(store)).toEqual(['beta', 'alpha', 'aardvark', 'another'])
})

it('restores the prior sort and saved order when Undo follows a new folder', async () => {
  const store = newStore()
  const ui = useUiStore()
  store.folders = [folder('alpha'), folder('beta'), folder('gamma')]
  store.setFolderSort('name')
  const [alpha, beta, gamma] = store.sidebarTree
  store.reorderFolders([beta, alpha, gamma])
  ui.dismissToast(ui.toasts[0].id)

  store.setFolderSort('name')
  store.reorderFolders([gamma, beta, alpha])
  const toast = ui.toasts[0]
  expect(toast.action?.label).toBe('Undo')
  store.folders.unshift(folder('aardvark'))
  await nextTick()
  expect(names(store)).toEqual(['gamma', 'beta', 'alpha', 'aardvark'])

  await toast.action!.handler()
  ui.dismissToast(toast.id)
  expect(store.folderSort).toBe('name')
  expect(names(store)).toEqual(['aardvark', 'alpha', 'beta', 'gamma'])
  store.setFolderSort('manual')
  expect(names(store)).toEqual(['beta', 'alpha', 'gamma', 'aardvark'])
})

it('replaces the previous toast and undoes just the move that the new toast announced', async () => {
  const store = newStore()
  const ui = useUiStore()
  store.folders = [folder('alpha'), folder('beta'), folder('gamma')]
  store.setFolderSort('name')
  const [alpha, beta, gamma] = store.sidebarTree

  store.reorderFolders([beta, alpha, gamma])
  const first = ui.toasts[0]
  expect(first.action?.label).toBe('Undo')
  store.reorderFolders([beta, gamma, alpha])
  expect(names(store)).toEqual(['beta', 'gamma', 'alpha'])

  expect(ui.toasts).toHaveLength(1)
  const second = ui.toasts[0]
  expect(second.id).not.toBe(first.id)
  expect(second.action?.label).toBe('Undo')
  await second.action!.handler()
  ui.dismissToast(second.id)
  expect(store.folderSort).toBe('manual')
  expect(names(store)).toEqual(['beta', 'alpha', 'gamma'])
})
