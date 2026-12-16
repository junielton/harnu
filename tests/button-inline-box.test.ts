/**
 * A button's inline style never sets both a fixed `height` and a vertical `padding` (BUG-347).
 * With `height: 28px; padding: 7px 14px` and a border, the content box is 12px tall, the 18.75px
 * line box overflows downward and the label sits about 3px below the centre. `ui/Button.vue`
 * owns the button box; a call site uses it instead of hand-rolling one.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parse } from '@vue/compiler-sfc'

const ROOT = resolve(__dirname, '..')
const COMPONENTS = join(ROOT, 'src/renderer/src/components')
const CANONICAL = join(COMPONENTS, 'ui/Button.vue')

// compiler-core node types
const ELEMENT = 1
const ATTRIBUTE = 6
const DIRECTIVE = 7

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any

function vueFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name)
    if (d.isDirectory()) return vueFiles(p)
    return d.name.endsWith('.vue') ? [p] : []
  })
}

/** The source of an element's `style` attribute and `:style` binding, joined. */
function inlineStyle(el: Node): string {
  return el.props
    .map((p: Node) => {
      if (p.type === ATTRIBUTE && p.name === 'style') return p.value?.content ?? ''
      if (p.type === DIRECTIVE && p.name === 'bind' && p.arg?.content === 'style')
        return p.exp?.content ?? ''
      return ''
    })
    .join(';')
}

/** `height` / `padding*` declarations, from CSS text or from a `:style` object or string. */
function declarations(style: string): { prop: string; value: string }[] {
  const decl = /(?<![\w-])(height|padding(?:-?[A-Za-z]+)*)['"]?\s*:\s*['"`]?([^;,'"`}]+)/g
  return [...style.matchAll(decl)].map((m) => ({
    prop: m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
    value: m[2].trim()
  }))
}

const isZero = (value: string): boolean => /^0(px|rem|em|%)?$/.test(value)

function setsFixedHeight(style: string): boolean {
  return declarations(style).some(
    (d) => d.prop === 'height' && /^[\d.]+(px|rem|em)?\b/.test(d.value)
  )
}

function setsVerticalPadding(style: string): boolean {
  return declarations(style).some(({ prop, value }) => {
    const parts = value.split(/\s+/)
    if (prop === 'padding') return !isZero(parts[0]) || !isZero(parts[2] ?? parts[0])
    if (/^padding-(top|bottom|block(-start|-end)?)$/.test(prop))
      return parts.some((v) => !isZero(v))
    return false
  })
}

/** Lines of the `<button>` / `<Button>` elements in an SFC whose inline style breaks the box. */
function offendingLines(source: string): number[] {
  const { descriptor } = parse(source)
  if (!descriptor.template?.ast) return []
  const out: number[] = []
  const walk = (n: Node): void => {
    if (n.type === ELEMENT && (n.tag === 'button' || n.tag === 'Button')) {
      const style = inlineStyle(n)
      if (setsFixedHeight(style) && setsVerticalPadding(style)) out.push(n.loc.start.line)
    }
    for (const c of n.children ?? []) walk(c)
    for (const b of n.branches ?? []) walk(b)
  }
  walk(descriptor.template.ast)
  return out
}

const sfc = (template: string): string => `<template>${template}</template>`

describe('button inline box detector', () => {
  it.each([
    ['static style', '<button style="padding: 7px 14px; height: 28px">x</button>'],
    ['multi-line style', '<button style="\n  height: 28px;\n  padding: 7px 14px;\n">x</button>'],
    ['longhand padding', '<button style="height: 28px; padding-top: 4px">x</button>'],
    [
      'split across style and :style',
      '<button style="height: 28px" :style="{ padding: \'7px 14px\' }">x</button>'
    ],
    [
      'camelCase object binding',
      "<button :style=\"{ height: '28px', paddingBottom: '4px' }\">x</button>"
    ],
    [
      'string binding',
      '<button :style="on ? \'height: 28px; padding: 7px 14px\' : undefined">x</button>'
    ],
    ['override on <Button>', '<Button style="height: 28px; padding: 7px 14px">x</Button>'],
    ['inside v-if', '<div><button v-if="a" style="height: 2rem; padding: 4px">x</button></div>']
  ])('flags %s', (_name, template) => {
    expect(offendingLines(sfc(template))).toHaveLength(1)
  })

  it.each([
    ['height alone', '<button style="height: 28px">x</button>'],
    ['padding alone', '<button style="padding: 7px 14px">x</button>'],
    ['horizontal padding only', '<button style="height: 28px; padding: 0 10px">x</button>'],
    ['horizontal longhand', '<button style="height: 28px; padding-left: 12px">x</button>'],
    [
      'min-height and line-height',
      '<button style="min-height: 28px; line-height: 1; padding: 7px">x</button>'
    ],
    ['height auto', '<button style="height: auto; padding: 7px">x</button>'],
    ['another element', '<div style="height: 28px; padding: 7px">x</div>']
  ])('accepts %s', (_name, template) => {
    expect(offendingLines(sfc(template))).toEqual([])
  })
})

describe('component buttons', () => {
  it('no button sets a fixed height together with a vertical padding', () => {
    const offenders = vueFiles(COMPONENTS)
      .filter((file) => file !== CANONICAL)
      .flatMap((file) =>
        offendingLines(readFileSync(file, 'utf8')).map((line) => `${relative(ROOT, file)}:${line}`)
      )
    expect(offenders).toEqual([])
  })
})
