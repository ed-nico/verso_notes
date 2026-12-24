import { describe, it, expect } from 'vitest'
import { parseBlocks, serializeBlocks, type Block } from './blocks'
import {
  addChild,
  addSibling,
  assignSides,
  buildMap,
  carryIds,
  countNodes,
  cycleTask,
  initialFolds,
  layoutMap,
  moveNode,
  neighbour,
  removeNode,
  reorderNode,
  ROOT_ID,
  setNodeText,
  type DropWhere,
  type MapNode,
  type MoveResult
} from './mindmap'

const parse = (md: string): Block[] => parseBlocks(md).blocks
const md = (b: Block[]): string => serializeBlocks(b)
const idOf = (b: Block[], text: string): number =>
  text === 'ROOT' ? ROOT_ID : b.find((x) => x.text.split('\n')[0] === text)!.id
/** `A(b,c)` shorthand for a tree. */
const shape = (n: MapNode): string => n.text + (n.children.length ? `(${n.children.map(shape).join(',')})` : '')
const tree = (b: Block[]): string => shape(buildMap(b, 'Note'))
const move = (src: string, id: string, target: string, where: DropWhere): MoveResult | null => {
  const b = parse(src)
  return moveNode(b, 'Note', idOf(b, id), idOf(b, target), where)
}
const moved = (r: MoveResult | null): Block[] => {
  if (!r || 'error' in r) throw new Error(`expected a move, got ${JSON.stringify(r)}`)
  return r.blocks
}

const DOC = `intro

# A

para under A

- a1
  - a1x
- a2

## A-sub

- s1

# B

- b1
`

describe('buildMap', () => {
  it('nests headings by level and items under their heading', () => {
    expect(tree(parse(DOC))).toBe('Note(A(a1(a1x),a2,A-sub(s1)),B(b1))')
  })

  it('keeps prose as body text rather than as branches', () => {
    const root = buildMap(parse(DOC), 'Note')
    expect(root.body.map((b) => b.text)).toEqual(['intro'])
    expect(root.children[0].body.map((b) => b.text)).toEqual(['para under A'])
  })

  it('uses a leading heading that repeats the title as the root', () => {
    expect(tree(parse('# note\n\n## X\n\n- x1\n\n# Y\n'))).toBe('Note(X(x1),Y)')
  })

  it('copes with skipped heading levels and an empty note', () => {
    expect(tree(parse('## P\n\n#### Q\n\n### R\n'))).toBe('Note(P(Q,R))')
    expect(tree(parse(''))).toBe('Note')
  })
})

describe('adding', () => {
  it('adds a bullet before any sub-heading, so it stays the parent’s', () => {
    const b = parse('# A\n\n- a1\n')
    const r = addChild(b, 'Note', idOf(b, 'A'))!
    expect(tree(setNodeText(r.blocks, r.id, 'new'))).toBe('Note(A(a1,new))')
  })

  it('adds a sub-heading when the children already are', () => {
    const b = parse(DOC)
    const r = addChild(b, 'Note', idOf(b, 'A'))!
    const next = setNodeText(r.blocks, r.id, 'new')
    expect(tree(next)).toBe('Note(A(a1(a1x),a2,A-sub(s1),new),B(b1))')
    expect(md(next)).toContain('## new')
  })

  it('adds a sibling after the whole branch, as the same kind', () => {
    const b = parse('- [x] done\n  - kid\n- [ ] later\n')
    const r = addSibling(b, 'Note', idOf(b, 'done'))!
    expect(md(setNodeText(r.blocks, r.id, 'new'))).toBe('- [x] done\n  - kid\n- [ ] new\n- [ ] later\n')
  })

  it('starts a map from an empty note', () => {
    const r = addSibling([], 'Note', ROOT_ID)!
    expect(md(setNodeText(r.blocks, r.id, 'first'))).toBe('- first\n')
  })
})

