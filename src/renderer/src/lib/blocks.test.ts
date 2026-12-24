import { describe, it, expect } from 'vitest'
import { childrenRange, moveUnit, parseBlocks, serializeBlocks, type Block } from './blocks'

/** parse → serialize helper. */
const roundTrip = (text: string): string => {
  const { blocks, frontmatter } = parseBlocks(text)
  return serializeBlocks(blocks, frontmatter)
}

describe('parseBlocks / serializeBlocks round trip', () => {
  it('preserves ^block-anchors on bullets, headings and paragraphs', () => {
    const text = '# Title ^head1\n\n- item one ^abc123\n- item two\n\na paragraph ^para-9\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('strips a legacy colour marker instead of showing it as text', () => {
    // The row-highlight feature is gone. The marker is peeled off so a note
    // written by an older build never shows `%%color:orange%%` in the prose, and
    // is not written back — the residue clears as notes are edited.
    const { blocks } = parseBlocks('- slept badly %%color:orange%%\n')
    expect(blocks[0].text).toBe('slept badly')
    expect(roundTrip('- slept badly %%color:orange%%\n')).toBe('- slept badly\n')
  })

  it('strips a legacy marker while keeping the anchor beside it', () => {
    const { blocks } = parseBlocks('- item %%color:green%% ^abc123\n')
    expect(blocks[0].text).toBe('item')
    expect(blocks[0].anchor).toBe('abc123')
    expect(roundTrip('- item %%color:green%% ^abc123\n')).toBe('- item ^abc123\n')
  })

  it('does not treat a code block’s body as a colour marker', () => {
    const text = '```\nconst x = "%%color:red%%"\n```\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('keeps the anchor out of the editable text', () => {
    const { blocks } = parseBlocks('- item one ^abc123\n')
    expect(blocks[0].text).toBe('item one')
    expect(blocks[0].anchor).toBe('abc123')
  })

  it('preserves sequential ordered-list numbers', () => {
    const text = '1. first\n2. second\n3. third\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('renumbers ordered lists to what the editor displays (position-based)', () => {
    // The editor always shows position-based numbers (1, 2, 3…) — the file must
    // say what the user sees, so gaps/duplicates normalize on save.
    const text = '3. third\n5. fifth\n9. ninth\n'
    expect(roundTrip(text)).toBe('1. third\n2. fifth\n3. ninth\n')
  })

  it('restarts ordered numbering after an unordered sibling, per run', () => {
    const text = '1. a\n2. b\n- break\n1. c\n2. d\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('numbers nested ordered runs independently of the parent run', () => {
    const text = '1. a\n  1. a1\n  2. a2\n2. b\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('serializes a new ordered item (no ordinal) as 1.', () => {
    const { blocks } = parseBlocks('- x\n')
    blocks[0].ordered = true
    blocks[0].ordinal = undefined
    expect(serializeBlocks(blocks)).toBe('1. x\n')
  })

  it('preserves soft-continuation lines at their hanging indent', () => {
    const text = '- item\n  continuation line\n- next\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('preserves extra indentation on continuation lines', () => {
    const text = '- item\n    deeper continuation\n  normal continuation\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('preserves continuation lines under nested items', () => {
    const text = '- parent\n  - child\n    child continuation\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('leaves fenced code with fake list/anchor syntax untouched', () => {
    const text = '```js\n1. not a list\n- also not\ntext ^not-an-anchor\n```\n'
    expect(roundTrip(text)).toBe(text)
    const { blocks } = parseBlocks(text)
    expect(blocks[0].type).toBe('code')
    expect(blocks[0].anchor).toBeUndefined()
    expect(blocks[0].text).toBe('1. not a list\n- also not\ntext ^not-an-anchor')
  })

  it('round-trips tasks, quotes and tables', () => {
    const text =
      '- [ ] open task\n- [x] done task ^t1\n\n> a quote line\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n'
    expect(roundTrip(text)).toBe(text)
  })

  it('parses a `>` line as a quote block, not a paragraph', () => {
    const { blocks } = parseBlocks('> a quote line\n')
    expect(blocks[0].type).toBe('quote')
    // The marker is stripped from the editable text — the type carries it.
    expect(blocks[0].text).toBe('a quote line')
  })

  it('folds consecutive `>` lines into one quote, blank lines included', () => {
    const text = '> first\n>\n> third\n'
    const { blocks } = parseBlocks(text)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('first\n\nthird')
    expect(roundTrip(text)).toBe(text)
  })

  it('ends a paragraph at a quote instead of swallowing it', () => {
    const { blocks } = parseBlocks('plain text\n> quoted\n')
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'quote'])
  })

  it('round-trips a callout, fold marker and all', () => {
    const text = '> [!warning]- Careful\n> body line\n'
    const { blocks } = parseBlocks(text)
    expect(blocks[0].type).toBe('quote')
    expect(roundTrip(text)).toBe(text)
  })

  it('round-trips a combined fixture with frontmatter', () => {
    // NB: no blank line after the closing --- (the serializer never emits one).
    const text = [
      '---',
      'title: Test',
      '---',
      '# Heading',
      '',
      '- bullet ^anch-1',
      '  continued here',
      '1. one',
      '2. two',
      '',
      '```',
      '3. fake',
      '```',
      '',
      'closing paragraph',
      ''
    ].join('\n')
    expect(roundTrip(text)).toBe(text)
  })
})

