// @vitest-environment jsdom
/**
 * The line endings of a file's text on an approval row (design.md §6 "Needs you rows"). When every line
 * ends in CRLF the row says so once; otherwise each carriage return is an escape, as anywhere else.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { i18n } from '@renderer/i18n'
import ApprovalRow from '../src/renderer/src/components/ApprovalRow.vue'
import { parseApprovalBody } from '../src/main/approval-parse'
import { fromCrlf } from '../src/shared/visible-text'

const NOTE = 'Windows line endings (CRLF)'

/** Every argument of the opened row: its name, the note if it has one, and its text as drawn. */
async function opened(
  provider: string,
  tool_name: string,
  tool_input: Record<string, string>
): Promise<Array<[string, boolean, string]>> {
  const wire = parseApprovalBody(
    { session_id: `${provider}:s`, tool_name, tool_input },
    { requestId: 'r', provider, createdAtMs: 1, deadlineMs: 2 }
  )
  expect(wire.view).toBe('part')
  const w = mount(ApprovalRow, {
    global: { plugins: [i18n] },
    props: { approval: { ...wire, folderAlias: 'example-web', sessionSummary: 'a session' } }
  })
  expect(w.find('[data-approval-actions] button.bg-green-soft').exists()).toBe(false)
  await w.get('[data-approval-toggle]').trigger('click', { detail: 1 })
  return w.findAll('[data-approval-full] > div').map((arg) => {
    const note = arg.find('[data-approval-crlf]')
    if (note.exists()) expect(note.text()).toBe(NOTE)
    // The template's own line breaks around the value are not part of it.
    const text = arg.findAll('dd').at(-1)!.element.textContent!
    return [arg.get('dt').text(), note.exists(), text.replace(/^\n? *|\n? *$/g, '')]
  })
}

beforeEach(() => {
  i18n.global.locale.value = 'en'
  setActivePinia(createPinia())
  ;(window as unknown as { api: unknown }).api = new Proxy(
    {},
    { get: (_t, key: string) => (key.startsWith('on') ? () => () => {} : vi.fn(async () => null)) }
  )
})

describe('the old and new text of an edit', () => {
  it('of a Windows file says it once', async () => {
    const input = { path: 'a.ts', old_str: 'a\r\nb', new_str: 'a\r\nc' }
    expect(await opened('copilot', 'edit', input)).toEqual([
      ['path', false, 'a.ts'],
      ['old_str', true, 'a\nb'],
      ['new_str', true, 'a\nc']
    ])
  })

  it('that differ only in their line endings do not read the same', async () => {
    const input = { path: 'a.ts', old_str: 'a\r\nb', new_str: 'a\nb' }
    expect(await opened('copilot', 'edit', input)).toEqual([
      ['path', false, 'a.ts'],
      ['old_str', true, 'a\nb'],
      ['new_str', false, 'a\nb']
    ])
  })

  it('shows every carriage return when the endings are mixed', async () => {
    const input = { path: 'a.ts', old_str: 'a\r\nb\n', new_str: 'a\rb' }
    expect(await opened('copilot', 'edit', input)).toEqual([
      ['path', false, 'a.ts'],
      ['old_str', false, 'a\\u{D}\nb'],
      ['new_str', false, 'a\\u{D}b']
    ])
  })

  it('shows what else nobody can see', async () => {
    const input = { path: 'a.ts', new_str: 'a\u202e\r\nb\rc' }
    expect((await opened('copilot', 'edit', input))[1]).toEqual([
      'new_str',
      true,
      'a\\u{202E}\nb\\u{D}c'
    ])
  })

  it('is the whole text of a new file, too', async () => {
    const input = { path: 'a.ts', file_text: 'a\r\nb' }
    expect((await opened('copilot', 'create', input))[1]).toEqual(['file_text', true, 'a\nb'])
  })
})

