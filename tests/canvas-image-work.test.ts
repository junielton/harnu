// @vitest-environment jsdom
/** An SVG image that links to its own parts over and over (design.md §6 "A board too big to draw at once"). */
import { expect, it } from 'vitest'
import { imagesTooBig } from '../src/renderer/src/lib/canvas-work'

/** A dot, ten links to it, ten links to those, and so on. */
const nested = (depth: number, href = 'href'): string => {
  const groups = Array.from(
    { length: depth },
    (_, i) => `<g id="a${i + 1}">${`<use ${href}="#a${i}"/>`.repeat(10)}</g>`
  )
  return svg(`<defs><circle id="a0" r="9"/>${groups.join('')}</defs><use ${href}="#a${depth}"/>`)
}
const svg = (inner: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${inner}</svg>`
const read = (source: string, mime = 'svg+xml'): Record<string, string> => ({
  'assets/a': `data:image/${mime};base64,${btoa(source)}`
})

it.each([
  ['links to links to links', nested(5)],
  ['the older way to write a link', nested(5, 'xlink:href')]
])('%s are too much', (_name, source) => {
  expect(imagesTooBig(read(source))).toBe(true)
})

it.each([
  ['no link', svg('<circle r="9"/>')],
  [
    'a chart, each letter a link to its drawing',
    svg('<path id="a"/>' + '<use href="#a"/>'.repeat(2000))
  ],
  ['a part that links to itself', svg('<g id="a"><use href="#a"/><use href="#b"/></g>')],
  ['no SVG at all', '<use']
])('%s is not', (_name, source) => {
  expect(imagesTooBig(read(source))).toBe(false)
  expect(imagesTooBig(read(source, 'png'))).toBe(false)
})

it('a chain of links too long to follow is too much', () => {
  const links = Array.from(
    { length: 20_000 },
    (_, i) => `<g id="a${i + 1}"><use href="#a${i}"/></g>`
  )
  expect(imagesTooBig(read(svg(`${links.reverse().join('')}<use href="#a20000"/>`)))).toBe(true)
})
