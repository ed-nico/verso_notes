import { describe, expect, it } from 'vitest'
import { computeLineDiff } from './lineDiff'

describe('computeLineDiff', () => {
  it('marks identical texts as same', () => {
    expect(computeLineDiff('a\nb\nc', 'a\nb\nc')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'same', text: 'b' },
      { kind: 'same', text: 'c' }
    ])
  })

  it('identifies added and deleted lines accurately', () => {
    const oldText = '---\ntags: [draft]\n---\nLine 1\nOld line\nLine 3'
    const newText = '---\ntags: [published]\n---\nLine 1\nNew line\nExtra line\nLine 3'
    const diff = computeLineDiff(oldText, newText)
    expect(diff).toEqual([
      { kind: 'same', text: '---' },
      { kind: 'del', text: 'tags: [draft]' },
      { kind: 'add', text: 'tags: [published]' },
      { kind: 'same', text: '---' },
      { kind: 'same', text: 'Line 1' },
      { kind: 'del', text: 'Old line' },
      { kind: 'add', text: 'New line' },
      { kind: 'add', text: 'Extra line' },
      { kind: 'same', text: 'Line 3' }
    ])
  })
})
