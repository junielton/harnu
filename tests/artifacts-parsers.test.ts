/**
 * Artifacts S-3 — the parsers of `index-core.ts` read a file's text in the main process, so each must be
 * linear: an odd file must never freeze the app. The bounds are far above a linear scan on a slow CI
 * machine and far below what a backtracking pattern needs at these sizes.
 */
import { describe, it, expect } from 'vitest'
import { docTitle, fileRefs, pageTitle } from '../src/main/artifacts/index-core'

/** The read a title gets. */
const HEAD = 64 * 1024
/** The most a page snapshot parses: an entry file or a stylesheet. */
const PAGE = 5 * 1024 * 1024
const BOUND_MS = 1000
/** 64 KiB scanned once is well under a millisecond. */
const TITLE_BOUND_MS = 60

const fill = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length))

function timed<T>(job: () => T): { out: T; ms: number } {
  const started = performance.now()
  const out = job()
  return { out, ms: performance.now() - started }
}

/** A title's bound is tight, so the best of three: one pause must not fail a linear scan. */
const best = <T>(job: () => T): { out: T; ms: number } =>
  [timed(job), timed(job), timed(job)].sort((a, b) => a.ms - b.ms)[0]!

describe('a title is read in linear time', () => {
  it.each([
    ['a heading with a long run of inner spaces', '# x' + ' '.repeat(HEAD) + 'y'],
    ['a heading with a long run of closing marks', '# x ' + fill('# ', HEAD) + 'y'],
    ['lines of spaces', fill(' '.repeat(4096) + '\n', HEAD)]
  ])('%s', { timeout: 120_000 }, (_, text) => {
    expect(best(() => docTitle(text)).ms).toBeLessThan(TITLE_BOUND_MS)
  })

  it.each([
    ['<title opened over and over', fill('<title', HEAD)],
    ['titles that are never closed', fill('<title>x', HEAD)],
    ['a title tag that never ends', '<title ' + ' '.repeat(HEAD)]
  ])('%s', { timeout: 120_000 }, (_, text) => {
    const { out, ms } = best(() => pageTitle(text))
    expect(out).toBe('')
    expect(ms).toBeLessThan(TITLE_BOUND_MS)
  })
})

describe('what a page names is read in linear time', () => {
  it.each([
    ['url( followed by spaces', 'css', 'url(' + ' '.repeat(PAGE)],
    ['url( followed by a value and spaces', 'css', 'url(a' + ' '.repeat(PAGE) + 'b'],
    ['url( opened over and over', 'css', fill('url(', PAGE)],
    ['a comment that is never closed', 'css', fill('/*a', PAGE)],
    ['@import followed by spaces', 'css', fill('@import' + ' '.repeat(4096), PAGE)],
    ['quoted imports that are never closed', 'css', fill('@import "', PAGE) + "@import '"],
    ['<!-- opened over and over', 'html', fill('<!--', PAGE)],
    ['<script opened and never closed', 'html', fill('<script>', PAGE)],
    ['<script tags that never end', 'html', fill('<script ', PAGE)],
    ['src= followed by spaces', 'html', fill('src=' + ' '.repeat(4096), PAGE)],
    ['src followed by spaces', 'html', 'src' + ' '.repeat(PAGE)],
    ['a quoted value that is never closed', 'html', 'src="' + fill(" src='", PAGE)],
    ['url( followed by spaces', 'html', '<style>url(' + ' '.repeat(PAGE)]
  ] as const)('%s: %s', { timeout: 120_000 }, (_, type, text) => {
    expect(timed(() => fileRefs(text, type)).ms).toBeLessThan(BOUND_MS * 2)
  })
})

/* What the parsers answer, so the scanners stay what the patterns were. */
describe('the parsers still answer the same', () => {
  it('a Markdown title', () => {
    expect(docTitle('text\n# The title  \n')).toBe('The title')
    expect(docTitle('#   Closed heading ##   \n')).toBe('Closed heading')
    expect(docTitle('# C#\n')).toBe('C')
    expect(docTitle('# #\n')).toBe('#')
    expect(docTitle('# a   b\r\n')).toBe('a b')
    expect(docTitle('#No space\n## Second level\n# Third\n')).toBe('Third')
    expect(docTitle('```\n# in a fence\n```\n  ~~~\n# and this\n~~~\n# Out\n')).toBe('Out')
    expect(docTitle('no heading\n')).toBe('')
  })

  it('a page title', () => {
    expect(pageTitle('<TITLE lang="en">A &amp; B</TITLE>')).toBe('A & B')
    expect(pageTitle('<title a="<title>">x<b></title><title>Second</title>')).toBe('Second')
    expect(pageTitle('<title>no end')).toBe('')
  })

  it('what a page names', () => {
    const html = [
      '<!-- <img src="commented.png"> -->',
      '<script src="app.js">const s = "<img src=scripted.png>"</script>',
      '<img SRC = \'a.png\' data-src="not.png"><a href=plain.html>x</a>',
      '<style>@import "a.css"; .x { background: URL( b.png ) }</style>',
      '<div style="background: url(\'c.png\')"></div><img src="a&amp;b.png">',
      '<!-- never closed <img src=kept.png>'
    ].join('\n')
    expect(fileRefs(html, 'html')).toEqual([
      'app.js',
      'a.png',
      'plain.html',
      'a&b.png',
      'kept.png',
      'b.png',
      'c.png',
      'a.css'
    ])
    expect(
      fileRefs(
        '/* url(no.png) */ @import \'x.css\'; a { b: url("y z.png") url(w(.png) url(q) } /* url(k)',
        'css'
      )
    ).toEqual(['y z.png', 'w(.png', 'q', 'k', 'x.css'])
  })
})