it('a change of Codex’s is a diff, a new file or a deleted one', async () => {
  const input = {
    files: 'update /a, add /b, delete /c',
    'update /a': '@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n',
    'add /b': '@@ -1 +1 @@\na\r\n',
    'delete /c': 'a\r\nb'
  }
  expect((await opened('codex', 'apply_patch', input)).slice(1)).toEqual([
    ['update /a', true, '@@ -1,2 +1,2 @@\n a\n-b\n+c'],
    ['add /b', false, '@@ -1 +1 @@\na\\u{D}'],
    ['delete /c', true, 'a\nb']
  ])
})

describe('the diff of a file Codex also moves, which ends by naming the new path', () => {
  const HUNK = '@@ -1,3 +1,3 @@\n a\r\n-b\r\n+c\r\n d\r\n'
  const arg = async (diff: string): Promise<[boolean, string]> => {
    const row = await opened('codex', 'apply_patch', {
      files: 'update /a → /b',
      'update /a → /b': diff
    })
    return [row[1][1], row[1][2]]
  }

  it('says it once, and still names the path', async () => {
    expect(await arg(`${HUNK}\n\nMoved to: /b`)).toEqual([
      true,
      '@@ -1,3 +1,3 @@\n a\n-b\n+c\n d\n\n\nMoved to: /b'
    ])
  })

  it('also when the file has no newline at its end', async () => {
    const diff = '@@ -1,2 +1,2 @@\n-a\r\n+b\r\n c\n\\ No newline at end of file\n'
    expect(await arg(`${diff}\n\nMoved to: /b`)).toEqual([
      true,
      `${diff.replaceAll('\r', '')}\n\nMoved to: /b`
    ])
  })

  it.each([
    ['the file’s last line ends in a bare newline', '@@ -1,2 +1,2 @@\n a\r\n-b\n+c\n'],
    ['one line in the middle does', '@@ -1,3 +1,3 @@\n a\r\n-b\n+c\r\n d\r\n'],
    ['the file’s own last lines look like the end', `${HUNK}+\n+\n+Moved to: /b\n`]
  ])('shows every carriage return when %s', async (_name, diff) => {
    const text = `${diff}\n\nMoved to: /b`
    expect(await arg(text)).toEqual([false, text.replaceAll('\r', '\\u{D}')])
  })

  it.each([
    ['a newline', '/b\nc', '/b\nc'],
    ['the words of the end', '/b\n\nMoved to: /c', '/b\n\nMoved to: /c'],
    ['a CRLF', '/b\r\nc', '/b\\u{D}\nc'],
    ['a carriage return at its end', '/b\r', '/b\\u{D}'],
    ['a line separator', '/b\u2028c', '/b\\u{2028}c']
  ])('shows every carriage return when the path has %s', async (_name, path, drawn) => {
    expect(await arg(`${HUNK}\n\nMoved to: ${path}`)).toEqual([
      false,
      `${HUNK.replaceAll('\r', '\\u{D}')}\n\nMoved to: ${drawn}`
    ])
  })

  it('takes nothing for that end but the last line, on its own', async () => {
    // A bare newline of the file there would go unsaid.
    for (const end of ['\nMoved to: /b', '\n\nMoved to: /b\n', '\n\nMoved: /b'])
      expect((await arg(`${HUNK}${end}`))[0]).toBe(false)
    expect(fromCrlf('a\r\nb\r\n\n\nMoved to: /b')).toBeNull()
  })
})

describe('anywhere else a carriage return is always shown', () => {
  it.each([
    ['copilot', 'bash', 'command'],
    ['antigravity', 'run_command', 'CommandLine'],
    ['antigravity', 'replace_text', 'NewText'],
    ['copilot', 'server-tool', 'script'],
    ['copilot', 'edit', 'path']
  ])('%s %s, %s', async (provider, tool, name) => {
    expect((await opened(provider, tool, { [name]: 'a\r\nb' }))[0]).toEqual([
      name,
      false,
      'a\\u{D}\nb'
    ])
  })
})
