/**
 * The value of each experiment switch and the numbers of its result line (T1088), owned by the
 * main process and persisted to `<userData>/experiments.json`.
 *
 * No electron import: a feature that reads a switch here stays testable in plain node.
 * `experiments-ipc.ts` is the electron shell around it.
 */

import { mkdirSync, readFileSync } from 'node:fs'
import * as path from 'node:path'
import { atomicWriteFile } from './mcp/atomic-write'
import {
  EXPERIMENTS,
  type ExperimentId,
  type ExperimentResult,
  type ExperimentsState
} from '../shared/experiments'

type ChangeListener = (id: ExperimentId, on: boolean) => void
type StateListener = (state: ExperimentsState) => void
type Change = (state: ExperimentsState) => ExperimentsState

let filePath: string | null = null
/** What readers see: `saved` plus the changes still being written. */
let state: ExperimentsState = { enabled: {}, results: {} }
/** What the file holds. */
let saved: ExperimentsState = state
/** Changes not written yet, oldest first. */
let pending: Change[] = []
const changeListeners = new Set<ChangeListener>()
const stateListeners = new Set<StateListener>()
/** Writes run one after another, so the last one on disk is the last change. */
let writes: Promise<void> = Promise.resolve()

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function numbersOnly(values: unknown): ExperimentResult {
  if (!isRecord(values)) return {}
  return Object.fromEntries(
    Object.entries(values).filter((e): e is [string, number] => Number.isFinite(e[1]))
  )
}

/** Keep only well-typed fields: the file is user-writable. */
function parse(body: string): ExperimentsState {
  const raw: unknown = JSON.parse(body)
  if (!isRecord(raw) || raw.version !== 1) return { enabled: {}, results: {} }
  return {
    enabled: isRecord(raw.enabled)
      ? Object.fromEntries(
          Object.entries(raw.enabled).filter(
            (e): e is [string, boolean] => typeof e[1] === 'boolean'
          )
        )
      : {},
    results: isRecord(raw.results)
      ? Object.fromEntries(Object.entries(raw.results).map(([id, v]) => [id, numbersOnly(v)]))
      : {}
  }
}

/**
 * Load the file. Synchronous on purpose: it runs once at boot, and every reader registered
 * after it gets the stored value on its first read.
 */
export function initExperiments(file: string): void {
  filePath = file
  try {
    state = parse(readFileSync(file, 'utf8'))
  } catch {
    state = { enabled: {}, results: {} }
  }
  saved = state
  pending = []
}

export function experimentsState(): ExperimentsState {
  return state
}

/** Whether an experiment is on. Off until switched on. */
export function isExperimentOn(id: ExperimentId): boolean {
  return state.enabled[id] === true
}

/** Called when a switch changes, after the new value is readable. Returns the unsubscribe. */
export function onExperimentChange(listener: ChangeListener): () => void {
  changeListeners.add(listener)
  return () => void changeListeners.delete(listener)
}

/** Called on any change, switch or result numbers: what the renderer mirrors. */
export function onExperimentsState(listener: StateListener): () => void {
  stateListeners.add(listener)
  return () => void stateListeners.delete(listener)
}

/** Each listener runs on its own: one that throws must not silence the ones after it. */
function tell<A extends unknown[]>(listeners: Set<(...args: A) => void>, ...args: A): void {
  for (const listener of listeners) {
    try {
      listener(...args)
    } catch (e) {
      console.error(`[experiments] a listener failed: ${(e as Error)?.message ?? e}`)
    }
  }
}

/** Make `next` what readers see, and tell whoever follows it. */
function show(next: ExperimentsState): void {
  const before = state
  state = next
  tell(stateListeners, state)
  for (const id of new Set([...Object.keys(before.enabled), ...Object.keys(next.enabled)])) {
    const on = next.enabled[id] === true
    if (on !== (before.enabled[id] === true)) tell(changeListeners, id as ExperimentId, on)
  }
}

/**
 * Apply now, tell the listeners, then persist. A change whose write fails is dropped: readers go
 * back to what the file holds, plus the changes still waiting for their turn.
 */
function commit(change: Change): Promise<void> {
  const file = filePath
  if (file === null) {
    show(change(state))
    saved = state
    return Promise.resolve()
  }
  pending.push(change)
  show(change(state))
  const write = writes.then(async () => {
    const next = change(saved)
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      await atomicWriteFile(file, JSON.stringify({ version: 1, ...next }, null, 2) + '\n', 0o600)
      saved = next
      pending.shift()
    } catch (e) {
      pending.shift()
      console.error(`[experiments] not saved: ${(e as Error)?.message ?? e}`)
      show(pending.reduce((s, waiting) => waiting(s), saved))
      throw e
    }
  })
  writes = write.catch(() => {})
  return write
}

function assertRegistered(id: string): void {
  if (!EXPERIMENTS.some((e) => e.id === id)) throw new Error(`Unknown experiment: ${id}`)
}

export async function setExperimentOn(id: string, on: boolean): Promise<ExperimentsState> {
  assertRegistered(id)
  if (typeof on !== 'boolean') throw new Error('An experiment switch is true or false')
  if ((state.enabled[id] === true) === on) return state
  await commit((s) => ({ ...s, enabled: { ...s.enabled, [id]: on } }))
  return state
}

/** The numbers last stored for an experiment's result line. */
export function experimentResult(id: ExperimentId): ExperimentResult | undefined {
  return state.results[id]
}

/** Replace the numbers of an experiment's result line. Finite numbers only. */
export async function setExperimentResult(
  id: ExperimentId,
  values: ExperimentResult
): Promise<void> {
  assertRegistered(id)
  const numbers = numbersOnly(values)
  await commit((s) => ({ ...s, results: { ...s.results, [id]: numbers } }))
}
