/**
 * Block model (flat, Word-style outline). The document is an ordered, flat list
 * of typed blocks. List items carry an indent `level` (0, 1, 2…) — there is no
 * tree, so indenting/outdenting only changes a line's level in place and never
 * moves it. Serializes to clean Markdown (nested bullets via indentation).
 */
import { frontmatterSpan } from './frontmatter'


type BlockType = 'paragraph' | 'heading' | 'bullet' | 'task' | 'code' | 'quote' | 'table'

export interface Block {
  id: number
  type: BlockType
  /** Content without the structural marker. For code/table: the raw body. */
  text: string
  /** Heading level (1–6) for headings; indent depth for list items; 0 otherwise. */
  level: number
  checked?: boolean
  ordered?: boolean
  /** Original ordered-list number (e.g. the 3 in `3. item`), re-emitted on save. */
  ordinal?: number
  lang?: string
  /** Fence marker character for code blocks (` or ~), so `~~~` fences round-trip. */
  fence?: '`' | '~'
  /** Fence length when longer than 3 (a ```` fence that shows ``` inside it). */
  fenceLen?: number
  /** Obsidian-style `^block-anchor` id, kept out of the editable text but re-appended on save. */
  anchor?: string
  collapsed: boolean
}

let counter = 1
function nextId(): number {
  return counter++
}

/** An Obsidian-style `^anchor` marker — hidden from the editable text, preserved on save. */
// At least one LETTER: a bare `^2` ends maths (`x ^2`), not an anchor id.
const ANCHOR_RE = /\s\^([A-Za-z0-9-]*[A-Za-z][A-Za-z0-9-]*)\s*$/

/**
 * A row's highlight colour, carried on the line itself as `%%color:green%%`.
 *
 * Handled exactly like `^anchor`: stripped out of the editable text on parse, put
 * back on save. It lives in the LINE rather than in a frontmatter map keyed by
 * block position because position is not an identity — inserting a paragraph above
 * would silently repaint every colour below it, and an edit made in another app
 * would drift the whole map. `%%…%%` is Obsidian's comment syntax, so the marker
 * stays invisible there too instead of leaking into the prose.
 */
/** Legacy row-highlight marker. The feature is gone; the pattern stays so a note
 *  written by an older build never shows `%%color:green%%` as literal text. It is
 *  stripped on parse and not written back, so the residue clears as notes are edited. */
const COLOR_RE = /\s*%%color:[a-z]+%%\s*$/

export function makeBlock(partial: Partial<Block> = {}): Block {
  return { id: nextId(), type: 'paragraph', text: '', level: 0, collapsed: false, ...partial }
}

