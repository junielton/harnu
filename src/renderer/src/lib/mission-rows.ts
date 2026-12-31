/**
 * T545 F5 (review of #759): a mission record names its sessions by address (`codex:<id>`), and the sidebar
 * knows a session by its row. The missions store reads every answer of the view through here, so the pill,
 * the dropdown, the chip and Ask compare and look up rows only.
 *
 * Pure: `rowIdOf` is the sessions store's. An answer that names no session by address comes back as it is,
 * the same object, so nothing that caches on it is drawn again.
 */
import type { MissionV4ViewReply } from '../../../main/mission-ipc'

type Detail = Extract<MissionV4ViewReply, { state: 'mission' }>['detail']
type RowIdOf = (address: string) => string

/** `list` with `one` applied, or `list` itself when nothing changed. */
function mapped<T>(list: readonly T[], one: (item: T) => T): T[] {
  const next = list.map(one)
  return next.every((item, i) => item === list[i]) ? (list as T[]) : next
}

/** `item` with its session `field` as a row, or `item` itself when it is one already. */
function withRow<T extends object, K extends keyof T>(item: T, field: K, rowIdOf: RowIdOf): T {
  const id = item[field]
  if (typeof id !== 'string') return item
  const row = rowIdOf(id)
  return row === id ? item : { ...item, [field]: row }
}

export function detailWithRows(detail: Detail, rowIdOf: RowIdOf): Detail {
  const led = withRow(detail, 'leads', rowIdOf)
  const sessions = mapped(led.sessions, (s) => withRow(s, 'id', rowIdOf))
  const items = mapped(led.waiting.items, (i) =>
    i.kind === 'attach' ? withRow(i, 'sessionId', rowIdOf) : i
  )
  const next = led.next?.kind === 'attach' ? withRow(led.next, 'sessionId', rowIdOf) : led.next
  if (sessions === led.sessions && items === led.waiting.items && next === led.next) return led
  return { ...led, sessions, next, waiting: { ...led.waiting, items } }
}

export function replyWithRows(reply: MissionV4ViewReply, rowIdOf: RowIdOf): MissionV4ViewReply {
  if (reply.state === 'refused') return reply
  if (reply.state === 'none') {
    const missions = mapped(reply.missions, (m) => withRow(m, 'leads', rowIdOf))
    return missions === reply.missions ? reply : { ...reply, missions }
  }
  const detail = detailWithRows(reply.detail, rowIdOf)
  const sessions = mapped(reply.sessions, (s) => withRow(s, 'id', rowIdOf))
  return detail === reply.detail && sessions === reply.sessions
    ? reply
    : { ...reply, detail, sessions }
}
