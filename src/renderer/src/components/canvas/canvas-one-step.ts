import type { Cell, Graph } from '@antv/x6'

/**
 * One undo step around `change`, closed also when it throws. X6 does not close a batch of its own
 * that something threw inside, so one stop can leave the history's deeper than it was: stop until
 * it is back. A batch already open, as a drag's is, stays open and takes this one into it.
 */
export function asOneStep(g: Graph, name: string, change: () => void): void {
  const history = g.getPlugin('history') as unknown as
    { batchCommands?: unknown; batchLevel: number } | undefined
  const depth = (): number => (history?.batchCommands ? history.batchLevel + 1 : 0)
  const before = depth()
  g.startBatch(name)
  try {
    change()
  } finally {
    do g.stopBatch(name)
    while (depth() > before)
  }
}

/**
 * Add cells as one undo step, and take all of it back when one of them cannot be added.
 * `change` does the adding and lists in `added` every cell it is about to add; `holdUnsaved`
 * notes whether there is unsaved work, and the call it returns puts that back.
 */
export function addInOneStep(
  g: Graph,
  name: string,
  holdUnsaved: () => () => void,
  change: (added: (Cell | string)[]) => void
): void {
  const steps = g.getUndoStackSize()
  const restore = holdUnsaved()
  const added: (Cell | string)[] = []
  try {
    asOneStep(g, name, () => change(added))
  } catch (err) {
    // What the history saw it takes back itself; what threw before it saw it goes unrecorded.
    if (g.getUndoStackSize() > steps) g.undoAndCancel()
    g.disableHistory()
    // Arrows were listed after their shapes: they go first.
    for (const cell of added.reverse()) g.removeCell(cell as string)
    g.enableHistory()
    restore()
    throw err
  }
}
