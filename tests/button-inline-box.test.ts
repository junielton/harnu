/**
 * A button never sets both a fixed `height` and a vertical `padding` (BUG-347), whether the two
 * come from an inline style, Tailwind classes or a `<style>` rule. With `height: 28px;
 * padding: 7px 14px` and a border, the content box is 12px tall, the 18.75px line box overflows
 * downward and the label sits about 3px below the centre. `ui/Button.vue` owns the button box; a
 * call site uses it instead of hand-rolling one.
 *
 * Out of reach of a static read: class names assembled at run time (`btn-${size}`) or held in a
 * script constant, and a height and a padding split between a `.wrapper button` rule and the
 * button's own classes.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { parse, type SFCDescriptor } from '@vue/compiler-sfc'
import postcss, { type Rule } from 'postcss'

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

/** The source of an element's attribute `name` and its `:name` binding. */
function attrSources(el: Node, name: string): { fixed: string; bound: string } {
  let fixed = ''
  let bound = ''
  for (const p of el.props as Node[]) {
    if (p.type === ATTRIBUTE && p.name === name) fixed = p.value?.content ?? ''
    if (p.type === DIRECTIVE && p.name === 'bind' && p.arg?.content === name)
      bound = p.exp?.content ?? ''
  }
  return { fixed, bound }
}

/**
 * What one source says about the box. A padding side is `true` when something makes it non-zero,
 * `false` when the source only zeroes it, and `undefined` when the source says nothing.
 */
interface Box {
  height: boolean
  top?: boolean
  bottom?: boolean
}

const either = (a?: boolean, b?: boolean): boolean | undefined => (a || b ? true : (a ?? b))

/** Join statements of equal weight: any non-zero value counts. */
const merge = (boxes: Box[]): Box =>
  boxes.reduce<Box>(
    (all, b) => ({
      height: all.height || b.height,
      top: either(all.top, b.top),
      bottom: either(all.bottom, b.bottom)
    }),
    { height: false }
  )

/** `height` / `padding*` declarations, from CSS text or from a `:style` object or string. */
function declarations(style: string): { prop: string; value: string }[] {
  const decl = /(?<![\w-])(height|padding(?:-?[A-Za-z]+)*)['"]?\s*:\s*['"`]?([^;,'"`}]+)/g
  return [...style.matchAll(decl)].map((m) => ({
    prop: m[1].replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
    value: m[2].replace(/!important/, '').trim()
  }))
}

const isZero = (value: string): boolean => /^0(px|rem|em|%)?$/.test(value)
const isFixedLength = (value: string): boolean =>
  /^([\d.]+(px|rem|em|vh)?$|var\(|calc\()/.test(value) && !isZero(value)

/** Top and bottom of a `padding` shorthand. */
function shorthand(value: string): { top: boolean; bottom: boolean } {
  const parts = value.split(/\s+/)
  return { top: !isZero(parts[0]), bottom: !isZero(parts[2] ?? parts[0]) }
}

function declarationBox(style: string): Box {
  return merge(
    declarations(style).map(({ prop, value }): Box => {
      if (prop === 'height') return { height: isFixedLength(value) }
      if (prop === 'padding') return { height: false, ...shorthand(value) }
      const nonZero = value.split(/\s+/).some((v) => !isZero(v))
      if (/^padding-(top|block-start)$/.test(prop)) return { height: false, top: nonZero }
      if (/^padding-(bottom|block-end)$/.test(prop)) return { height: false, bottom: nonZero }
      if (prop === 'padding-block') return { height: false, ...shorthand(value) }
      return { height: false }
    })
  )
}

/** Split `md:hover:py-2` into its variant and its utility, ignoring colons inside brackets. */
function variantOf(token: string): { variant: string; utility: string } {
  let depth = 0
  let cut = -1
  for (let i = 0; i < token.length; i++) {
    if (token[i] === '[' || token[i] === '(') depth++
    else if (token[i] === ']' || token[i] === ')') depth--
    else if (token[i] === ':' && depth === 0) cut = i
  }
  return {
    variant: token.slice(0, cut + 1),
    utility: token.slice(cut + 1).replace(/^!|!$/g, '')
  }
}

/** The box Tailwind utilities give an element; within one variant `pt` beats `py` beats `p`. */
function utilityBox(tokens: string[]): Box {
  const boxes: Box[] = []
  const paddings = new Map<string, Record<string, { top: boolean; bottom: boolean }>>()
  const value = '(\\d+(?:\\.\\d+)?|px|\\[[^\\]]+\\]|\\([^)]+\\))'
  const unwrap = (v: string): string =>
    v === 'px' ? '1px' : v.replace(/^[[(]|[\])]$/g, '').replace(/_/g, ' ')

  for (const token of tokens) {
    const { variant, utility } = variantOf(token)
    const property = /^\[([a-z-]+):(.+)\]$/.exec(utility)
    if (property) {
      boxes.push(declarationBox(`${property[1]}: ${property[2].replace(/_/g, ' ')}`))
      continue
    }
    const height = new RegExp(`^(?:h|size)-${value}$`).exec(utility)
    if (height) {
      const v = unwrap(height[1])
      boxes.push({ height: !v.endsWith('%') && !isZero(v) })
      continue
    }
    const padding = new RegExp(`^(p|py|pt|pb)-${value}$`).exec(utility)
    if (padding) {
      const group = paddings.get(variant) ?? {}
      group[padding[1]] = shorthand(unwrap(padding[2]))
      paddings.set(variant, group)
    }
  }

  for (const { p, py, pt, pb } of paddings.values()) {
    boxes.push({ height: false, top: (pt ?? py ?? p)?.top, bottom: (pb ?? py ?? p)?.bottom })
  }
  return merge(boxes)
}

/** Every class name an element can carry: `class`, plus the strings and object keys of `:class`. */
function classNames(el: Node): string[] {
  const { fixed, bound } = attrSources(el, 'class')
  const strings = [...bound.matchAll(/'([^']*)'|"([^"]*)"|`([^`]*)`/g)].map(
    (m) => m[1] ?? m[2] ?? m[3]
  )
  const keys = [...bound.matchAll(/[{,]\s*([A-Za-z_]\w*)\s*:/g)].map((m) => m[1])
  return [fixed, ...strings, ...keys].flatMap((v) => v.split(/\s+/)).filter(Boolean)
}

interface StyleRule {
  line: number
  /** Classes of the selector's subject, the compound the rule actually styles. */
  classes: string[]
  /** The subject is the `button` element itself. */
  element: boolean
  box: Box
}

function subjectOf(selector: string): { classes: string[]; element: boolean } {
  const bare = selector
    .replace(/:(?:deep|slotted|global)\(([^()]*)\)/g, '$1')
    .replace(/:[\w-]+\([^()]*\)|\[[^\]]*\]/g, '')
    .trim()
  const subject = bare.split(/\s*[>+~]\s*|\s+/).at(-1) ?? ''
  return {
    classes: [...subject.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]),
    element: /^button(?![\w-])/.test(subject)
  }
}

