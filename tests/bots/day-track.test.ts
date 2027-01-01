// @vitest-environment jsdom
/**
 * Automations P8 S-6, AC-25: the day track shows today's times as done, next or later, and at most five of
 * them as "Screens" of the spec says. The rows are main's (`todayRows`); the points are what the track draws.
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import FinishPath from '../../src/renderer/src/components/ui/FinishPath.vue'
import { i18n } from '../../src/renderer/src/i18n'
import type { Translate } from '../../src/renderer/src/lib/automations-view'
import { dayTrack } from '../../src/renderer/src/lib/bots-view'
import type { BotRow } from '../../src/preload'

type TodayRow = BotRow['today'][number]
const t = i18n.global.t as unknown as Translate

const at = (hour: number, minute = 0): number => new Date(2026, 11, 9, hour, minute).getTime()
const row = (hour: number, state: TodayRow['state'], failed = false): TodayRow => ({
  automationId: `r${hour}`,
  at: at(hour),
  state,
  ...(failed ? { failed } : {})
})
const nameOf = (id: string): string => `Routine ${id.slice(1)}`
const track = (rows: TodayRow[]): ReturnType<typeof dayTrack> => dayTrack(rows, nameOf, t)

/** What a person reads of each point: its label, its time line and its state as a word. */
function drawn(rows: TodayRow[]): { points: string[]; earlier: string; more: string } {
  const { points, earlier, more } = track(rows)
  const w = mount(FinishPath, {
    props: {
      points,
      earlier,
      earlierLabel: t('automations.bots.earlier', { n: earlier }),
      more,
      moreLabel: t('automations.bots.more', { n: more }),
      label: 'Today'
    },
    global: { plugins: [i18n] }
  })
  const text = (sel: string, li: ReturnType<typeof w.find>): string => li.find(sel).text()
  const left = (part: string): string => {
    const li = w.find(`[data-dsqa-part=${part}]`)
    return li.exists() ? `${li.text()} | ${li.attributes('title')}` : ''
  }
  return {
    points: w
      .findAll('li[data-state]')
      .map((li) =>
        [
          text('.path-label', li),
          text('.path-note', li),
          text('.sr-only', li),
          li.attributes('data-state')
        ].join(' | ')
      ),
    earlier: left('path-earlier'),
    more: left('path-more')
  }
}

describe('picks the points', () => {
  it("shows today's times as done, next or later, each with its state as a word", () => {
    expect(drawn([row(8, 'done'), row(13, 'done'), row(18, 'next'), row(20, 'later')])).toEqual({
      points: [
        'Routine 8 | 08:00 | Done | passed',
        'Routine 13 | 13:00 | Done | passed',
        'Routine 18 | 18:00 | Next | current',
        'Routine 20 | 20:00 | Later | later'
      ],
      earlier: '',
      more: ''
    })
  })

  it('a running time is the current one, and a time that passed without a run says so', () => {
    const rows = [row(8, 'missed'), row(13, 'running'), row(18, 'next')]
    expect(drawn(rows).points).toEqual([
      'Routine 8 | Did not run | 08:00 | stopped',
      'Routine 13 | Running | 13:00 | running',
      'Routine 18 | 18:00 | Next | current'
    ])
    // One step is the current one for a screen reader: what runs now, else the next.
    const steps = (list: TodayRow[]): (string | undefined)[] =>
      mount(FinishPath, { props: { ...track(list), label: 'Today' } })
        .findAll('li[data-state]')
        .map((li) => li.attributes('aria-current'))
    expect(steps(rows)).toEqual([undefined, 'step', undefined])
    expect(steps([rows[0], rows[2]])).toEqual([undefined, 'step'])
  })

  it('five are all shown', () => {
    const rows = [row(6, 'done'), row(7, 'done'), row(8, 'done'), row(9, 'done'), row(10, 'next')]
    expect(drawn(rows).points).toHaveLength(5)
    expect(drawn(rows).more).toBe('')
  })

  const day = (hours: number[], next: number): TodayRow[] =>
    hours.map((h) => row(h, h < next ? 'done' : h === next ? 'next' : 'later'))
  const labels = (rows: TodayRow[]): string[] => track(rows).points.map((p) => p.note ?? '')

  it('more than five: the two before the next one, the next one, the two after it, and +{n}', () => {
    const rows = day([6, 7, 8, 9, 10, 11, 12, 13], 9)
    expect(labels(rows)).toEqual(['07:00', '08:00', '09:00', '10:00', '11:00'])
    expect(drawn(rows)).toMatchObject({
      earlier: '+1 | 1 earlier today',
      more: '+2 | 2 more today'
    })
  })

  it('near an edge of the day it shows the ones there are on that side', () => {
    expect(labels(day([6, 7, 8, 9, 10, 11], 6))).toEqual(['06:00', '07:00', '08:00'])
    expect(track(day([6, 7, 8, 9, 10, 11], 6))).toMatchObject({ earlier: 0, more: 3 })
    expect(labels(day([6, 7, 8, 9, 10, 11], 11))).toEqual(['09:00', '10:00', '11:00'])
    expect(track(day([6, 7, 8, 9, 10, 11], 11))).toMatchObject({ earlier: 3, more: 0 })
  })

  it('more than five and nothing next: the last five, and +{n}', () => {
    const rows = [6, 7, 8, 9, 10, 11, 12].map((h) => row(h, 'done'))
    expect(labels(rows)).toEqual(['08:00', '09:00', '10:00', '11:00', '12:00'])
    expect(drawn(rows)).toMatchObject({ earlier: '+2 | 2 earlier today', more: '' })
  })

  it('"more today" counts only times still to come, wherever the hidden ones stand', () => {
    // Five past and three to come: every hidden one is past.
    expect(track(day([6, 7, 8, 9, 10, 11, 12, 13], 11))).toMatchObject({ earlier: 3, more: 0 })
    // A time that waits for its turn is the next one, with runs that ended after it.
    const waiting = [
      row(6, 'next'),
      ...[7, 8, 9, 10].map((h) => row(h, 'done')),
      row(20, 'later'),
      row(21, 'later')
    ]
    expect(track(waiting)).toMatchObject({ earlier: 2, more: 2 })
  })

  it('a run that failed is not done: a point of its own, with its word to read', () => {
    expect(drawn([row(8, 'done', true), row(9, 'done'), row(18, 'next')]).points).toEqual([
      'Routine 8 | Failed | 08:00 | failed',
      'Routine 9 | 09:00 | Done | passed',
      'Routine 18 | 18:00 | Next | current'
    ])
  })

  it('a blocked bot has no next point: what is to come is later', () => {
    const rows = day([6, 7, 8, 9, 10, 11, 12, 13], 9)
    const { points, ...left } = dayTrack(rows, nameOf, t, true)
    expect(points.map((p) => p.state)).toEqual(['passed', 'passed', 'later', 'later', 'later'])
    expect(points.map((p) => p.word)).not.toContain('Next')
    expect(points.some((p) => p.now)).toBe(false)
    expect(left).toEqual({ earlier: 1, more: 2 })
  })
})