// ---------------------------------------------------------------------------
// moveUnit — sibling-subtree moves
// ---------------------------------------------------------------------------

/** Build blocks from a compact outline: "A", "  A1" (2 spaces = 1 level), "A*" = collapsed. */
const outline = (lines: string[]): Block[] =>
  lines.map((l, i) => {
    const level = (l.match(/^ */)?.[0].length ?? 0) / 2
    const collapsed = l.trim().endsWith('*')
    const text = l.trim().replace(/\*$/, '')
    return { id: i + 1, type: 'bullet' as const, text, level, collapsed }
  })

const shape = (blocks: Block[]): string[] =>
  blocks.map((b) => '  '.repeat(b.level) + b.text + (b.collapsed ? '*' : ''))

/** moveUnit on the subtree headed by the block named `text`. */
const moveSub = (blocks: Block[], text: string, dir: -1 | 1): Block[] | null => {
  const i = blocks.findIndex((b) => b.text === text)
  return moveUnit(blocks, i, childrenRange(blocks, i)[1], dir)
}

describe('moveUnit', () => {
  it('carries children when moving up past a plain sibling', () => {
    const next = moveSub(outline(['A', 'B', '  B1']), 'B', -1)
    expect(shape(next!)).toEqual(['B', '  B1', 'A'])
  })

  it('swaps with the previous sibling subtree, never interleaving', () => {
    const next = moveSub(outline(['A', '  A1', 'B', '  B1']), 'B', -1)
    expect(shape(next!)).toEqual(['B', '  B1', 'A', '  A1'])
  })

  it('swaps with the next sibling subtree when moving down', () => {
    const next = moveSub(outline(['A', '  A1', 'B', '  B1']), 'A', 1)
    expect(shape(next!)).toEqual(['B', '  B1', 'A', '  A1'])
  })

  it('jumps a collapsed sibling subtree as one unit', () => {
    const next = moveSub(outline(['A*', '  A1', '  A2', 'B']), 'B', -1)
    expect(shape(next!)).toEqual(['B', 'A*', '  A1', '  A2'])
  })

  it('nested sibling swap keeps both subtrees intact', () => {
    const next = moveSub(outline(['P', '  X', '    X1', '  Y', '    Y1']), 'Y', -1)
    expect(shape(next!)).toEqual(['P', '  Y', '    Y1', '  X', '    X1'])
  })

  it('first child moving up hops out to become the last child of the uncle', () => {
    const next = moveSub(outline(['U', 'P', '  X', '  Y']), 'X', -1)
    expect(shape(next!)).toEqual(['U', '  X', 'P', '  Y'])
  })

  it('expands a collapsed uncle so the hopped block stays visible', () => {
    const next = moveSub(outline(['U*', '  U1', 'P', '  X']), 'X', -1)
    expect(shape(next!)).toEqual(['U', '  U1', '  X', 'P'])
  })

  it('first child of the first parent cannot move up', () => {
    expect(moveSub(outline(['P', '  X', '  Y']), 'X', -1)).toBeNull()
  })

  it('last child moving down hops out to become the first child of the aunt', () => {
    const next = moveSub(outline(['P', '  X', '  Y', 'N', '  N1']), 'Y', 1)
    expect(shape(next!)).toEqual(['P', '  X', 'N', '  Y', '  N1'])
  })

  it('expands a collapsed aunt so the hopped block stays visible', () => {
    const next = moveSub(outline(['P', '  X', 'N*', '  N1']), 'X', 1)
    expect(shape(next!)).toEqual(['P', 'N', '  X', '  N1'])
  })

  it('last child of the last parent cannot move down', () => {
    expect(moveSub(outline(['P', '  X', '  Y']), 'Y', 1)).toBeNull()
  })

  it('top-level blocks stop at the document edges', () => {
    const doc = outline(['A', 'B'])
    expect(moveSub(doc, 'A', -1)).toBeNull()
    expect(moveSub(doc, 'B', 1)).toBeNull()
  })

  it('a top-level bullet hops over an adjacent non-list block', () => {
    const doc: Block[] = [
      { id: 1, type: 'paragraph', text: 'para', level: 0, collapsed: false },
      { id: 2, type: 'bullet', text: 'A', level: 0, collapsed: false },
      { id: 3, type: 'bullet', text: 'A1', level: 1, collapsed: false }
    ]
    const next = moveUnit(doc, 1, 3, -1)
    expect(next!.map((b) => b.text)).toEqual(['A', 'A1', 'para'])
  })

  it('a paragraph moving up hops the whole list above it', () => {
    const doc: Block[] = [
      { id: 1, type: 'bullet', text: 'A', level: 0, collapsed: false },
      { id: 2, type: 'bullet', text: 'A1', level: 1, collapsed: false },
      { id: 3, type: 'paragraph', text: 'para', level: 0, collapsed: false }
    ]
    const next = moveUnit(doc, 2, 3, -1)
    expect(next!.map((b) => b.text)).toEqual(['para', 'A', 'A1'])
  })

  it('a nested bullet cannot float above a non-list block', () => {
    const doc: Block[] = [
      { id: 1, type: 'paragraph', text: 'para', level: 0, collapsed: false },
      { id: 2, type: 'bullet', text: 'X', level: 1, collapsed: false }
    ]
    expect(moveUnit(doc, 1, 2, -1)).toBeNull()
  })
})