describe('editing and removing', () => {
  it('keeps an item’s further lines and flattens typed newlines', () => {
    const b = parse('- one\n  more\n')
    expect(md(setNodeText(b, idOf(b, 'one'), 'two\nwords'))).toBe('- two words\n  more\n')
  })

  it('removes the branch with its text and picks a neighbour', () => {
    const b = parse(DOC)
    const r = removeNode(b, 'Note', idOf(b, 'A'))!
    expect(tree(r.blocks)).toBe('Note(B(b1))')
    expect(r.focus).toBe(idOf(b, 'B'))
    expect(removeNode(b, 'Note', ROOT_ID)).toBeNull()
  })

  it('cycles plain → to do → done → plain', () => {
    const b = parse('- x\n')
    const id = b[0].id
    const one = cycleTask(b, id)!
    const two = cycleTask(one, id)!
    expect([md(one), md(two), md(cycleTask(two, id)!)]).toEqual(['- [ ] x\n', '- [x] x\n', '- x\n'])
  })
})

describe('moveNode', () => {
  it('re-parents an item with its children', () => {
    expect(tree(moved(move(DOC, 'a1', 'b1', 'child')))).toBe('Note(A(a2,A-sub(s1)),B(b1(a1(a1x))))')
  })

  it('shifts heading levels when a section moves deeper or shallower', () => {
    const deep = moved(move(DOC, 'A', 'B', 'child'))
    expect(tree(deep)).toBe('Note(B(b1,A(a1(a1x),a2,A-sub(s1))))')
    expect(md(deep)).toContain('## A\n')
    expect(md(deep)).toContain('### A-sub')
    const up = moved(move(DOC, 'A-sub', 'B', 'after'))
    expect(tree(up)).toBe('Note(A(a1(a1x),a2),B(b1),A-sub(s1))')
    expect(md(up)).toContain('\n# A-sub')
  })

  it('takes a heading’s paragraphs along with it', () => {
    const out = md(moved(move(DOC, 'A', 'B', 'after')))
    expect(out.indexOf('para under A')).toBeGreaterThan(out.indexOf('# A\n'))
    expect(out.indexOf('# A\n')).toBeGreaterThan(out.indexOf('# B'))
  })

  it('never lets a bullet dropped beside a heading join that heading', () => {
    expect(tree(moved(move(DOC, 'b1', 'A-sub', 'after')))).toBe('Note(A(a1(a1x),a2,b1,A-sub(s1)),B)')
  })

  it('never lets a heading dropped beside a bullet swallow the bullets after it', () => {
    expect(tree(moved(move(DOC, 'B', 'a1', 'before')))).toBe('Note(A(a1(a1x),a2,B(b1),A-sub(s1)))')
  })

  it('turns a heading branch into bullets inside a bullet', () => {
    const out = moved(move(DOC, 'B', 'a2', 'child'))
    expect(tree(out)).toBe('Note(A(a1(a1x),a2(B(b1)),A-sub(s1)))')
    expect(md(out)).toContain('- a2\n  - B\n    - b1')
  })

  it('refuses what Markdown cannot hold, and ignores no-ops', () => {
    expect(move(DOC, 'A', 'b1', 'child')).toHaveProperty('error')
    expect(move('###### deep\n\n# X\n\n## Y\n', 'X', 'deep', 'child')).toHaveProperty('error')
    expect(move(DOC, 'a1', 'a1x', 'child')).toBeNull()
    expect(move(DOC, 'a2', 'a1', 'after')).toBeNull()
  })

  it('reorders among siblings and stops at the ends', () => {
    const b = parse(DOC)
    expect(tree(moved(reorderNode(b, 'Note', idOf(b, 'a2'), -1)))).toContain('A(a2,a1(a1x)')
    expect(reorderNode(b, 'Note', idOf(b, 'a1'), -1)).toBeNull()
    expect(reorderNode(b, 'Note', idOf(b, 'a2'), 1)).toBeNull() // next is a heading
  })

  // The invariant that matters: whatever you drag wherever, no line is lost, nobody
  // else's branch changes, and the file reads back as the very map you were looking at.
  it('survives every possible drag in a mixed note', () => {
    const src = DOC + '\n```\ncode\n```\n\n## B-sub\n\n1. n1\n2. n2\n   - n2x\n\n### B-deep\n\ntext\n\n- [ ] t1\n'
    const base = parse(src)
    const ids = [ROOT_ID, ...base.filter((b) => b.type !== 'paragraph' && b.type !== 'code').map((b) => b.id)]
    const parentOf = (b: Block[]): Map<number, number> => {
      const out = new Map<number, number>()
      const walk = (n: MapNode): void => n.children.forEach((c) => (out.set(c.id, n.id), walk(c)))
      walk(buildMap(b, 'Note'))
      return out
    }
    const before = parentOf(base)
    let moves = 0
    for (const id of ids)
      for (const target of ids)
        for (const where of ['child', 'before', 'after'] as const) {
          const r = moveNode(base, 'Note', id, target, where)
          if (!r || 'error' in r) continue
          moves++
          const at = `${id} ${where} ${target}`
          expect(r.blocks.map((b) => b.text).sort(), at).toEqual(base.map((b) => b.text).sort())
          for (const [k, p] of parentOf(r.blocks)) if (k !== id) expect(p, `${at}: ${k}`).toBe(before.get(k))
          expect(tree(parse(md(r.blocks))), at).toBe(tree(r.blocks))
        }
    expect(moves).toBeGreaterThan(100)
  })
})

