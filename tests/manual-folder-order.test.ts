// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { createPinia, disposePinia, setActivePinia, type Pinia } from 'pinia'
import { nextTick } from 'vue'
import { useSessionsStore, type Folder } from '../src/renderer/src/stores/sessions'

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
