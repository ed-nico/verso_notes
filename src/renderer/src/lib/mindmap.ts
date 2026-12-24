/**
 * Mind map model: a TREE read off the flat block list, plus the edits a map makes.
 *
 * The map is a view, never a format. `buildMap` derives the tree on every change and
 * every edit below returns a new flat `Block[]`, which goes back to disk through the
 * same `serializeBlocks` the outliner uses — so a note edited as a map is still the
 * plain Markdown it was, and nothing here is stored.
 *
 * Headings nest by level and list items nest under the heading they follow. Markdown
 * therefore fixes one thing a free-form map wouldn't: under a heading, list items come
 * BEFORE sub-headings (a bullet written after `## Sub` belongs to Sub). `moveNode`
 * respects that by placing a branch at the nearest position that keeps every other
 * branch where it was, rather than silently re-parenting its neighbours.
 *
 * Everything else (paragraphs, tables, code, quotes) is `body`: text that belongs to a
 * heading but isn't a branch. It travels with its heading and is never dropped.
 */
import { childrenRange, cloneBlocks, indexOfBlock, isList, makeBlock, type Block } from './blocks'

/** The centre of the map — the note itself. Block ids start at 1, so 0 is free. */
export const ROOT_ID = 0

export interface MapNode {
  id: number
  kind: 'root' | 'heading' | 'item'
  /** First line only; an item's further lines are in `extra`. */
  text: string
  extra: string
  /** undefined = not a task. */
  checked?: boolean
  /** Non-branch blocks belonging to this node (paragraphs, tables, code…). */
  body: Block[]
  children: MapNode[]
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase()

/** A leading `# Heading` repeating the note's name IS the root, not a branch of it. */
export function hasTitleHeading(blocks: Block[], title: string): boolean {
  const b = blocks[0]
  return !!b && b.type === 'heading' && b.level === 1 && sameName(b.text, title)
}

export function buildMap(blocks: Block[], title: string): MapNode {
  const root: MapNode = { id: ROOT_ID, kind: 'root', text: title, extra: '', body: [], children: [] }
  let heads: { level: number; node: MapNode }[] = [{ level: 0, node: root }]
  let items: { level: number; node: MapNode }[] = []
  const titled = hasTitleHeading(blocks, title)
  blocks.forEach((b, i) => {
    if (i === 0 && titled) return
    if (b.type === 'heading') {
      while (heads.length > 1 && heads[heads.length - 1].level >= b.level) heads.pop()
      const node: MapNode = { id: b.id, kind: 'heading', text: b.text, extra: '', body: [], children: [] }
      heads[heads.length - 1].node.children.push(node)
      heads = [...heads, { level: b.level, node }]
      items = []
    } else if (isList(b)) {
      while (items.length && items[items.length - 1].level >= b.level) items.pop()
      const nl = b.text.indexOf('\n')
      const node: MapNode = {
        id: b.id,
        kind: 'item',
        text: nl < 0 ? b.text : b.text.slice(0, nl),
        extra: nl < 0 ? '' : b.text.slice(nl + 1),
        checked: b.type === 'task' ? !!b.checked : undefined,
        body: [],
        children: []
      }
      const parent = items.length ? items[items.length - 1].node : heads[heads.length - 1].node
      parent.children.push(node)
      items.push({ level: b.level, node })
    } else {
      items = []
      if (b.text.trim()) heads[heads.length - 1].node.body.push(b)
    }
  })
  return root
}

export function findNode(root: MapNode, id: number): { node: MapNode; parent: MapNode | null } | null {
  const stack: { node: MapNode; parent: MapNode | null }[] = [{ node: root, parent: null }]
  while (stack.length) {
    const cur = stack.pop()!
    if (cur.node.id === id) return cur
    for (const c of cur.node.children) stack.push({ node: c, parent: cur.node })
  }
  return null
}

export function countNodes(n: MapNode): number {
  return n.children.reduce((sum, c) => sum + countNodes(c), 1)
}

/** True when deleting this branch would also delete prose the map only hints at. */
export function hasHiddenText(n: MapNode): boolean {
  return n.body.length > 0 || !!n.extra.trim() || n.children.some(hasHiddenText)
}

// ---------------------------------------------------------------------------
// Edits
// ---------------------------------------------------------------------------

/** [start, end) of everything under `id`, not counting the node's own block. */
function contentRange(blocks: Block[], title: string, id: number): [number, number] {
  if (id === ROOT_ID) return [hasTitleHeading(blocks, title) ? 1 : 0, blocks.length]
  return childrenRange(blocks, indexOfBlock(blocks, id))
}

/** Where a heading's own list items end: its first sub-heading, or the section's end. */
function listEnd(blocks: Block[], range: [number, number]): number {
  for (let i = range[0]; i < range[1]; i++) if (blocks[i].type === 'heading') return i
  return range[1]
}

const levelOf = (blocks: Block[], id: number): number => blocks[indexOfBlock(blocks, id)]?.level ?? 0

function splice(blocks: Block[], at: number, group: Block[]): Block[] {
  return [...blocks.slice(0, at), ...group, ...blocks.slice(at)]
}

export interface Added {
  blocks: Block[]
  id: number
}

/** A new last child: a bullet, unless the node's children are already sub-headings. */
export function addChild(blocks: Block[], title: string, parentId: number): Added | null {
  const hit = findNode(buildMap(blocks, title), parentId)
  if (!hit) return null
  const { node } = hit
  const range = contentRange(blocks, title, parentId)
  const last = node.children[node.children.length - 1]
  if (last?.kind === 'heading') {
    const nb = makeBlock({ type: 'heading', level: levelOf(blocks, last.id) })
    return { blocks: splice(blocks, range[1], [nb]), id: nb.id }
  }
  const like = last ? blocks[indexOfBlock(blocks, last.id)] : undefined
  const nb = makeBlock({
    type: like?.type === 'task' ? 'task' : 'bullet',
    ordered: like?.ordered,
    level: node.kind === 'item' ? levelOf(blocks, parentId) + 1 : 0
  })
  return { blocks: splice(blocks, node.kind === 'item' ? range[1] : listEnd(blocks, range), [nb]), id: nb.id }
}

/** A new node of the same kind directly after this one's whole branch. */
export function addSibling(blocks: Block[], title: string, id: number): Added | null {
  if (id === ROOT_ID) return addChild(blocks, title, ROOT_ID)
  const i = indexOfBlock(blocks, id)
  if (i < 0) return null
  const { type, level, ordered } = blocks[i]
  const nb = makeBlock({ type, level, ordered })
  return { blocks: splice(blocks, childrenRange(blocks, i)[1], [nb]), id: nb.id }
}

/** Rename a node. Only the first line changes; an item's further lines are kept. */
export function setNodeText(blocks: Block[], id: number, text: string): Block[] {
  const line = text.replace(/\s*\n\s*/g, ' ').trim()
  return blocks.map((b) => {
    if (b.id !== id) return b
    const nl = isList(b) ? b.text.indexOf('\n') : -1
    return { ...b, text: nl < 0 ? line : line + b.text.slice(nl) }
  })
}

/** Remove a whole branch; `focus` is the neighbour to select next. */
export function removeNode(
  blocks: Block[],
  title: string,
  id: number
): { blocks: Block[]; focus: number } | null {
  const hit = findNode(buildMap(blocks, title), id)
  if (!hit?.parent) return null
  const sibs = hit.parent.children
  const at = sibs.indexOf(hit.node)
  const i = indexOfBlock(blocks, id)
  const [, end] = childrenRange(blocks, i)
  return {
    blocks: [...blocks.slice(0, i), ...blocks.slice(end)],
    focus: (sibs[at + 1] ?? sibs[at - 1] ?? hit.parent).id
  }
}

/** Plain → to do → done → plain, the same cycle ⌘↵ runs in the editor. */
export function cycleTask(blocks: Block[], id: number): Block[] | null {
  const b = blocks[indexOfBlock(blocks, id)]
  if (!b || !isList(b)) return null
  const next: Partial<Block> =
    b.type === 'bullet'
      ? { type: 'task', checked: false, ordered: undefined }
      : b.checked
        ? { type: 'bullet', checked: undefined }
        : { checked: true }
  return blocks.map((x) => (x === b ? { ...x, ...next } : x))
}

export function toggleChecked(blocks: Block[], id: number): Block[] {
  return blocks.map((b) => (b.id === id && b.type === 'task' ? { ...b, checked: !b.checked } : b))
}

export type DropWhere = 'child' | 'before' | 'after'
export type MoveResult = { blocks: Block[] } | { error: string }

/** Turn a heading branch into nested bullets starting at `level`. */
function sectionToItems(group: Block[], level: number): Block[] | null {
  const top = buildMap(group, '\u0000').children[0]
  if (!top) return null
  const out: Block[] = []
  const walk = (n: MapNode, depth: number): boolean => {
    if (n.body.length) return false
    const b = group.find((x) => x.id === n.id)!
    out.push(b.type === 'heading' ? { ...b, type: 'bullet', level: depth } : { ...b, level: depth })
    return n.children.every((c) => walk(c, depth + 1))
  }
  return walk(top, level) ? out : null
}

/**
 * Move a branch next to, or inside, another node. Returns null when nothing would
 * change, or an error to show when Markdown can't hold the result.
 */
export function moveNode(
  blocks: Block[],
  title: string,
  id: number,
  targetId: number,
  where: DropWhere
): MoveResult | null {
  const from = indexOfBlock(blocks, id)
  if (from < 0 || id === targetId) return null
  const end = childrenRange(blocks, from)[1]
  const group = cloneBlocks(blocks.slice(from, end))
  if (group.some((b) => b.id === targetId)) return null // into its own branch
  const rest = [...blocks.slice(0, from), ...blocks.slice(end)]

  const hit = findNode(buildMap(rest, title), targetId)
  if (!hit) return null
  const inside = where === 'child' || !hit.parent
  const parent = inside ? hit.node : hit.parent!
  const sib = inside ? null : hit.node
  const besideSib = (s: MapNode): number => {
    const i = indexOfBlock(rest, s.id)
    return where === 'before' ? i : childrenRange(rest, i)[1]
  }
  const range = contentRange(rest, title, parent.id)
  const head = group[0]

  let at: number
  let moved: Block[]
  if (parent.kind === 'item') {
    const level = levelOf(rest, parent.id) + 1
    at = sib ? besideSib(sib) : range[1]
    if (head.type === 'heading') {
      const items = sectionToItems(group, level)
      if (!items) return { error: 'That branch has paragraphs in it, so it can’t go inside a bullet.' }
      moved = items
    } else moved = group.map((b) => ({ ...b, level: b.level - head.level + level }))
  } else if (isList(head)) {
    // Beside a sub-heading there is no room for a bullet: it would join that
    // heading's section. The nearest true position is the end of the parent's own list.
    at = sib?.kind === 'item' ? besideSib(sib) : listEnd(rest, range)
    moved = group.map((b) => ({ ...b, level: b.level - head.level }))
  } else {
    const heads = parent.children.filter((c) => c.kind === 'heading')
    // Later siblings may only be as deep or shallower, so match the neighbour we join.
    const like = sib ? (sib.kind === 'heading' ? sib : heads[0]) : heads[heads.length - 1]
    const level = like
      ? levelOf(rest, like.id)
      : parent.kind === 'root'
        ? 2
        : levelOf(rest, parent.id) + 1
    at = sib ? (sib.kind === 'heading' ? besideSib(sib) : listEnd(rest, range)) : range[1]
    const shift = level - head.level
    if (group.some((b) => b.type === 'heading' && b.level + shift > 6)) {
      return { error: 'Markdown only goes six heading levels deep, so that branch won’t fit there.' }
    }
    moved = group.map((b) => (b.type === 'heading' ? { ...b, level: b.level + shift } : b))
  }

  const next = splice(rest, at, moved)
  const same = next.every((b, i) => b.id === blocks[i].id && b.level === blocks[i].level && b.type === blocks[i].type)
  return same ? null : { blocks: next }
}

/** Swap a branch with its previous/next sibling of the same kind. */
export function reorderNode(blocks: Block[], title: string, id: number, dir: -1 | 1): MoveResult | null {
  const hit = findNode(buildMap(blocks, title), id)
  if (!hit?.parent) return null
  const sib = hit.parent.children[hit.parent.children.indexOf(hit.node) + dir]
  if (!sib || sib.kind !== hit.node.kind) return null
  return moveNode(blocks, title, id, sib.id, dir < 0 ? 'before' : 'after')
}

/**
 * Give re-parsed blocks the ids of the blocks they replace, matching equal lines in
 * order. Without this an edit arriving from another app or device would unfold every
 * branch and lose the selection, because parsing mints fresh ids.
 */
export function carryIds(old: Block[], next: Block[]): Block[] {
  const key = (b: Block): string => `${b.type}\n${b.text}`
  const pool = new Map<string, number[]>()
  for (const b of old) {
    const k = key(b)
    const ids = pool.get(k)
    if (ids) ids.push(b.id)
    else pool.set(k, [b.id])
  }
  return next.map((b) => {
    const id = pool.get(key(b))?.shift()
    return id === undefined ? b : { ...b, id }
  })
}

// ---------------------------------------------------------------------------
// Folding + layout
// ---------------------------------------------------------------------------

/** What to fold on opening a big note: the deepest level that still fits `max` nodes. */
export function initialFolds(root: MapNode, max = 120): Set<number> {
  const folds = new Set<number>()
  if (countNodes(root) <= max) return folds
  let level = [root]
  let shown = 1
  for (;;) {
    const next = level.flatMap((n) => n.children)
    if (!next.length) break
    // Always show the first ring, however wide: a root on its own is no map at all.
    if (level[0] !== root && shown + next.length > max) break
    shown += next.length
    level = next
  }
  for (const n of level) if (n.children.length) folds.add(n.id)
  return folds
}

export type Side = 1 | -1
export interface Size {
  w: number
  h: number
}
export interface Placed extends Size {
  id: number
  x: number
  y: number
  side: Side
  depth: number
  /** Index of the top-level branch this belongs to; the root is -1. */
  branch: number
  parent: number | null
}

const GAP_X = 46
const GAP_Y = 8
/** Extra air between the main branches, so each reads as one group. */
const GAP_BRANCH = 22

/**
 * Which side of the root each main branch hangs on. Decided once and remembered in
 * `prev`: re-balancing after every edit would make branches jump across the map while
 * you type. A new branch joins the side of the one before it.
 */
export function assignSides(root: MapNode, balanced: boolean, prev: Map<number, Side>): Map<number, Side> {
  const out = new Map<number, Side>()
  const kids = root.children
  if (!balanced) {
    for (const c of kids) out.set(c.id, 1)
    return out
  }
  if (!kids.some((c) => prev.has(c.id))) {
    const total = kids.reduce((s, c) => s + countNodes(c), 0)
    let seen = 0
    kids.forEach((c, i) => {
      out.set(c.id, i === 0 || seen < total / 2 ? 1 : -1)
      seen += countNodes(c)
    })
    return out
  }
  let last: Side = 1
  for (const c of kids) {
    last = prev.get(c.id) ?? last
    out.set(c.id, last)
  }
  return out
}

/** Positions in world units, with the root centred on (0, 0) so edits never move it. */
export function layoutMap(
  root: MapNode,
  sizes: Map<number, Size>,
  folded: Set<number>,
  sides: Map<number, Side>
): Map<number, Placed> {
  const out = new Map<number, Placed>()
  const sizeOf = (n: MapNode): Size => sizes.get(n.id) ?? { w: 80, h: 28 }
  const kidsOf = (n: MapNode): MapNode[] => (folded.has(n.id) ? [] : n.children)

  const heights = new Map<number, number>()
  const stackHeight = (kids: MapNode[], gap: number): number =>
    kids.reduce((s, c) => s + heights.get(c.id)!, 0) + gap * Math.max(0, kids.length - 1)
  const measure = (n: MapNode): void => {
    const kids = kidsOf(n)
    kids.forEach(measure)
    heights.set(n.id, Math.max(sizeOf(n).h, stackHeight(kids, GAP_Y)))
  }
  root.children.forEach(measure)

  /** `edge` is the x the node starts from on its inner side; `mid` its centre line. */
  const place = (n: MapNode, edge: number, mid: number, side: Side, depth: number, branch: number, parent: number): void => {
    const { w, h } = sizeOf(n)
    out.set(n.id, { id: n.id, x: side > 0 ? edge : edge - w, y: mid - h / 2, w, h, side, depth, branch, parent })
    const kids = kidsOf(n)
    let y = mid - stackHeight(kids, GAP_Y) / 2
    for (const c of kids) {
      const ch = heights.get(c.id)!
      place(c, edge + side * (w + GAP_X), y + ch / 2, side, depth + 1, branch, n.id)
      y += ch + GAP_Y
    }
  }

  const { w, h } = sizeOf(root)
  out.set(ROOT_ID, { id: ROOT_ID, x: -w / 2, y: -h / 2, w, h, side: 1, depth: 0, branch: -1, parent: null })
  for (const side of [1, -1] as const) {
    const kids = kidsOf(root).filter((c) => (sides.get(c.id) ?? 1) === side)
    let y = -stackHeight(kids, GAP_BRANCH) / 2
    for (const c of kids) {
      const ch = heights.get(c.id)!
      place(c, side * (w / 2 + GAP_X + 10), y + ch / 2, side, 1, root.children.indexOf(c), ROOT_ID)
      y += ch + GAP_BRANCH
    }
  }
  return out
}

export type Arrow = 'left' | 'right' | 'up' | 'down'

/** Arrow keys follow what's on screen: outward to a child, inward to the parent. */
export function neighbour(placed: Map<number, Placed>, id: number, dir: Arrow): number | null {
  const cur = placed.get(id)
  if (!cur) return ROOT_ID
  const all = [...placed.values()]
  const mid = (p: Placed): number => p.y + p.h / 2
  const closest = (list: Placed[]): number | null =>
    list.length
      ? list.reduce((a, b) => (Math.abs(mid(b) - mid(cur)) < Math.abs(mid(a) - mid(cur)) ? b : a)).id
      : null
  if (dir === 'left' || dir === 'right') {
    const want: Side = dir === 'right' ? 1 : -1
    if (cur.id !== ROOT_ID && cur.side !== want) return cur.parent
    return closest(all.filter((p) => p.parent === id && p.side === want))
  }
  if (cur.id === ROOT_ID) return null
  return closest(
    all.filter(
      (p) => p.side === cur.side && p.depth === cur.depth && (dir === 'up' ? mid(p) < mid(cur) : mid(p) > mid(cur))
    )
  )
}