describe('carryIds', () => {
  it('keeps ids for unchanged lines and matches repeats in order', () => {
    const old = parse('- a\n- same\n- same\n')
    const next = carryIds(old, parse('- a\n- new\n- same\n- same\n'))
    expect([next[0].id, next[2].id, next[3].id]).toEqual(old.map((b) => b.id))
    expect(new Set(next.map((b) => b.id)).size).toBe(4)
  })
})

describe('layout', () => {
  const build = (src: string, balanced: boolean): ReturnType<typeof layoutMap> => {
    const root = buildMap(parse(src), 'Note')
    return layoutMap(root, new Map(), new Set(), assignSides(root, balanced, new Map()))
  }

  it('never overlaps two nodes, on one side or both', () => {
    for (const balanced of [true, false]) {
      const all = [...build(DOC, balanced).values()]
      expect(all.length).toBe(9)
      for (const a of all)
        for (const b of all)
          if (a !== b)
            expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true)
    }
  })

  it('keeps branches on their side as the map grows', () => {
    const b = parse('- a\n- b\n- c\n- d\n')
    const first = assignSides(buildMap(b, 'Note'), true, new Map())
    expect([...first.values()]).toEqual([1, 1, -1, -1])
    const r = addSibling(b, 'Note', idOf(b, 'a'))!
    const second = assignSides(buildMap(r.blocks, 'Note'), true, first)
    expect(second.get(r.id)).toBe(1)
    expect(second.get(idOf(b, 'c'))).toBe(-1)
  })

  it('moves with the arrows the way the map looks', () => {
    const b = parse(DOC)
    const root = buildMap(b, 'Note')
    const placed = layoutMap(root, new Map(), new Set(), assignSides(root, true, new Map()))
    expect(neighbour(placed, ROOT_ID, 'left')).toBe(idOf(b, 'B'))
    expect(neighbour(placed, idOf(b, 'B'), 'right')).toBe(ROOT_ID)
    expect(neighbour(placed, idOf(b, 'a1'), 'down')).toBe(idOf(b, 'a2'))
  })

  it('folds a big note to something readable, but always shows the first ring', () => {
    const big = parse(Array.from({ length: 200 }, (_, i) => `- p${i}\n  - c${i}`).join('\n'))
    const root = buildMap(big, 'Note')
    expect(countNodes(root)).toBe(401)
    expect(initialFolds(root).size).toBe(200)
    expect(initialFolds(buildMap(parse(DOC), 'Note')).size).toBe(0)
  })
})
