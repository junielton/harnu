/**
 * What "Select connected" reaches (design.md §6, "Panel actions"): the ids of every shape and
 * arrow reachable from `start`, a shape or an arrow, following arrows both ways. From an arrow it
 * starts at both its ends, the arrow included.
 *
 * `shapes` are the ids the walk goes through. A frame is left out of them, so an arrow between a
 * reached shape and a frame is taken and nothing beyond the frame is. A queue, not a recursion:
 * a chain of thousands of shapes does not run out of stack.
 */
export function connectedTo(
  shapes: readonly string[],
  arrows: readonly { id: string; source: string; target: string }[],
  start: string
): string[] {
  const at = new Map(shapes.map((id) => [id, [] as (typeof arrows)[number][]]))
  for (const arrow of arrows) {
    at.get(arrow.source)?.push(arrow)
    if (arrow.target !== arrow.source) at.get(arrow.target)?.push(arrow)
  }

  const found = new Set<string>()
  const queue: string[] = []
  const reach = (id: string): void => {
    if (!at.has(id) || found.has(id)) return
    found.add(id)
    queue.push(id)
  }

  const first = arrows.find((arrow) => arrow.id === start)
  if (first) {
    found.add(first.id)
    reach(first.source)
    reach(first.target)
  } else reach(start)

  for (let i = 0; i < queue.length; i++) {
    for (const arrow of at.get(queue[i])!) {
      found.add(arrow.id)
      reach(arrow.source)
      reach(arrow.target)
    }
  }
  return [...found]
}
