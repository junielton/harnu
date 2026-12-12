/**
 * T545 D8 (plan D-10): a Copilot session's folder is matched the way the platform's filesystem
 * reads it. On Windows a drive letter's case, the direction of a slash or a trailing separator does
 * not make two folders different (NTFS ignores case, so the whole path is compared case-folded). On
 * macOS and Linux the compare stays exact, as before.
 */
import { describe, expect, it } from 'vitest'
import { folderKey, sameFolder } from '../src/shared/same-folder'

describe('sameFolder on win32', () => {
  it.each([
    ['C:\\work\\example-web', 'c:\\work\\example-web'],
    ['C:\\work\\example-web', 'C:/work/example-web'],
    ['C:\\work\\example-web\\', 'C:\\work\\example-web'],
    ['C:\\Work\\Example-Web', 'c:/work/example-web/']
  ])('%s is %s', (a, b) => {
    expect(sameFolder(a, b, 'win32')).toBe(true)
  })

  it('keeps two different folders apart', () => {
    expect(sameFolder('C:\\work\\example-web', 'C:\\work\\example-web2', 'win32')).toBe(false)
    expect(sameFolder('C:\\work', 'D:\\work', 'win32')).toBe(false)
  })

  it('keeps a drive root a root', () => {
    expect(folderKey('C:\\', 'win32')).toBe('c:\\')
    expect(sameFolder('C:/', 'c:\\', 'win32')).toBe(true)
  })
})

describe('sameFolder on macOS and Linux (unchanged: exact)', () => {
  it.each(['darwin', 'linux'])('%s compares exactly', (platform) => {
    expect(sameFolder('/work/example-web', '/work/example-web', platform)).toBe(true)
    expect(sameFolder('/work/X', '/work/x', platform)).toBe(false)
    expect(sameFolder('/work/x/', '/work/x', platform)).toBe(false)
  })
})