describe('code fence round trip (2026-07 audit)', () => {
  it('does not close a ``` fence with ~~~ (and vice versa)', () => {
    const text = '```\ncode line\n~~~\nstill code\n```\n\nafter\n'
    const { blocks } = parseBlocks(text)
    expect(blocks[0].type).toBe('code')
    expect(blocks[0].text).toBe('code line\n~~~\nstill code')
    expect(blocks[1].text).toBe('after')
  })

  it('round-trips a ~~~ fence with its own marker', () => {
    const text = '~~~py\nprint("hi")\n~~~\n'
    expect(roundTrip(text)).toBe(text)
  })

  // The renderer picks the diagram view off `lang`, so the tag has to survive a round trip.
  it('keeps the mermaid tag on a diagram fence', () => {
    const text = '```mermaid\nflowchart LR\n  A --> B\n```\n'
    const { blocks } = parseBlocks(text)
    expect(blocks[0].type).toBe('code')
    expect(blocks[0].lang).toBe('mermaid')
    expect(roundTrip(text)).toBe(text)
  })
})

describe('parseBlocks frontmatter detection (2026-07 audit)', () => {
  it('keeps prose after a leading --- hr in the editor blocks', () => {
    const { blocks, frontmatter } = parseBlocks('---\nScene one prose\n\nmore\n---\nrest\n')
    expect(frontmatter).toBe('')
    const texts = blocks.map((b) => b.text)
    expect(texts.join('\n')).toContain('Scene one prose')
    expect(texts.join('\n')).toContain('rest')
  })

  it('still lifts real frontmatter out of the blocks', () => {
    const { blocks, frontmatter } = parseBlocks('---\ntitle: Hi\ntags:\n- a\n---\n\nbody\n')
    expect(frontmatter).toContain('title: Hi')
    expect(blocks.map((b) => b.text)).toEqual(['body'])
  })
})

describe('parseBlocks — review fixes', () => {
  it('nests 4-space and tab outlines by comparing indents', () => {
    const four = parseBlocks('- a\n    - b\n        - c\n    - d\n').blocks
    expect(four.map((b) => b.level)).toEqual([0, 1, 2, 1])
    const tabs = parseBlocks('- a\n\t- b\n\t\t- c\n\t- d\n').blocks
    expect(tabs.map((b) => b.level)).toEqual([0, 1, 2, 1])
  })

  it('keeps a long fence open past a shorter inner fence, and re-emits it long enough', () => {
    const src = '````md\n```js\nx\n```\n````\n'
    const { blocks, frontmatter } = parseBlocks(src)
    expect(blocks).toHaveLength(1)
    expect(blocks[0].text).toBe('```js\nx\n```')
    expect(serializeBlocks(blocks, frontmatter)).toBe(src)
  })

  it('keeps multi-line display math (with a blank line) as one block', () => {
    const { blocks } = parseBlocks('$$\na\n\nb\n$$\n\nafter\n')
    expect(blocks.map((b) => b.text)).toEqual(['$$\na\n\nb\n$$', 'after'])
  })

  it('does not let an unclosed "$$" swallow the note', () => {
    const { blocks } = parseBlocks('$$5 off today\n\nnext\n')
    expect(blocks.map((b) => b.text)).toEqual(['$$5 off today', 'next'])
  })

  it('does not take a trailing ^2 for a block anchor', () => {
    const { blocks } = parseBlocks('area is x ^2\n\nsee here ^abc123\n')
    expect(blocks[0].text).toBe('area is x ^2')
    expect(blocks[1].anchor).toBe('abc123')
  })

  it('agrees with parseFrontmatter: malformed YAML is body, not hidden metadata', () => {
    const { blocks, frontmatter } = parseBlocks('---\nkey: [oops\n---\n\nbody\n')
    expect(frontmatter).toBe('')
    expect(blocks.map((b) => b.text).join('|')).toContain('body')
  })
})

describe('tables', () => {
  it('splits on real pipes only — not escaped, not in [[link|alias]], not in code', async () => {
    const { parseTable, escapeTableCell } = await import('./blocks')
    const t = parseTable('| a | b | c |\n| :-- | :-: | --: |\n| x \\| y | [[Note|Alias]] | `p|q` |')
    expect(t.align).toEqual(['left', 'center', 'right'])
    expect(t.rows[0]).toEqual(['x | y', '[[Note|Alias]]', '`p|q`'])
    expect(escapeTableCell('x | y')).toBe('x \\| y')
    expect(escapeTableCell('[[Note|Alias]]')).toBe('[[Note|Alias]]')
  })
})