/** A rule's selectors with CSS nesting resolved against its parents. */
function selectorsOf(rule: Rule): string[] {
  const parent = rule.parent?.type === 'rule' ? selectorsOf(rule.parent as Rule) : null
  if (!parent) return rule.selectors
  return rule.selectors.flatMap((s) =>
    parent.map((p) => (s.includes('&') ? s.replaceAll('&', p) : `${p} ${s}`))
  )
}

function styleRules(descriptor: SFCDescriptor): StyleRule[] {
  return descriptor.styles.flatMap((block) => {
    const out: StyleRule[] = []
    postcss.parse(block.content).walkRules((rule) => {
      const boxes = (rule.nodes ?? []).map((node): Box => {
        if (node.type === 'decl') return declarationBox(`${node.prop}: ${node.value}`)
        if (node.type === 'atrule' && node.name === 'apply')
          return utilityBox(node.params.split(/\s+/))
        return { height: false }
      })
      const line = block.loc.start.line + (rule.source?.start?.line ?? 1) - 1
      for (const selector of selectorsOf(rule))
        out.push({ line, ...subjectOf(selector), box: merge(boxes) })
    })
    return out
  })
}

/** A fixed height plus a non-zero vertical padding. Later layers override earlier ones' padding. */
function breaksBox(...layers: Box[]): boolean {
  const side = (key: 'top' | 'bottom'): boolean | undefined =>
    layers.reduce<boolean | undefined>((value, layer) => layer[key] ?? value, undefined)
  return layers.some((l) => l.height) && Boolean(side('top') || side('bottom'))
}

/**
 * Lines of an SFC where a button's box breaks: `<button>` / `<Button>` elements judged by their
 * Tailwind classes, the `<style>` rules naming their classes and their inline style (in cascade
 * order), and `<style>` rules that style the `button` element itself.
 */
function offendingLines(source: string): number[] {
  const { descriptor } = parse(source)
  const rules = styleRules(descriptor)
  const out: number[] = rules.filter((r) => r.element && breaksBox(r.box)).map((r) => r.line)
  const walk = (n: Node): void => {
    if (n.type === ELEMENT && (n.tag === 'button' || n.tag === 'Button')) {
      const classes = classNames(n)
      const matching = rules.filter(
        (r) => !r.element && r.classes.length > 0 && r.classes.every((c) => classes.includes(c))
      )
      const style = attrSources(n, 'style')
      const broken = breaksBox(
        utilityBox(classes),
        merge(matching.map((r) => r.box)),
        declarationBox(`${style.fixed};${style.bound}`)
      )
      if (broken) out.push(n.loc.start.line)
    }
    for (const c of n.children ?? []) walk(c)
    for (const b of n.branches ?? []) walk(b)
  }
  if (descriptor.template?.ast) walk(descriptor.template.ast)
  return out
}

