import { describe, expect, it } from 'vitest'
import { imageFilesOf } from '../src/renderer/src/lib/code-editor/image-paste'

/** A DataTransfer stand-in: the pure helper only reads `files` and `getData`. */
function data(files: Array<{ type: string }>, text = ''): DataTransfer {
  return {
    files: files as unknown as FileList,
    getData: (type: string): string => (type === 'text/plain' ? text : '')
  } as unknown as DataTransfer
}

describe('imageFilesOf', () => {
  it('takes the images of a screenshot paste', () => {
    expect(imageFilesOf(data([{ type: 'image/png' }]))).toHaveLength(1)
  })

  it('leaves a text paste alone', () => {
    expect(imageFilesOf(data([], 'hello'))).toEqual([])
    expect(imageFilesOf(null)).toEqual([])
  })

  it('treats a payload that also carries text as a text paste (spreadsheet ranges)', () => {
    expect(imageFilesOf(data([{ type: 'image/png' }], '1\t2\n3\t4'))).toEqual([])
  })

  it('ignores non-image files', () => {
    expect(imageFilesOf(data([{ type: 'application/pdf' }]))).toEqual([])
  })

  it('takes dropped images even when the drop also names text', () => {
    expect(imageFilesOf(data([{ type: 'image/webp' }], 'photo.webp'), true)).toHaveLength(1)
  })
})