export const isList = (b: Block): boolean => b.type === 'bullet' || b.type === 'task'

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const HEADING_RE = /^(#{1,6})\s+(.*)$/
/** An opening fence: up to 3 spaces, then 3+ backticks or tildes, then the info string. */
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
/** A `$$` display-math block opener: the line starts with `$$`. */
const MATH_OPEN_RE = /^\s*\$\$/
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/
const TASK_RE = /^\[([ xX])\](?:\s+(.*))?$/
/** A blockquote line: `> text`, or a bare `>` for a blank line inside the quote. */
const QUOTE_RE = /^\s{0,3}>(?: ?(.*))?$/

interface ParsedDoc {
  blocks: Block[]
  frontmatter: string
}

/** The line closing the `$$` block that opens at `start` (itself, when one line
 *  holds both delimiters), or -1 when nothing closes it within 200 lines. */
function displayMathEnd(lines: string[], start: number): number {
  const first = lines[start].trim()
  if (first.length > 4 && first.endsWith('$$')) return start
  for (let j = start + 1; j < Math.min(lines.length, start + 200); j++) {
    if (lines[j].trimEnd().endsWith('$$')) return j
  }
  return -1
}

/** Visual column width of leading whitespace (tabs stop every 4). */
function indentCols(indent: string): number {
  let c = 0
  for (const ch of indent) c = ch === '\t' ? c + 4 - (c % 4) : c + 1
  return c
}

export function parseBlocks(text: string): ParsedDoc {
  const lines = text.split('\n')

  // Same rule as parseFrontmatter (a YAML mapping between `---` fences), so the
  // editor never hides as metadata what the index and Properties panel read as body.
  const span = frontmatterSpan(text)
  const frontmatter = span?.raw ?? ''
  let i = span?.bodyLine ?? 0

  const blocks: Block[] = []
  // Indent columns of the open list levels. Nesting is decided by COMPARING
  // indents, not dividing them by 2: a 4-space (or tab) outline used to read its
  // second sibling at level 2 under a level-1 item, and every save re-nested it.
  let listStack: number[] = []
  const push = (b: Block): void => {
    blocks.push(b)
    if (!isList(b)) listStack = []
  }

  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      i++
      continue
    }

    // Soft continuation of a list item (indented non-bullet line).
    const last = blocks[blocks.length - 1]
    if (
      last &&
      isList(last) &&
      indentCols(line.match(/^\s*/)![0]) > (listStack[listStack.length - 1] ?? 0) &&
      !line.match(HEADING_RE) &&
      !line.replace(/^\s+/, '').match(LIST_RE) &&
      !line.match(FENCE_RE)
    ) {
      // Keep indentation beyond the item's own hanging indent (level+1 units),
      // so extra-indented continuation lines round-trip unchanged.
      const hang = '  '.repeat(last.level + 1)
      last.text += '\n' + (line.startsWith(hang) ? line.slice(hang.length).trimEnd() : line.trim())
      i++
      continue
    }

    const fence = line.match(FENCE_RE)
    if (fence) {
      const marker = fence[1][0] as '`' | '~'
      const len = fence[1].length
      const body: string[] = []
      i++
      // The closing fence: SAME marker character, at least as long, nothing after.
      // So a ```` fence can show a ``` example, and ~~~ inside ``` stays content.
      const closes = (l: string): boolean => {
        const m = l.match(/^ {0,3}(`{3,}|~{3,})\s*$/)
        return !!m && m[1][0] === marker && m[1].length >= len
      }
      while (i < lines.length && !closes(lines[i])) {
        body.push(lines[i])
        i++
      }
      i++
      push(
        makeBlock({
          type: 'code',
          text: body.join('\n'),
          lang: fence[2].trim(),
          fence: marker,
          ...(len > 3 ? { fenceLen: len } : {})
        })
      )
      continue
    }

    // `$$` display math spanning lines (blank ones included) stays ONE block, so
    // a blank line inside an aligned environment can't split it into two halves.
    // Only when it really closes (within a sane distance): "$$5 off" opening a
    // paragraph must not swallow the rest of the note.
    const mathEnd = MATH_OPEN_RE.test(line) ? displayMathEnd(lines, i) : -1
    if (mathEnd !== -1) {
      push(makeBlock({ type: 'paragraph', text: lines.slice(i, mathEnd + 1).join('\n') }))
      i = mathEnd + 1
      continue
    }

    const heading = line.match(HEADING_RE)
    if (heading) {
      push(makeBlock({ type: 'heading', level: heading[1].length, text: heading[2] }))
      i++
      continue
    }

    if (line.trim().startsWith('|')) {
      const rows: string[] = [line.trim()]
      i++
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(lines[i].trim())
        i++
      }
      push(makeBlock({ type: 'table', text: rows.join('\n') }))
      continue
    }

    // Blockquote: consecutive `>` lines fold into ONE block whose text is the
    // quote content with the markers stripped. Callouts (`> [!note] Title`) are
    // just a quote whose first line matches — see lib/callouts.ts. Keeping the
    // whole thing in `text` is what makes the round trip free: nothing about a
    // callout lives on the Block, so nothing can be dropped on save.
    const quote = line.match(QUOTE_RE)
    if (quote) {
      const body: string[] = [quote[1] ?? '']
      i++
      while (i < lines.length) {
        const q = lines[i].match(QUOTE_RE)
        if (!q) break
        body.push(q[1] ?? '')
        i++
      }
      push(makeBlock({ type: 'quote', text: body.join('\n') }))
      continue
    }

    const list = line.match(LIST_RE)
    if (list) {
      const col = indentCols(list[1])
      while (listStack.length && listStack[listStack.length - 1] > col) listStack.pop()
      if (!listStack.length || listStack[listStack.length - 1] < col) listStack.push(col)
      const level = listStack.length - 1
      const ordered = /\d/.test(list[2])
      const ordinal = ordered ? parseInt(list[2], 10) : undefined
      const task = list[3].match(TASK_RE)
      if (task) push(makeBlock({ type: 'task', level, checked: task[1].toLowerCase() === 'x', text: task[2] ?? '' }))
      else push(makeBlock({ type: 'bullet', level, ordered, ordinal, text: list[3] }))
      i++
      continue
    }

    // Paragraph: accumulate consecutive plain lines.
    const para: string[] = [line]
    i++
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].match(HEADING_RE) &&
      !lines[i].match(LIST_RE) &&
      !lines[i].match(FENCE_RE) &&
      !(MATH_OPEN_RE.test(lines[i]) && displayMathEnd(lines, i) !== -1) &&
      !lines[i].match(QUOTE_RE) &&
      !lines[i].trim().startsWith('|')
    ) {
      para.push(lines[i])
      i++
    }
    push(makeBlock({ type: 'paragraph', text: para.join('\n') }))
  }

  // Lift trailing `^anchor` markers out of the editable text so they never show,
  // but remember them on the block — serialization re-appends them.
  for (const b of blocks) {
    if (b.type === 'code' || b.type === 'table') continue
    const m = b.text.match(ANCHOR_RE)
    if (m) {
      b.anchor = m[1]
      b.text = b.text.replace(ANCHOR_RE, '')
    }
    // After the anchor: the legacy colour marker was written INSIDE it
    // (`text %%color:x%% ^id`), so by now it sits at the end of the line again.
    b.text = b.text.replace(COLOR_RE, '')
  }

  return { blocks, frontmatter }
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function serializeBlock(b: Block, ordinal?: number): string {
  // A preserved `^anchor` goes back at the very end of the block's markdown.
  const tail = b.anchor && b.type !== 'code' && b.type !== 'table' ? ` ^${b.anchor}` : ''
  switch (b.type) {
    case 'heading':
      return `${'#'.repeat(b.level || 1)} ${b.text}${tail}`
    case 'code': {
      // Longer than any fence run inside, or the body would close the block early.
      let n = Math.max(3, b.fenceLen ?? 3)
      const ch = b.fence ?? '`'
      for (const m of b.text.matchAll(ch === '`' ? /^ {0,3}(`{3,})/gm : /^ {0,3}(~{3,})/gm))
        n = Math.max(n, m[1].length + 1)
      const f = ch.repeat(n)
      return `${f}${b.lang ?? ''}\n${b.text}\n${f}`
    }
    case 'table':
      return b.text
    case 'quote':
      // A bare `>` for blank lines, so an empty line inside a quote doesn't end it.
      return b.text
        .split('\n')
        .map((l) => (l === '' ? '>' : `> ${l}`))
        .join('\n') + tail
    case 'bullet':
    case 'task': {
      const pad = '  '.repeat(b.level)
      const marker =
        b.type === 'task' ? `- [${b.checked ? 'x' : ' '}] ` : b.ordered ? `${ordinal ?? b.ordinal ?? 1}. ` : '- '
      const [first, ...rest] = b.text.split('\n')
      return [`${pad}${marker}${first}`, ...rest.map((l) => `${pad}  ${l}`)].join('\n') + tail
    }
    default:
      return b.text + tail
  }
}

/**
 * Sequential numbers for ordered-list items (id → number), counting consecutive
 * ordered siblings per level — the same numbering the editor DISPLAYS, so what's
 * written to disk can't diverge from what the user sees after splits/moves.
 */
export function orderedNumbers(blocks: Block[]): Map<number, number> {
  const out = new Map<number, number>()
  const counters: number[] = []
  for (const b of blocks) {
    if (!isList(b)) {
      counters.length = 0
      continue
    }
    counters.length = b.level + 1
    if (b.type === 'bullet' && b.ordered) {
      counters[b.level] = (counters[b.level] ?? 0) + 1
      out.set(b.id, counters[b.level])
    } else {
      counters[b.level] = 0 // an unordered/task sibling restarts numbering
    }
  }
  return out
}

export function serializeBlocks(blocks: Block[], frontmatter = ''): string {
  const nums = orderedNumbers(blocks)
  let body = ''
  for (let i = 0; i < blocks.length; i++) {
    if (i > 0) body += isList(blocks[i - 1]) && isList(blocks[i]) ? '\n' : '\n\n'
    body += serializeBlock(blocks[i], nums.get(blocks[i].id))
  }
  return frontmatter ? `${frontmatter}${body}\n` : `${body}\n`
}

// ---------------------------------------------------------------------------
// Flat helpers
// ---------------------------------------------------------------------------

export function cloneBlocks(blocks: Block[]): Block[] {
  return blocks.map((b) => ({ ...b }))
}

export function indexOfBlock(blocks: Block[], id: number): number {
  return blocks.findIndex((b) => b.id === id)
}

/** [start, end) range of blocks that belong to the block at `i` (its foldable section). */
export function childrenRange(blocks: Block[], i: number): [number, number] {
  const b = blocks[i]
  if (!b) return [i + 1, i + 1]
  let j = i + 1
  if (b.type === 'heading') {
    while (j < blocks.length && !(blocks[j].type === 'heading' && blocks[j].level <= b.level)) j++
  } else if (isList(b)) {
    while (j < blocks.length && isList(blocks[j]) && blocks[j].level > b.level) j++
  }
  return [i + 1, j]
}

/** True when block `i` has at least one child. O(1): only the NEXT block decides
 *  it (childrenRange scans forward and stops at the first non-child), whereas the
 *  full range under a heading is the rest of the section — per row, per render. */
export function foldableAt(blocks: Block[], i: number): boolean {
  const b = blocks[i]
  const n = blocks[i + 1]
  if (!b || !n) return false
  if (b.type === 'heading') return !(n.type === 'heading' && n.level <= b.level)
  return isList(b) && isList(n) && n.level > b.level
}

/**
 * Move blocks[start,end) (a subtree or selected range) one *sibling unit* up/down.
 * The group swaps places with the whole adjacent sibling subtree — it can never land
 * inside a neighbour's children. At the first/last sibling position it "nudges" out
 * (Workflowy-style): up → last child of the parent's previous sibling, down → first
 * child of the parent's next sibling, auto-expanding that target so the group stays
 * visible. Returns the reordered list, or null when there is nowhere to go.
 */
export function moveUnit(blocks: Block[], start: number, end: number, dir: -1 | 1): Block[] | null {
  const head = blocks[start]
  if (!head || end <= start || end > blocks.length) return null
  const L = head.level
  let insertAt: number
  let expandId: number | null = null

  if (dir < 0) {
    let p = start - 1
    if (p < 0) return null
    if (isList(head)) {
      while (p >= 0 && isList(blocks[p]) && blocks[p].level > L) p--
      if (p < 0) return null
      const pb = blocks[p]
      if (isList(pb) && pb.level === L) {
        insertAt = p // swap with the previous sibling's whole subtree
      } else if (isList(pb) && pb.level === L - 1) {
        // First child: hop above the parent iff the parent has a previous sibling
        // (the group becomes that sibling's last child, keeping its level).
        let u = p - 1
        while (u >= 0 && isList(blocks[u]) && blocks[u].level > L - 1) u--
        if (u < 0 || !isList(blocks[u]) || blocks[u].level !== L - 1) return null
        insertAt = p
        if (blocks[u].collapsed) expandId = blocks[u].id
      } else if (!isList(pb) && L === 0) {
        insertAt = p // hop a single non-list block
      } else return null
    } else if (isList(blocks[p])) {
      // Non-list block moving above a list: hop the whole containing top-level subtree.
      while (p >= 1 && isList(blocks[p - 1]) && blocks[p].level > 0) p--
      insertAt = p
    } else {
      insertAt = p
    }
  } else {
    const q = end
    if (q >= blocks.length) return null
    const nb = blocks[q]
    if (isList(head)) {
      if (isList(nb) && nb.level === L) {
        insertAt = childrenRange(blocks, q)[1] // land after the next sibling's subtree
      } else if (isList(nb) && nb.level === L - 1) {
        // Last child: hop below the parent — become the next sibling's first child.
        insertAt = q + 1
        if (nb.collapsed) expandId = nb.id
      } else if (!isList(nb) && L === 0) {
        insertAt = q + 1
      } else return null
    } else {
      insertAt = isList(nb) ? childrenRange(blocks, q)[1] : q + 1
    }
  }

  const next = cloneBlocks(blocks)
  const group = next.splice(start, end - start)
  next.splice(dir < 0 ? insertAt : insertAt - group.length, 0, ...group)
  if (expandId != null) {
    const t = indexOfBlock(next, expandId)
    if (t >= 0) next[t] = { ...next[t], collapsed: false }
  }
  return next
}

/** Indices hidden inside any collapsed block's section. */
function hiddenIndices(blocks: Block[]): Set<number> {
  const hidden = new Set<number>()
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].collapsed) {
      const [s, e] = childrenRange(blocks, i)
      for (let k = s; k < e; k++) hidden.add(k)
    }
  }
  return hidden
}

/** Visible blocks in order, with render depth (indent for list items). */
export function visibleBlocks(blocks: Block[]): { block: Block; index: number; depth: number }[] {
  const hidden = hiddenIndices(blocks)
  const out: { block: Block; index: number; depth: number }[] = []
  for (let i = 0; i < blocks.length; i++) {
    if (hidden.has(i)) continue
    const b = blocks[i]
    out.push({ block: b, index: i, depth: isList(b) ? b.level : 0 })
  }
  return out
}

// ---------------------------------------------------------------------------
// Markdown shortcuts + tables
// ---------------------------------------------------------------------------

export interface Shortcut {
  patch: Partial<Block>
  strip: number
}

export function detectShortcut(text: string): Shortcut | null {
  let m: RegExpMatchArray | null
  if ((m = text.match(/^(#{1,6})\s/))) return { patch: { type: 'heading', level: m[1].length }, strip: m[0].length }
  if ((m = text.match(/^\[([ xX]?)\]\s/)))
    return { patch: { type: 'task', checked: m[1].toLowerCase() === 'x' }, strip: m[0].length }
  if (text.match(/^>\s/)) return { patch: { type: 'quote' }, strip: 2 }
  if (text.match(/^[-*+]\s/)) return { patch: { type: 'bullet' }, strip: 2 }
  if ((m = text.match(/^\d+[.)]\s/))) return { patch: { type: 'bullet', ordered: true }, strip: m[0].length }
  // ```          → code block; ```ts → code block tagged "ts". Fires on the trailing
  // space so the language isn't swallowed into the body.
  if ((m = text.match(/^```([\w+#.-]*)\s$/))) return { patch: { type: 'code', lang: m[1] }, strip: m[0].length }
  return null
}

export type TableAlign = 'left' | 'center' | 'right' | null

/** Split one `| a | b |` row into cells. A pipe is a separator only when it is NOT
 *  escaped (`\|`), not inside a `[[link|alias]]`, and not inside `code` — splitting
 *  on every `|` cut aliased links in half and shifted the rest of the row. An
 *  escaped pipe comes back as a plain `|` (escapeTableCell puts it back). */
export function splitTableRow(line: string): string[] {
  const src = line.trim().replace(/^\|/, '')
  const cells: string[] = []
  let cur = ''
  let link = 0
  let code = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\\' && src[i + 1] === '|') {
      cur += link ? '\\|' : '|'
      i++
    } else if (!code && ch === '[' && src[i + 1] === '[') {
      link++
      cur += '[['
      i++
    } else if (!code && link && ch === ']' && src[i + 1] === ']') {
      link--
      cur += ']]'
      i++
    } else if (ch === '`') {
      code = !code
      cur += ch
    } else if (ch === '|' && !link && !code) {
      cells.push(cur.trim())
      cur = ''
    } else cur += ch
  }
  if (cur.trim() !== '') cells.push(cur.trim()) // no closing pipe on this row
  return cells
}

/** A cell's text as it must be written inside a pipe row: bare pipes escaped,
 *  except the ones inside `[[link|alias]]` (Obsidian reads those as the alias). */
export function escapeTableCell(c: string): string {
  return c
    .replace(/\n/g, ' ')
    .split(/(\[\[[^\]\n]*\]\])/)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<!\\)\|/g, '\\|')))
    .join('')
}

export function parseTable(text: string): { header: string[]; rows: string[][]; align: TableAlign[] } {
  const lines = text.split('\n').filter((l) => l.trim().startsWith('|'))
  if (lines.length === 0) return { header: [], rows: [], align: [] }
  const header = splitTableRow(lines[0])
  const isSep = !!lines[1] && /^[|\s:-]+$/.test(lines[1]) && lines[1].includes('-')
  const align: TableAlign[] = isSep
    ? splitTableRow(lines[1]).map((c) => {
        const l = c.startsWith(':')
        const r = c.endsWith(':')
        return l && r ? 'center' : r ? 'right' : l ? 'left' : null
      })
    : []
  return { header, rows: lines.slice(isSep ? 2 : 1).map(splitTableRow), align }
}

export const TABLE_TEMPLATE = '| Column | Column |\n| --- | --- |\n|  |  |'

/** Starter body for a `/mermaid` block — a diagram that renders as soon as it's inserted. */
export const MERMAID_TEMPLATE = 'flowchart LR\n  A[Start] --> B[Finish]'

/** `/callout` — a note callout awaiting its title (the `> ` marker is implicit in the type). */
export const CALLOUT_TEMPLATE = '[!note] '

/** `/math` — empty display math, caret between the delimiters. */
export const MATH_TEMPLATE = '$$$$'