const sfc = (template: string, css = ''): string =>
  `<template>${template}</template>${css && `<style scoped>${css}</style>`}`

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

describe('button box detector: Tailwind classes', () => {
  it.each([
    ['height with py', '<button class="h-7 py-[7px]">x</button>'],
    ['all-side padding', '<button class="h-7 p-2">x</button>'],
    ['top padding', '<button class="h-[28px] pt-1">x</button>'],
    ['bottom padding', '<button class="h-8 pb-px">x</button>'],
    ['size utility', '<button class="size-7 py-1">x</button>'],
    ['arbitrary shorthand', '<button class="h-7 p-[7px_14px]">x</button>'],
    ['arbitrary properties', '<button class="[height:28px] [padding:5px_10px]">x</button>'],
    ['variant padding', '<button class="h-7 md:py-2">x</button>'],
    ['important height', '<button class="!h-8 py-2">x</button>'],
    ['side re-added over p-0', '<button class="h-7 p-0 pt-2">x</button>'],
    ['ternary :class', "<button :class=\"on ? 'h-7 py-2' : 'px-2'\">x</button>"],
    ['object :class', '<button class="h-7" :class="{ \'py-2\': on }">x</button>'],
    [
      'class height with inline padding',
      '<button class="h-7" style="padding: 7px 14px">x</button>'
    ],
    ['override on <Button>', '<Button class="!h-8 py-2">x</Button>']
  ])('flags %s', (_name, template) => {
    expect(offendingLines(sfc(template))).toHaveLength(1)
  })

  it.each([
    ['height alone', '<button class="h-7 px-3">x</button>'],
    ['py-0', '<button class="h-7 py-0 px-3">x</button>'],
    ['p-0', '<button class="h-7 p-0">x</button>'],
    ['py-0 overriding p', '<button class="h-7 p-2 py-0">x</button>'],
    ['padding alone', '<button class="py-2 px-3">x</button>'],
    ['min and max height', '<button class="min-h-8 max-h-10 py-2">x</button>'],
    ['relative height', '<button class="h-full py-2">x</button>'],
    [
      'inline zero padding over a class',
      '<button class="h-7 py-2" style="padding: 0 10px">x</button>'
    ]
  ])('accepts %s', (_name, template) => {
    expect(offendingLines(sfc(template))).toEqual([])
  })
})

describe('button box detector: <style> rules', () => {
  const box = 'height: 28px; padding: 5px 10px'

  it.each([
    ['class rule', '<button class="seg">x</button>', `.seg { ${box} }`],
    [
      'class from :class',
      "<button :class=\"[a(), s ? 'seg-sm' : 'seg-md']\">x</button>",
      `.seg-md { ${box} }`
    ],
    ['unquoted object key', '<button :class="{ tall: on }">x</button>', `.tall { ${box} }`],
    [
      'split across rules',
      '<button class="a b">x</button>',
      '.a { height: 28px } .b { padding: 5px 0 }'
    ],
    ['rule height with class padding', '<button class="a py-2">x</button>', '.a { height: 28px }'],
    ['state selector', '<button class="seg">x</button>', `.row > .seg:hover { ${box} }`],
    ['element selector', '<div class="chips"><button>x</button></div>', `.chips button { ${box} }`],
    [
      'deep element selector',
      '<div class="chips"><Chip /></div>',
      `.chips :deep(button) { ${box} }`
    ],
    ['nested rule', '<button class="a on">x</button>', `.a { &.on { ${box} } }`],
    ['@apply', '<button class="a">x</button>', '.a { @apply h-7 py-2; }'],
    [
      'custom-property height',
      '<button class="a">x</button>',
      '.a { height: var(--row); padding: 4px }'
    ]
  ])('flags %s', (_name, template, css) => {
    expect(offendingLines(sfc(template, css))).toHaveLength(1)
  })

  it.each([
    ['horizontal only', '<button class="seg">x</button>', '.seg { height: 28px; padding: 0 10px }'],
    ['rule on no button', '<div class="seg"><button>x</button></div>', `.seg { ${box} }`],
    [
      'button only an ancestor',
      '<button class="seg"><span class="dot">x</span></button>',
      `.seg .dot { ${box} }`
    ],
    ['min-height', '<button class="seg">x</button>', '.seg { min-height: 28px; padding: 5px }'],
    [
      'inline zero padding over a rule',
      '<button class="seg" style="padding: 0">x</button>',
      `.seg { ${box} }`
    ]
  ])('accepts %s', (_name, template, css) => {
    expect(offendingLines(sfc(template, css))).toEqual([])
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
