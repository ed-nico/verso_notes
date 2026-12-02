import { useRef, useState, useEffect, useMemo, useReducer, useCallback } from 'react'
import { useStore, templatesFromFiles } from '../store'
import { basename, dirname, stripMd } from '../lib/links'
import { applyTemplate } from '../lib/templates'
import { fileToBase64 } from '../lib/assets'
import { noteBus } from '../lib/notebus'
import { registerFlusher } from '../lib/flushbus'
import { blockClip } from '../lib/blockclip'
import { frontmatterRawFast, parseFrontmatter } from '../lib/frontmatter'
import {
  blocksToClipboard,
  copyRichClipboard,
  htmlToMarkdown,
  inlineMarkdownToHtml,
  markdownToCleanPlain
} from '../lib/richText'
import { escapeRegExp } from '../lib/md'
import { subscribeSpell, resetSpell } from '../lib/spell'
import { parseVideoUrl, formatTimestamp, videoKey } from '../lib/video'
import { activePlayerKey, currentTime } from '../lib/videobus'
import { renderInline } from './InlineMarkdown'
import { BlockRow, type AcSuggestion, type FindMatch, type RowApi } from './BlockRow'
import { useBlockDrag } from './useBlockDrag'
import { useFindReplace } from './useFindReplace'
import { renderedToRawOffset, type CaretPos, type PendingCaret } from './caret'
import { VideoEmbed } from './VideoEmbed'
import { ContextMenu } from './ContextMenu'
import { EntityCard } from './EntityCard'
import {
  buildSupertagIndex,
  normTag,
  resolveFields,
  supertagsForNote,
  supertagsFromParsed,
  TAGS_DIR
} from '../lib/supertags'
import { dateSuggestions, formatLong } from '../lib/dates'
import { FILE_LINK_RE } from '@shared/media'
import { QueryView } from './QueryView'
import { QueryBuilder } from './QueryBuilder'
import { FormatBar } from './FormatBar'
import { clearFormatter, setFormatter, type Formatter } from '../lib/formatbus'
import { BaseEmbed } from './BaseView'
import { NoteEmbed } from './NoteEmbed'
import { EMBED_BLOCK_RE } from './NotePreview'
import { CodeBlock, CodeHighlightLayer } from './CodeBlock'
import { SpellLayer } from './SpellLayer'
import { MermaidBlock } from './MermaidBlock'
import { MathBlock } from './Math'
import { Callout } from './Callout'
import { parseCallout } from '../lib/callouts'
import { TableEditor } from './TableEditor'
import {
  type Block,
  CALLOUT_TEMPLATE,
  childrenRange,
  cloneBlocks,
  detectShortcut,
  foldableAt,
  indexOfBlock,
  isList,
  makeBlock,
  MATH_TEMPLATE,
  MERMAID_TEMPLATE,
  moveUnit,
  parseBlocks,
  parseTable,
  serializeBlocks,
  TABLE_TEMPLATE,
  visibleBlocks
} from '../lib/blocks'
import { isComposing } from '../lib/ime'

/**
 * The popup under a block. `link` = `[[` wikilink picker; `slash-menu` = the `/`
 * command menu; `slash-template` = the template list shown after picking "Insert
 * template" from that menu.
 */
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content')

interface AcState {
  id: number
  query: string
  index: number
  kind: 'link' | 'tag' | 'slash-menu' | 'slash-template'
}

/** Commands offered by the `/` menu. */
const SLASH_COMMANDS: { cmd: string; label: string; icon: string }[] = [
  { cmd: 'template', label: 'Insert template', icon: '▤' },
  { cmd: 'h1', label: 'Heading 1', icon: 'H1' },
  { cmd: 'h2', label: 'Heading 2', icon: 'H2' },
  { cmd: 'h3', label: 'Heading 3', icon: 'H3' },
  { cmd: 'todo', label: 'To-do', icon: '☐' },
  { cmd: 'bullet', label: 'Bullet list', icon: '•' },
  { cmd: 'numbered', label: 'Numbered list', icon: '1.' },
  { cmd: 'table', label: 'Table', icon: '▦' },
  { cmd: 'quote', label: 'Quote', icon: '❝' },
  { cmd: 'callout', label: 'Callout', icon: '⚑' },
  { cmd: 'math', label: 'Math block', icon: '∑' },
  { cmd: 'mermaid', label: 'Mermaid diagram', icon: '◇' },
  { cmd: 'query', label: 'Query — find notes or lines…', icon: '⌕' },
  { cmd: 'base', label: 'Embed a saved Base view', icon: '▦' },
  { cmd: 'embed', label: 'Embed a note — ![[Note]]', icon: '❐' }
]

/** Typing one of these while text is selected wraps the selection instead of replacing it. */
const WRAP_PAIRS: Record<string, string> = { '[': ']', '(': ')', '{': '}', '"': '"', "'": "'", '`': '`' }

/** Order-sensitive equality for two short string lists (alias sets). */
function sameStrings(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/** A stable, pleasant background color for a tag's letter avatar (derived from its name). */
function tagAvatarColor(name: string): string {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360
  return `hsl(${h}, 42%, 46%)`
}

/**
 * Extract rendered text (excluding `[data-caret-skip]` badges like `.entity-badge`)
 * and compute the character offset at viewport point `(x, y)` within that rendered text.
 */
function renderedTextAndOffset(
  root: HTMLElement,
  x: number,
  y: number
): { text: string; offset: number | null } {
  const doc = root.ownerDocument as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null
  }
  const range = doc.caretRangeFromPoint ? doc.caretRangeFromPoint(x, y) : null
  const inRoot = !!range && root.contains(range.startContainer)
  let text = ''
  let offset: number | null = null
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('[data-caret-skip]')) {
      if (inRoot && node === range!.startContainer) offset = text.length
      continue
    }
    if (inRoot && node === range!.startContainer) offset = text.length + range!.startOffset
    text += node.textContent ?? ''
  }
  return { text, offset }
}

/**
 * Character span `[start, end]` within `root`'s rendered text covered by `range`
 * (skipping `[data-caret-skip]` badges), or `null` if `range` doesn't touch `root`.
 */
function selectedRenderedSpan(
  root: HTMLElement,
  range: Range
): { text: string; start: number; end: number; startedBefore: boolean } | null {
  if (!range.intersectsNode(root)) return null
  const startedBefore = range.comparePoint(root, 0) === 0 && range.startContainer !== root
  const doc = root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let text = ''
  let start: number | null = null
  let end: number | null = null
  let node: Node | null
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('[data-caret-skip]')) continue
    const len = (node.textContent ?? '').length
    if (range.comparePoint(node, len) >= 0 && range.comparePoint(node, 0) <= 0) {
      const sOff =
        range.startContainer === node ? range.startOffset : range.comparePoint(node, 0) === 0 ? 0 : len
      const eOff =
        range.endContainer === node ? range.endOffset : range.comparePoint(node, len) === 0 ? len : 0
      if (start === null) start = text.length + sOff
      end = text.length + eOff
    }
    text += node.textContent ?? ''
  }
  if (start === null || end === null) {
    return { text, start: 0, end: text.length, startedBefore }
  }
  return { text, start: Math.min(start, end), end: Math.max(start, end), startedBefore }
}

/**
 * Whether the caret in a textarea sits on its first / last *visual* line, accounting for
 * soft word-wrap (not just literal `\n`). A long block that wraps over several display rows
 * should let ArrowUp/Down move between those rows and only jump to the adjacent block from
 * the true top/bottom row. Measured with a hidden mirror div that copies the textarea's
 * layout-affecting styles, so its wrapping matches.
 */
let caretMirror: HTMLDivElement | null = null
/** The style signature the mirror is currently configured for, so we only re-copy
 *  the ~20 computed properties when the textarea's geometry/typography actually
 *  differs — otherwise every ArrowUp/Down paid for a getComputedStyle read plus
 *  20 style writes (each invalidating layout) before measuring anything. */
let caretMirrorSig = ''
const CARET_MIRROR_PROPS = [
  'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
  'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant',
  'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize'
] as const

function caretLine(ta: HTMLTextAreaElement): { atFirst: boolean; atLast: boolean } {
  const cs = window.getComputedStyle(ta)
  // One persistent hidden mirror, reused across calls — creating/appending/removing a
  // div per ArrowUp/Down forces layout churn on every keypress.
  if (!caretMirror) {
    caretMirror = document.createElement('div')
    caretMirror.style.position = 'absolute'
    caretMirror.style.top = '-9999px'
    caretMirror.style.left = '-9999px'
    caretMirror.style.visibility = 'hidden'
    caretMirror.style.whiteSpace = 'pre-wrap'
    caretMirror.style.overflowWrap = 'break-word'
    document.body.appendChild(caretMirror)
    caretMirrorSig = ''
  }
  const div = caretMirror
  // Every row shares the editor's typography, so consecutive calls — even across
  // different blocks — almost always hit this early-out.
  // NUL separator: font-family and shorthand values contain spaces and commas,
  // so only a character CSS can never emit keeps the signature unambiguous.
  let sig = ''
  for (const p of CARET_MIRROR_PROPS) sig += cs[p as never] + '\u0000'
  if (sig !== caretMirrorSig) {
    for (const p of CARET_MIRROR_PROPS) div.style[p as never] = cs[p as never]
    caretMirrorSig = sig
  }
  // The top of the line containing `index` = offsetTop of a span placed at that index.
  const topAt = (index: number): number => {
    div.textContent = ta.value.slice(0, index)
    const span = document.createElement('span')
    span.textContent = ta.value.slice(index) || '.'
    div.appendChild(span)
    const top = span.offsetTop
    div.removeChild(span)
    return top
  }
  const cur = topAt(ta.selectionStart)
  const result = { atFirst: cur - topAt(0) < 2, atLast: topAt(ta.value.length) - cur < 2 }
  div.textContent = ''
  return result
}

/**
 * Single-pass O(N) computation of hierarchical (legal-style) labels for ordered
 * items (`1`, `1.1`, `1.1.1`, `2`, `2.1`). Nesting under a non-ordered bullet
 * starts a fresh chain, matching the exact semantics of a per-item ancestor walk.
 */
function computeOrderedLabels(blocks: Block[]): Map<number, string> {
  const out = new Map<number, string>()
  const counts: number[] = []
  const lastIdx: number[] = []
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    const L = b.level
    counts.length = L + 1
    if (b.type === 'bullet' && b.ordered) {
      const own = (counts[L] ?? 0) + 1
      counts[L] = own
      let parent = -1
      for (let k = 0; k < L; k++) {
        if ((lastIdx[k] ?? -1) > parent) parent = lastIdx[k]!
      }
      const pLabel = parent >= 0 ? out.get(parent) : undefined
      out.set(i, pLabel ? pLabel + '.' + own : String(own))
    } else {
      counts[L] = 0
    }
    lastIdx[L] = i
  }
  return out
}

/** The caret/selection to restore alongside a document state, so undo/redo lands the
 *  cursor exactly where the change happened — a text caret, or a block multi-selection. */
type EditorSel =
  | { kind: 'caret'; id: number; start: number; end: number }
  | { kind: 'blocks'; ids: number[] }
  | null
/** One undo/redo step: a document snapshot plus the selection that was active in it. */
interface Snapshot {
  blocks: Block[]
  sel: EditorSel
}

/** A first-line `# Heading` that only repeats the note's name. Notes imported from
 *  Obsidian/Logseq often open this way, and the page already prints the name as its
 *  title, so rendering both showed the same words twice, one above the other. */
function isTitleDup(b: Block, path: string): boolean {
  if (b.type !== 'heading' || b.level !== 1) return false
  const norm = (t: string): string => t.replace(/^#\s+/, '').trim().toLowerCase()
  return norm(b.text) === norm(stripMd(basename(path)))
}

type BlockEditorProps = {
  path: string
  /** 'always' renders the bar inside this editor (a normal note). 'none' omits
   *  it — the journal stacks an editor per day and hosts ONE lifted bar instead,
   *  which this editor still drives through lib/formatbus while focused. */
  toolbar?: 'always' | 'none'
  /** Focus the first block immediately on mount (e.g. clicking "Write" on a blank journal day). */
  autoFocus?: boolean
}

/**
 * Gate: a note that EXISTS but hasn't streamed in yet (background hydration) must
 * not mount the editor. The editor would read it as `''`, take it for a brand-new
 * empty note and focus it — and the first keystroke then overwrote the real file.
 * `undefined` means "not loaded"; `''` means "loaded and empty". The store's
 * openNote/ensureLoaded fills it in, which re-renders this into the real editor.
 */
export function BlockEditor(props: BlockEditorProps): React.JSX.Element {
  const { path } = props
  const notLoaded = useStore(
    (s) => s.texts[path] === undefined && s.fileSet.has(path)
  )
  if (notLoaded) return <div className="outliner ol-loading" aria-busy="true" />
  return <BlockEditorInner {...props} />
}

function BlockEditorInner({ path, toolbar = 'always', autoFocus = false }: BlockEditorProps): React.JSX.Element {
  const [blocks, setBlocks] = useState<Block[]>(() => {
    const p = parseBlocks(useStore.getState().texts[path] ?? '')
    return p.blocks.length ? p.blocks : [makeBlock()]
  })
  // Open in rendered mode (links active, hover works); only auto-edit a brand-new empty note
  // (unless NoteTitle owns the initial focus for an Untitled note).
  const [editingId, setEditingId] = useState<number | null>(() => {
    if (useStore.getState().focusTitleFor === path) return null
    if (autoFocus) return blocks[0]?.id ?? null
    return blocks.length === 1 && blocks[0].type === 'paragraph' && blocks[0].text === '' ? blocks[0].id : null
  })
  const [zoomId, setZoomId] = useState<number | null>(null)
  const [ac, setAc] = useState<AcState | null>(null)
  /** Open query builder: which block it will write into, and its current query. */
  const [qb, setQb] = useState<{ id: number; initial: string } | null>(null)
  // Block-level multi-selection (whole bullets, not text within one).
  const [selIds, setSelIds] = useState<Set<number>>(() => new Set())
  const pendingCaret = useRef<PendingCaret | null>(
    autoFocus && useStore.getState().focusTitleFor !== path && blocks[0]
      ? { id: blocks[0].id, pos: 'end' }
      : null
  )
  const codePreRef = useRef<HTMLPreElement | null>(null)
  const bodyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingBodyBlocksRef = useRef<Block[] | null>(null)
  // Set by ⌘⇧V (paste-as-is): the next paste skips markdown→block parsing and inserts
  // the clipboard text verbatim into the current field.
  const plainPasteRef = useRef(false)
  const taRefs = useRef<Map<number, HTMLTextAreaElement>>(new Map())
  const dragRef = useRef<{
    anchor: number
    startX: number
    startY: number
    moved: boolean
    fromTextarea: boolean
    exitedTextarea: boolean
    root: HTMLElement | null
    interactive: boolean
  } | null>(null)
  const justMountedClickRef = useRef<{ id: number; time: number; x: number; y: number } | null>(null)
  const [blockMenu, setBlockMenu] = useState<{ x: number; y: number } | null>(null)
  const anchorRef = useRef<number | null>(null)
  const outlinerRef = useRef<HTMLDivElement>(null)
  const undoStack = useRef<Snapshot[]>([])
  const redoStack = useRef<Snapshot[]>([])
  const lastCoalesceKey = useRef<string | null>(null)
  // Undo granularity for typing: a generation counter that bumps at word boundaries
  // (and when switching insert↔delete) so each word is its own undo step. `opSeq`
  // gives one-off edits (bold, bracket-wrap, completions) their own step.
  const coalesceGen = useRef(0)
  const lastOp = useRef<'ins' | 'del' | null>(null)
  const opSeq = useRef(0)
  // The body we last wrote, so we can tell our own saves from external changes.
  const lastBodyRef = useRef<string | null>(null)
  // Always-current blocks, for async callbacks (smart-title fetch) that outlive a render.
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const selIdsRef = useRef(selIds)
  selIdsRef.current = selIds
  const editingIdRef = useRef(editingId)
  editingIdRef.current = editingId
  const zoomIdRef = useRef<number | null>(null)
  zoomIdRef.current = zoomId
  // Latest commit, for subscriptions created once per note (noteBus, drag-reorder) —
  // a plain closure would go stale after the first structural change. Assigned just
  // below `commit`'s definition; only ever *read* from inside a callback.
  const commitRef = useRef<(next: Block[], coalesceKey?: string) => void>(() => {})
  // Drag-reorder from the bullet handle — see useBlockDrag (it reads only refs, so
  // its document listeners subscribe once rather than per keystroke).
  const { onHandleMouseDown, dropHint, justDragged } = useBlockDrag({
    blocksRef,
    zoomIdRef,
    outlinerRef,
    commitRef
  })

  const files = useStore((s) => s.files)
  const indentGuides = useStore((s) => s.indentGuides)
  const spellcheckOn = useStore((s) => s.spellcheck)
  const templates = useMemo(() => templatesFromFiles(files), [files])
  const navigate = useStore((s) => s.navigate)
  const openTag = useStore((s) => s.openTag)
  const parsed = useStore((s) => s.parsed)
  const parsedChanges = useStore((s) => s.parsedChanges)
  const index = useStore((s) => s.index)
  const fileResolver = useStore((s) => s.fileResolver)
  void fileResolver // subscribe so link resolution refreshes when files change
  const ensureEntity = useStore((s) => s.ensureEntity)
  const resolveLink = useStore((s) => s.resolveLink)
  const isResolved = (raw: string): boolean => resolveLink(raw) !== null

  // Supertags: a `#tag` whose name matches a note under `Tags/` is a typed supertag.
  const supertagIndex = useMemo(() => buildSupertagIndex(supertagsFromParsed(parsed)), [parsed])
  /** Display name of the supertag a linked note carries (→ render it as a typed chip). */
  const supertagOf = (rawPage: string): string | undefined => {
    const p = resolveLink(rawPage)
    if (!p) return undefined
    return supertagsForNote(parsed[p]?.tags ?? [], supertagIndex)[0]?.name
  }
  // The typed-entity card currently expanded inline (path + viewport anchor).
  const [entityPop, setEntityPop] = useState<{ path: string; x: number; y: number } | null>(null)
  const expandEntity = (rawPage: string, x: number, y: number): void => {
    const p = resolveLink(rawPage)
    if (p) setEntityPop({ path: p, x, y })
  }

  // Spellcheck: re-render rendered blocks when a batch of check results lands (the
  // check itself runs in the main process; results are cached, so this settles fast).
  // `spellTick` also feeds the row memo so cached rows refresh their squiggles.
  const [spellTick, bumpSpell] = useReducer((n: number) => n + 1, 0)
  useEffect(() => subscribeSpell(bumpSpell), [])
  // Right-click menu for a misspelled word in a rendered block.
  const [spellMenu, setSpellMenu] = useState<{
    blockId: number
    word: string
    /** Character offset of THIS occurrence, or -1 when the caller only knows the
     *  word (the rendered row hands over a word, not a position). */
    at: number
    x: number
    y: number
    suggestions: string[]
  } | null>(null)
  const openSpellMenu = (blockId: number, word: string, x: number, y: number, at = -1): void => {
    setSpellMenu({ blockId, word, at, x, y, suggestions: [] })
    void window.verso.suggestSpelling(word).then((suggestions) =>
      setSpellMenu((prev) =>
        prev && prev.blockId === blockId && prev.word === word ? { ...prev, suggestions } : prev
      )
    )
  }
  const applySpellFix = (blockId: number, word: string, at: number, replacement: string): void => {
    const blk = blocks.find((b) => b.id === blockId)
    if (blk) {
      // Replace THIS occurrence when we know where it is. Replacing the first
      // match instead corrects the wrong word whenever a typo repeats in a line.
      const next =
        at >= 0 && blk.text.slice(at, at + word.length) === word
          ? blk.text.slice(0, at) + replacement + blk.text.slice(at + word.length)
          : blk.text.replace(new RegExp(`\\b${escapeRegExp(word)}\\b`), replacement)
      replaceText(blockId, next)
    }
    setSpellMenu(null)
  }
  const ignoreSpellWord = (word: string): void => {
    void window.verso.addToDictionary(word).then(() => resetSpell())
    setSpellMenu(null)
  }

  // Highlight a phrase + press `#` → pick a supertag to turn the selection into a typed
  // entity. `text`/`start`/`end` snapshot the block so applying is independent of focus.
  const [tagPick, setTagPick] = useState<
    { id: number; start: number; end: number; text: string; name: string; x: number; y: number; query: string; index: number } | null
  >(null)
  const applyTagPick = (tag: string): void => {
    const tp = tagPick
    setTagPick(null)
    if (!tp) return
    const name = tp.name.trim()
    if (!name) return
    const newText = tp.text.slice(0, tp.start) + `[[${name}]]` + tp.text.slice(tp.end)
    setEditingId(tp.id)
    pendingCaret.current = { id: tp.id, pos: tp.start + name.length + 4 } // after the closing ]]
    replaceText(tp.id, newText)
    void ensureEntity(name, tag)
  }

  // Snapshot the live caret/selection so an undo step can put the cursor back where the
  // change happened. Read synchronously at commit time — before `setBlocks` re-renders —
  // so it reflects the state being left, not the edit just made.
  const captureSel = (): EditorSel => {
    if (selIds.size) return { kind: 'blocks', ids: [...selIds] }
    if (editingId != null) {
      const ta = taRefs.current.get(editingId)
      if (ta) return { kind: 'caret', id: editingId, start: ta.selectionStart, end: ta.selectionEnd }
    }
    return null
  }
  // Restore a snapshot's caret/selection (the pendingCaret effect clamps + focuses).
  const applySel = (sel: EditorSel): void => {
    if (sel?.kind === 'blocks') {
      setEditingId(null)
      setSelIds(new Set(sel.ids))
      outlinerRef.current?.focus({ preventScroll: true })
    } else if (sel?.kind === 'caret') {
      setSelIds(new Set())
      setEditingId(sel.id)
      pendingCaret.current = { id: sel.id, pos: sel.start, end: sel.end !== sel.start ? sel.end : undefined }
    } else {
      setSelIds(new Set())
    }
  }

  // Flush any debounced block serialization to the store immediately (on pause,
  // structural edit, unmount, or window-close via flushbus).
  const flushBodyNow = useCallback((): void => {
    if (bodyTimerRef.current) {
      clearTimeout(bodyTimerRef.current)
      bodyTimerRef.current = null
    }
    const pendingBlocks = pendingBodyBlocksRef.current
    if (!pendingBlocks) return
    pendingBodyBlocksRef.current = null
    const body = serializeBlocks(pendingBlocks, '')
    lastBodyRef.current = body
    useStore.getState().setNoteBody(path, body)
  }, [path])

  useEffect(() => registerFlusher(flushBodyNow), [flushBodyNow])
  useEffect(() => () => flushBodyNow(), [flushBodyNow])

  // Every structural change snapshots the prior blocks for undo. Consecutive
  // edits sharing a `coalesceKey` (e.g. typing in one block) fold into one step,
  // and debounce full-document `serializeBlocks` + `setNoteBody` by 120ms so fast
  // typing never walks every block or fans out store notifications per keystroke.
  const commit = (next: Block[], coalesceKey?: string): void => {
    const coalesce = coalesceKey != null && lastCoalesceKey.current === coalesceKey
    if (!coalesce) {
      undoStack.current.push({ blocks: blocksRef.current, sel: captureSel() })
      if (undoStack.current.length > 300) undoStack.current.shift()
      redoStack.current = []
    }
    lastCoalesceKey.current = coalesceKey ?? null
    lastRawBodyRef.current = null // a local edit invalidates the consumed-disk marker
    blocksRef.current = next
    setBlocks(next)
    if (coalesceKey != null) {
      pendingBodyBlocksRef.current = next
      if (bodyTimerRef.current) clearTimeout(bodyTimerRef.current)
      bodyTimerRef.current = setTimeout(flushBodyNow, 120)
    } else {
      if (bodyTimerRef.current) {
        clearTimeout(bodyTimerRef.current)
        bodyTimerRef.current = null
      }
      pendingBodyBlocksRef.current = null
      const body = serializeBlocks(next, '')
      lastBodyRef.current = body
      useStore.getState().setNoteBody(path, body)
    }
  }
  commitRef.current = commit

  const restore = (snap: Snapshot, from: 'undo' | 'redo'): void => {
    flushBodyNow()
    const current: Snapshot = { blocks, sel: captureSel() }
    if (from === 'undo') redoStack.current.push(current)
    else undoStack.current.push(current)
    lastCoalesceKey.current = null
    const body = serializeBlocks(snap.blocks, '')
    lastBodyRef.current = body
    lastRawBodyRef.current = null // a local edit invalidates the consumed-disk marker
    blocksRef.current = snap.blocks
    setBlocks(snap.blocks)
    useStore.getState().setNoteBody(path, body)
    applySel(snap.sel)
  }
  const undo = (): void => {
    const snap = undoStack.current.pop()
    if (snap !== undefined) restore(snap, 'undo')
  }
  const redo = (): void => {
    const snap = redoStack.current.pop()
    if (snap !== undefined) restore(snap, 'redo')
  }

  const autoGrow = (ta: HTMLTextAreaElement): void => {
    // `field-sizing: content` (styles/editor.css) sizes the field natively. The
    // manual path forced two synchronous layouts per keystroke, and its brief
    // `height: auto` made long notes jump; it remains only as a fallback.
    if (FIELD_SIZING) return
    ta.style.height = 'auto'
    ta.style.height = ta.scrollHeight + 'px'
  }

  useEffect(() => {
    const pc = pendingCaret.current
    if (!pc) return
    const ta = taRefs.current.get(pc.id)
    if (ta) {
      ta.focus()
      const resolve = (cp: CaretPos): number => {
        const p = cp === 'start' ? 0 : cp === 'end' ? ta.value.length : cp
        return Math.max(0, Math.min(p, ta.value.length))
      }
      const a = resolve(pc.pos)
      ta.setSelectionRange(a, pc.end !== undefined ? resolve(pc.end) : a)
      autoGrow(ta)
    }
    pendingCaret.current = null
  })

  // Live insert from the PDF pane (highlights) into this note, plus NoteTitle Enter → Block 0 focus.
  useEffect(() => {
    const unsubInsert = noteBus.subscribe(path, (md) => {
      const add = parseBlocks(md).blocks
      if (!add.length) return
      commitRef.current([...cloneBlocks(blocksRef.current), ...add])
    })
    const unsubFocus = noteBus.subscribeFocus(path, () => {
      const first = blocksRef.current[0]
      if (!first) return
      pendingCaret.current = { id: first.id, pos: 'start' }
      setEditingId(first.id)
    })
    return () => {
      unsubInsert()
      unsubFocus()
    }
  }, [path])

  // Re-sync when the note's text changes underneath us (file watcher, or an
  // anchor minted by `((`/`@` in another pane) — but never while actively editing.
  const externalText = useStore((s) => s.texts[path] ?? '')
  // The exact RAW body this editor last consumed from disk. Needed because the
  // raw text often differs from its normalized serialization (blank lines
  // between bullets, renumbered lists — journal/template notes especially), so
  // the lastBodyRef comparison alone re-fires on every `editingId` change and
  // would kick the user straight back out of editing. Local edits null it (a
  // subsequent identical-looking disk text is then a REAL external change).
  const lastRawBodyRef = useRef<string | null>(null)
  useEffect(() => {
    const body = parseFrontmatter(externalText).body
    if (lastBodyRef.current !== null && body.trim() === lastBodyRef.current.trim()) return
    if (body === lastRawBodyRef.current) return // already consumed this exact disk text
    // Only an UNSAVED buffer blocks the re-sync (including when `editingId` is null,
    // e.g. right after ticking checkboxes). Merely having a block focused must not:
    // a sync change landing then would be silently overwritten by the next keystroke.
    if (pendingBodyBlocksRef.current !== null || useStore.getState().hasPendingEdit(path)) {
      return
    }
    lastRawBodyRef.current = body
    const parsed = parseBlocks(externalText)
    const nb = parsed.blocks.length ? parsed.blocks : [makeBlock()]
    lastBodyRef.current = serializeBlocks(nb, '')
    blocksRef.current = nb
    setBlocks(nb)
    setEditingId(null) // the re-parse minted new ids; the old focus target is gone
    setSelIds(new Set())
    // The re-parse mints new block ids, so prior undo snapshots no longer apply —
    // drop them rather than let undo restore stale content after an external change.
    undoStack.current = []
    redoStack.current = []
    lastCoalesceKey.current = null
  }, [externalText, path])

  // ---- multi-selection (whole blocks) ----
  // Visible block ids spanning two endpoints, inclusive, in document order.
  // Reads `blocksRef` (not the render closure) so the document-level drag listeners
  // below can be subscribed once instead of re-bound on every blocks change.
  const visibleIdsBetween = (a: number, b: number): Set<number> => {
    const vis = visibleBlocks(blocksRef.current)
    const ia = vis.findIndex((v) => v.block.id === a)
    const ib = vis.findIndex((v) => v.block.id === b)
    if (ia < 0 || ib < 0) return new Set([a])
    const [lo, hi] = ia <= ib ? [ia, ib] : [ib, ia]
    return new Set(vis.slice(lo, hi + 1).map((v) => v.block.id))
  }

  // Block indices covered by the selection, each expanded to include its
  // collapsed descendants, sorted ascending.
  const selectedIndices = (): number[] => {
    const cur = blocksRef.current
    const ids = selIdsRef.current
    const idxs = new Set<number>()
    for (const id of ids) {
      const i = indexOfBlock(cur, id)
      if (i < 0) continue
      idxs.add(i)
      const [s, e] = childrenRange(cur, i)
      for (let k = s; k < e; k++) idxs.add(k)
    }
    return [...idxs].sort((a, b) => a - b)
  }

  const deleteSelected = (): void => {
    const idxs = selectedIndices()
    if (!idxs.length) return
    const drop = new Set(idxs)
    const next = blocksRef.current.filter((_, i) => !drop.has(i))
    setSelIds(new Set())
    setEditingId(null)
    commit(next.length ? next : [makeBlock()])
  }

  // Indent/outdent every selected list item together, preserving relative depth.
  const shiftSelected = (delta: -1 | 1): void => {
    const idxs = selectedIndices()
    if (!idxs.length) return
    let expandIdx = -1
    if (delta === 1) {
      // Same cap as a single indent: at most one deeper than the item visibly above.
      const first = blocks[idxs[0]]
      const vis = visibleBlocks(blocks)
      const vi = vis.findIndex((v) => v.index === idxs[0])
      const prev = vi > 0 ? vis[vi - 1] : undefined
      if (!prev || !isList(prev.block)) return
      if (isList(first) && first.level > prev.block.level) return
      if (prev.block.collapsed && isList(first) && first.level === prev.block.level)
        expandIdx = prev.index // don't let the selection vanish into a folded parent
    }
    const next = cloneBlocks(blocks)
    let changed = false
    for (const i of idxs) {
      if (!isList(next[i])) continue
      if (delta === -1 && next[i].level === 0) continue
      next[i] = { ...next[i], level: next[i].level + delta }
      changed = true
    }
    if (changed && expandIdx >= 0) next[expandIdx] = { ...next[expandIdx], collapsed: false }
    if (changed) commit(next)
  }

  const copySelected = (cut: boolean, dt?: DataTransfer | null): void => {
    const idxs = selectedIndices()
    if (!idxs.length) return
    const cur = blocksRef.current
    const sel = idxs.map((i) => cur[i])
    // A CUT carries its anchors (the block is moving); a plain COPY strips them.
    const { plain, html, rawMd, clipBlocks } = blocksToClipboard(sel, cut)
    blockClip.set(clipBlocks, plain)
    if (dt) {
      dt.setData('text/plain', plain)
      if (html) dt.setData('text/html', html)
      dt.setData('application/x-verso-md', rawMd)
    } else {
      void copyRichClipboard(plain, html)
    }
    if (cut) deleteSelected()
  }

  // Mirror keyboard/⇧-click block selection (`selIds`) onto a real DOM Range inside
  // `.outliner` so Chromium/macOS always see a non-empty selection (`canCopy = true`).
  useEffect(() => {
    if (!selIds.size) return
    const host = outlinerRef.current
    if (!host) return
    const rowEls = [...host.querySelectorAll<HTMLElement>('[data-block-id]')].filter((el) =>
      selIds.has(Number(el.dataset.blockId))
    )
    if (!rowEls.length) return
    const sel = window.getSelection()
    if (!sel) return
    const r = document.createRange()
    r.setStartBefore(rowEls[0])
    r.setEndAfter(rowEls[rowEls.length - 1])
    sel.removeAllRanges()
    sel.addRange(r)
  }, [selIds])

  // Paste whole blocks copied/cut from any note.
  const pasteBlocks = (afterId: number, src: Block[]): void => {
    if (!src.length) return
    const fresh = src.map((sb) =>
      makeBlock({
        type: sb.type,
        text: sb.text,
        level: sb.level,
        checked: sb.checked,
        ordered: sb.ordered,
        ordinal: sb.ordinal,
        lang: sb.lang,
        fence: sb.fence,
        anchor: sb.anchor, // blockClip strips anchors on copy; a cut keeps them
        collapsed: false
      })
    )
    const next = cloneBlocks(blocksRef.current)
    const idx = afterId >= 0 ? indexOfBlock(next, afterId) : next.length - 1
    const target = idx >= 0 ? next[idx] : undefined
    if (target && target.text === '' && target.type !== 'code' && target.type !== 'table') {
      // Pasting into an empty bullet/task/paragraph replaces that empty placeholder
      // (preserving the empty list item's indent offset when pasting top-level list items).
      if (isList(target) && target.level > 0) {
        for (const fb of fresh) if (isList(fb)) fb.level += target.level
      }
      next.splice(idx, 1, ...fresh)
    } else {
      next.splice(idx + 1, 0, ...fresh)
    }
    const last = fresh[fresh.length - 1]
    setSelIds(new Set())
    setEditingId(last.id)
    pendingCaret.current = { id: last.id, pos: 'end' }
    commit(next)
  }

  // Block paste from a raw paste event, if the system clipboard still holds our copy.
  const tryPasteBlocks = (e: { clipboardData: DataTransfer | null }, afterId: number): boolean => {
    const text = e.clipboardData?.getData('text/plain') ?? ''
    const clip = blockClip.match(text)
    if (!clip) return false
    pasteBlocks(afterId, clip)
    return true
  }

  // Paste plain markdown text into the field `b`, parsing it into blocks so that
  // pasted lists/headings become real list/heading blocks (a single textarea can't
  // hold multiple blocks). Returns false when there's nothing to split — single-line
  // plain prose pastes fall through to the native insert (and detectShortcut).
  const pasteText = (b: Block, ta: HTMLTextAreaElement, text: string): boolean => {
    // Inside a code block or a table, newlines are content: insert verbatim.
    if (b.type === 'code' || b.type === 'table') return false
    const parsed = parseBlocks(text).blocks
    if (!parsed.length) return false
    const singleStructured = parsed.length === 1 && !text.includes('\n') && parsed[0].type !== 'paragraph'
    if (parsed.length <= 1 && !text.includes('\n') && !singleStructured) return false
    const before = ta.value.slice(0, ta.selectionStart)
    const after = ta.value.slice(ta.selectionEnd)
    // Single structured line (e.g. `- **Cardio:** 100 jumping jacks`) pasted into
    // non-empty text: insert just its inline content at the caret instead of `- - …`.
    if (singleStructured && (before !== '' || after !== '')) {
      const inline = parsed[0].text
      pendingCaret.current = { id: b.id, pos: before.length + inline.length }
      replaceText(b.id, before + inline + after)
      return true
    }
    const fresh = parsed.map((p) =>
      makeBlock({
        type: p.type,
        text: p.text,
        level: p.level,
        checked: p.checked,
        ordered: p.ordered,
        ordinal: p.ordinal,
        lang: p.lang,
        fence: p.fence,
        anchor: p.anchor
      })
    )
    // When pasting into a non-empty block (or when the first pasted block is plain
    // prose landing inside a list/quote/heading), keep `b`'s structural type on the
    // first block; when `b` is completely empty and `fresh[0]` has its own structural
    // type (e.g. a bullet pasted onto an empty paragraph), let `fresh[0]` win.
    const adopt = fresh[0].type === 'paragraph' && b.type !== 'paragraph'
    if (adopt) {
      Object.assign(fresh[0], {
        type: b.type,
        level: b.level,
        checked: b.checked,
        ordered: b.ordered,
        ordinal: b.ordinal
      })
    }
    if (isList(b)) {
      for (let k = adopt ? 1 : 0; k < fresh.length; k++) {
        if (isList(fresh[k])) fresh[k].level += b.level
      }
    }
    // Keep any text typed before/after the caret around the pasted blocks.
    fresh[0].text = before + fresh[0].text
    const last = fresh[fresh.length - 1]
    const caretPos = last.text.length
    last.text += after
    const next = cloneBlocks(blocksRef.current)
    const idx = indexOfBlock(next, b.id)
    if (idx < 0) return false
    next.splice(idx, 1, ...fresh)
    setSelIds(new Set())
    setEditingId(last.id)
    pendingCaret.current = { id: last.id, pos: caretPos }
    commit(next)
    return true
  }

  // Visible blocks in the current view (zoom-scoped when zoomed in).
  const visibleInView = (): { block: Block; index: number }[] => {
    let vis: { block: Block; index: number }[] = visibleBlocks(blocks)
    const zi = zoomId != null ? indexOfBlock(blocks, zoomId) : -1
    if (zi >= 0) {
      const [s, e] = childrenRange(blocks, zi)
      vis = vis.filter((v) => v.index === zi || (v.index >= s && v.index < e))
    }
    return vis
  }

  const focusBlockSelection = (nextSel: Set<number>): void => {
    setEditingId(null)
    setSelIds(nextSel)
    outlinerRef.current?.focus({ preventScroll: true })
  }

  const selectAll = (): void => {
    focusBlockSelection(new Set(visibleInView().map((v) => v.block.id)))
  }

  // ⌥⌘↑ / ⌥⌘↓ — collapse/expand every foldable block in the current view, as ONE
  // undo step. The zoom root itself is never folded (that would hide the whole view).
  const foldAllInView = (collapse: boolean): void => {
    const zi = zoomId != null ? indexOfBlock(blocks, zoomId) : -1
    const [s, e] = zi >= 0 ? childrenRange(blocks, zi) : [0, blocks.length]
    const next = cloneBlocks(blocks)
    let changed = false
    for (let i = s; i < e; i++) {
      if (next[i].collapsed !== collapse && foldableAt(next, i)) {
        next[i] = { ...next[i], collapsed: collapse }
        changed = true
      }
    }
    if (!changed) return
    commit(next)
    // If the fold hid the block being edited, its textarea unmounts and focus would
    // fall to <body>, killing keyboard handling — hand it to the outliner instead.
    if (collapse && editingId != null && !visibleBlocks(next).some((v) => v.block.id === editingId)) {
      setEditingId(null)
      window.getSelection()?.removeAllRanges()
      outlinerRef.current?.focus()
    }
  }

  // Shift+Arrow: grow/shrink the selection from the anchor.
  const extendSelection = (dir: -1 | 1): void => {
    const ids = visibleBlocks(blocks).map((v) => v.block.id)
    const ai = ids.indexOf(anchorRef.current ?? -1)
    if (ai < 0) return
    const selPos = ids.map((id, i) => (selIds.has(id) ? i : -1)).filter((i) => i >= 0)
    if (!selPos.length) return
    const focus = dir < 0 ? Math.min(...selPos) : Math.max(...selPos)
    const nf = Math.max(0, Math.min(ids.length - 1, focus + dir))
    const [lo, hi] = ai <= nf ? [ai, nf] : [nf, ai]
    setSelIds(new Set(ids.slice(lo, hi + 1)))
  }

  // Plain Arrow in selection mode (Logseq): move the highlight to a single
  // adjacent block, staying in selection mode.
  const navigateSelection = (dir: -1 | 1): void => {
    const ids = visibleBlocks(blocks).map((v) => v.block.id)
    const selPos = ids.map((id, i) => (selIds.has(id) ? i : -1)).filter((i) => i >= 0)
    if (!selPos.length) return
    const edge = dir < 0 ? Math.min(...selPos) : Math.max(...selPos)
    const ni = Math.max(0, Math.min(ids.length - 1, edge + dir))
    anchorRef.current = ids[ni]
    setSelIds(new Set([ids[ni]]))
  }

  // Enter in selection mode resumes editing the (top) selected block.
  const enterEditFromSelection = (): void => {
    const sel = visibleBlocks(blocks).filter((v) => selIds.has(v.block.id))
    if (!sel.length) return
    setSelIds(new Set())
    setEditingId(sel[0].block.id)
    pendingCaret.current = { id: sel[0].block.id, pos: 'end' }
  }

  // Cmd+Shift+Arrow in selection mode: move the whole selected range together.
  // The range extends over the last block's hidden (collapsed) children so they
  // travel along instead of being stranded / re-parented.
  const moveSelected = (dir: -1 | 1): void => {
    const idxs = selectedIndices()
    if (!idxs.length) return
    const lo = idxs[0]
    const hi = childrenRange(blocks, idxs[idxs.length - 1])[1]
    const next = moveUnit(blocks, lo, hi, dir)
    if (next) commit(next)
  }

  // ⌘↑/⌘↓ in selection mode: collapse/expand every foldable selected block.
  const foldSelected = (dir: -1 | 1): void => {
    const idxs = selectedIndices()
    const collapse = dir < 0
    const next = cloneBlocks(blocks)
    let changed = false
    for (const i of idxs) {
      if (next[i].collapsed !== collapse && foldableAt(next, i)) {
        next[i] = { ...next[i], collapsed: collapse }
        changed = true
      }
    }
    if (changed) commit(next)
  }

  // Begin a block selection from a focused/edited bullet (keyboard entry point).
  const startBlockSelection = (id: number, dir: -1 | 1): void => {
    const vis = visibleBlocks(blocks)
    const vi = vis.findIndex((v) => v.block.id === id)
    const neighbor = vis[vi + dir]
    anchorRef.current = id
    focusBlockSelection(visibleIdsBetween(id, neighbor ? neighbor.block.id : id))
  }

  const onRowGutterMouseDown = (b: Block, e: React.MouseEvent): void => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest('.ol-rendered, input, textarea, button, select, a')) return
    if (e.shiftKey) {
      e.preventDefault()
      const anchor = anchorRef.current ?? b.id
      anchorRef.current = anchor
      focusBlockSelection(visibleIdsBetween(anchor, b.id))
      return
    }
    anchorRef.current = b.id
    dragRef.current = {
      anchor: b.id,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      fromTextarea: false,
      exitedTextarea: false,
      root: null,
      interactive: false
    }
    if (selIds.size) setSelIds(new Set())
    if (editingId !== null && editingId !== b.id) setEditingId(null)
  }

  const onRowMouseDown = (b: Block, e: React.MouseEvent): void => {
    if (e.button !== 0) return // right/middle-click must not flip the row into edit mode
    e.stopPropagation()
    if (e.shiftKey) {
      // Extend a block selection from the anchor to the clicked row.
      e.preventDefault()
      const anchor = anchorRef.current ?? b.id
      anchorRef.current = anchor
      focusBlockSelection(visibleIdsBetween(anchor, b.id))
      return
    }
    // Obsidian-style selection: keep `.ol-rendered` in the DOM during mouse drags so
    // native browser text selection works seamlessly within a line OR across any
    // number of paragraphs and bullet points; only a plain click enters `<textarea>`.
    const root = e.currentTarget as HTMLElement
    const interactive = !!(e.target as HTMLElement).closest(
      '.cm-wikilink, .cm-entity, .md-link, .cm-tag.clickable, button, a, input, select, textarea, .queryview, .base-embed, .note-embed'
    )
    anchorRef.current = b.id
    dragRef.current = {
      anchor: b.id,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      fromTextarea: false,
      exitedTextarea: false,
      root,
      interactive
    }
    if (selIds.size) setSelIds(new Set())
    if (editingId !== null && editingId !== b.id) setEditingId(null)
  }

  // Clicking the empty space below the last block puts the caret at the end — reusing a
  // trailing empty line if there is one, otherwise adding a fresh paragraph to type in.
  const onTailMouseDown = (e: React.MouseEvent): void => {
    e.preventDefault()
    if (selIds.size) setSelIds(new Set())
    const last = blocks[blocks.length - 1]
    if (last && last.text === '' && last.type !== 'code' && last.type !== 'table') {
      setEditingId(last.id)
      pendingCaret.current = { id: last.id, pos: 'end' }
      return
    }
    const fresh = makeBlock({ type: 'paragraph', text: '' })
    pendingCaret.current = { id: fresh.id, pos: 'start' }
    setEditingId(fresh.id)
    commit([...cloneBlocks(blocks), fresh])
  }

  const onContainerKeyDown = (e: React.KeyboardEvent): void => {
    if (isComposing(e)) return
    const mod = e.metaKey || e.ctrlKey
    if (mod && e.key === ';') return e.preventDefault(), insertTimestamp()
    if (mod && (e.key === 'f' || e.key === 'F')) return e.preventDefault(), openFind()
    if (mod && (e.key === 'g' || e.key === 'G'))
      return e.preventDefault(), stepMatch(e.shiftKey)
    if (mod && (e.key === 'z' || e.key === 'Z')) return e.preventDefault(), void (e.shiftKey ? redo() : undo())
    if (mod && e.key === 'y') return e.preventDefault(), redo()
    if (mod && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown'))
      return e.preventDefault(), foldAllInView(e.key === 'ArrowUp')
    if (selIds.size === 0) return
    if (e.key === 'Escape') return setSelIds(new Set())
    if (e.key === 'Backspace' || e.key === 'Delete') return e.preventDefault(), deleteSelected()
    if (e.key === 'Tab') return e.preventDefault(), shiftSelected(e.shiftKey ? -1 : 1)
    if (mod && (e.key === 'c' || e.key === 'x')) return e.preventDefault(), copySelected(e.key === 'x')
    if (mod && (e.key === 'a' || e.key === 'A')) return e.preventDefault(), selectAll() // ⌘⇧A / ⌘A
    if (e.key === 'Enter') return e.preventDefault(), enterEditFromSelection()
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault()
      const dir = e.key === 'ArrowUp' ? -1 : 1
      if (mod && e.shiftKey) moveSelected(dir) // ⌘⇧↑/↓ — move blocks
      else if (mod) foldSelected(dir) // ⌘↑ collapse / ⌘↓ expand
      else if (e.altKey || e.shiftKey) extendSelection(dir) // ⌥↑/↓ (or ⇧) — extend
      else navigateSelection(dir) // plain ↑/↓ — move highlight
    }
  }

  // Obsidian-style mouse selection + document-level copy/cut/paste:
  // - Dragging across rendered blocks keeps native browser `window.getSelection()`
  //   intact across any number of paragraphs, headings, and bullets (so macOS ⌘C /
  //   Edit → Copy / right-click Copy are always natively enabled by Chromium).
  // - If a drag starts inside an active `<textarea>` and crosses into another block,
  //   we exit edit mode and extend native DOM selection from the start point.
  // - Plain click without dragging enters `<textarea>` at the clicked character offset.
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      const drag = dragRef.current
      if (!drag) return
      if (e.buttons === 0) {
        dragRef.current = null
        return
      }
      if (!drag.moved && Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) >= 4) {
        drag.moved = true
      }
      if (!drag.moved) return
      if (drag.fromTextarea) {
        const hit = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest(
          '[data-block-id]'
        ) as HTMLElement | null
        const overId = hit ? Number(hit.dataset.blockId) : drag.anchor
        if (!drag.exitedTextarea && overId !== drag.anchor) {
          drag.exitedTextarea = true
          setEditingId(null)
        }
        if (drag.exitedTextarea) {
          const doc = document as Document & {
            caretRangeFromPoint?: (x: number, y: number) => Range | null
          }
          if (doc.caretRangeFromPoint) {
            const r1 = doc.caretRangeFromPoint(drag.startX, drag.startY)
            const r2 = doc.caretRangeFromPoint(e.clientX, e.clientY)
            const sel = window.getSelection()
            if (sel && r1 && r2) {
              sel.setBaseAndExtent(r1.startContainer, r1.startOffset, r2.startContainer, r2.startOffset)
            }
          }
        }
      }
    }
    const onUp = (e: MouseEvent): void => {
      const drag = dragRef.current
      dragRef.current = null
      if (!drag || drag.fromTextarea) return
      const domSel = window.getSelection()
      if (domSel && !domSel.isCollapsed) {
        // Keep the user's native single- or multi-block highlight intact for ⌘C / right-click Copy.
        return
      }
      if (!drag.moved && !drag.interactive && drag.root && drag.root.isConnected) {
        const cur = blocksRef.current
        const blk = cur[indexOfBlock(cur, drag.anchor)]
        if (!blk) return
        const { text: renderedTxt, offset: off } = renderedTextAndOffset(drag.root, e.clientX, e.clientY)
        const rawOff = off === null ? null : (renderedToRawOffset(blk.text, renderedTxt, off) ?? off)
        pendingCaret.current = { id: blk.id, pos: rawOff === null ? 'end' : Math.min(rawOff, blk.text.length) }
        justMountedClickRef.current = { id: blk.id, time: Date.now(), x: e.clientX, y: e.clientY }
        setEditingId(blk.id)
      }
    }
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
    return () => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
    }
  }, [])

  // Document-level copy / cut / paste scoped to this outliner so ⌘C / ⌘X / ⌘V,
  // macOS Edit → Copy/Cut/Paste, and right-click Copy always work even when
  // `document.activeElement` is `document.body` after a rendered-prose mouse drag.
  useEffect(() => {
    const extractRangeClip = (
      range: Range,
      cut: boolean
    ): {
      plain: string
      html: string
      rawMd: string
      clipBlocks: Block[] | null
      cutNext: Block[] | null
    } | null => {
      const host = outlinerRef.current
      if (!host || !range.intersectsNode(host)) return null
      const cur = blocksRef.current
      const rowEls = [...host.querySelectorAll<HTMLElement>('[data-block-id]')].filter((el) =>
        range.intersectsNode(el)
      )
      if (!rowEls.length) return null

      type Hit = {
        block: Block
        idx: number
        full: boolean
        rawStart: number
        rawEnd: number
        wholeOrBullet: boolean
      }
      const hits: Hit[] = []
      for (let k = 0; k < rowEls.length; k++) {
        const rowEl = rowEls[k]
        const id = Number(rowEl.dataset.blockId)
        const idx = indexOfBlock(cur, id)
        if (idx < 0) continue
        const b = cur[idx]
        if (b.type === 'code' || b.type === 'table') {
          if (rowEls.length === 1) return null // let native text selection inside a single code/table copy verbatim
          hits.push({ block: b, idx, full: true, rawStart: 0, rawEnd: b.text.length, wholeOrBullet: true })
          continue
        }
        const renderedEl = rowEl.querySelector<HTMLElement>('.ol-rendered')
        if (!renderedEl) continue
        const span = selectedRenderedSpan(renderedEl, range)
        if (!span) continue
        // Skip boundary rows where the selection merely touched offset 0 / end with 0 chars
        if (rowEls.length > 1 && span.start === span.end && span.text.length > 0) continue
        const rawStart =
          span.start <= 0 ? 0 : (renderedToRawOffset(b.text, span.text, span.start) ?? span.start)
        const rawEnd =
          span.end >= span.text.length
            ? b.text.length
            : (renderedToRawOffset(b.text, span.text, span.end) ?? span.end)
        const full = rawStart <= 0 && rawEnd >= b.text.length
        const wholeOrBullet = full || span.startedBefore
        hits.push({
          block: b,
          idx,
          full,
          rawStart: Math.max(0, Math.min(rawStart, b.text.length)),
          rawEnd: Math.max(0, Math.min(rawEnd, b.text.length)),
          wholeOrBullet
        })
      }
      if (!hits.length) return null

      // Partial inline phrase within a single block (e.g. highlighting 3 words in a bullet).
      if (hits.length === 1 && !hits[0].wholeOrBullet) {
        const h = hits[0]
        const rawSlice = h.block.text.slice(h.rawStart, h.rawEnd)
        if (!rawSlice) return null
        let cutNext: Block[] | null = null
        if (cut) {
          cutNext = cur.slice()
          cutNext[h.idx] = {
            ...h.block,
            text: h.block.text.slice(0, h.rawStart) + h.block.text.slice(h.rawEnd)
          }
        }
        return {
          plain: markdownToCleanPlain(rawSlice),
          html: inlineMarkdownToHtml(rawSlice),
          rawMd: rawSlice,
          clipBlocks: null,
          cutNext
        }
      }

      // One full bullet/block OR any multi-block span → structured blocks export.
      const sliced = hits.map((h, i) => {
        if (h.full || (i > 0 && i < hits.length - 1)) return { ...h.block }
        if (i === 0 && hits.length > 1) return { ...h.block, text: h.block.text.slice(h.rawStart) }
        if (i === hits.length - 1 && hits.length > 1) return { ...h.block, text: h.block.text.slice(0, h.rawEnd) }
        return { ...h.block, text: h.block.text.slice(h.rawStart, h.rawEnd) }
      })
      const { plain, html, rawMd, clipBlocks } = blocksToClipboard(sliced, cut)
      let cutNext: Block[] | null = null
      if (cut) {
        const drop = new Set<number>()
        const next = cur.slice()
        if (hits.length === 1) {
          const h = hits[0]
          if (h.full) drop.add(h.idx)
          else next[h.idx] = { ...h.block, text: h.block.text.slice(0, h.rawStart) + h.block.text.slice(h.rawEnd) }
        } else {
          const first = hits[0]
          const last = hits[hits.length - 1]
          for (let k = 1; k < hits.length - 1; k++) drop.add(hits[k].idx)
          if (first.rawStart === 0 && last.rawEnd >= last.block.text.length) {
            drop.add(first.idx)
            drop.add(last.idx)
          } else {
            next[first.idx] = {
              ...first.block,
              text: first.block.text.slice(0, first.rawStart) + last.block.text.slice(last.rawEnd)
            }
            drop.add(last.idx)
          }
        }
        const filtered = next.filter((_, i) => !drop.has(i))
        cutNext = filtered.length ? filtered : [makeBlock()]
      }
      return { plain, html, rawMd, clipBlocks, cutNext }
    }

    const handleCopyOrCut = (e: ClipboardEvent, cut: boolean): void => {
      if (e.defaultPrevented) return
      const host = outlinerRef.current
      if (!host) return
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('input, textarea, [contenteditable="true"]')) return

      if (selIdsRef.current.size > 0 && (host.contains(active) || window.getSelection()?.containsNode(host, true))) {
        e.preventDefault()
        copySelected(cut, e.clipboardData)
        return
      }

      const domSel = window.getSelection()
      if (!domSel || domSel.isCollapsed || domSel.rangeCount === 0) return
      const range = domSel.getRangeAt(0)
      if (!host.contains(range.commonAncestorContainer) && !range.intersectsNode(host)) return
      const extracted = extractRangeClip(range, cut)
      if (!extracted) return
      e.preventDefault()
      if (extracted.clipBlocks) blockClip.set(extracted.clipBlocks, extracted.plain)
      e.clipboardData?.setData('text/plain', extracted.plain)
      if (extracted.html) e.clipboardData?.setData('text/html', extracted.html)
      e.clipboardData?.setData('application/x-verso-md', extracted.rawMd)
      if (cut && extracted.cutNext) {
        domSel.removeAllRanges()
        setSelIds(new Set())
        setEditingId(null)
        commitRef.current(extracted.cutNext)
      }
    }

    const onDocCopy = (e: ClipboardEvent): void => handleCopyOrCut(e, false)
    const onDocCut = (e: ClipboardEvent): void => handleCopyOrCut(e, true)
    const onDocPaste = (e: ClipboardEvent): void => {
      if (e.defaultPrevented || editingIdRef.current !== null) return
      const host = outlinerRef.current
      if (!host) return
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('input, textarea, [contenteditable="true"]')) return
      const insideThis = !!active && host.contains(active)
      const isSoleMainEditor =
        toolbar === 'always' &&
        useStore.getState().activePath === path &&
        !active?.closest('.outliner')
      if (!insideThis && !isSoleMainEditor) return

      const cur = blocksRef.current
      const idxs = selectedIndices()
      const afterId = idxs.length ? cur[idxs[idxs.length - 1]].id : (cur[cur.length - 1]?.id ?? -1)
      if (tryPasteBlocks(e, afterId)) {
        e.preventDefault()
        return
      }
      const versoMd = e.clipboardData?.getData('application/x-verso-md') ?? ''
      const rawText = versoMd || (e.clipboardData?.getData('text/plain') ?? '')
      const html = versoMd ? '' : (e.clipboardData?.getData('text/html') ?? '')
      const text = htmlToMarkdown(html, rawText) ?? rawText
      const parsed = parseBlocks(text).blocks
      if (parsed.length) {
        e.preventDefault()
        pasteBlocks(afterId, parsed)
      }
    }

    document.addEventListener('copy', onDocCopy)
    document.addEventListener('cut', onDocCut)
    document.addEventListener('paste', onDocPaste)
    return () => {
      document.removeEventListener('copy', onDocCopy)
      document.removeEventListener('cut', onDocCut)
      document.removeEventListener('paste', onDocPaste)
    }
    // Uses refs for live blocks/selection; rebinds only if path/toolbar change.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handlers read live state via refs
  }, [path, toolbar])


  // Smart link title: after a bare URL is pasted into an otherwise-empty block, fetch the
  // page title and upgrade it to `[Title](url)`. Only acts if the block is still just the
  // URL (so it never disturbs text you went on to type), and reads live blocks via the ref.
  const smartTitlePaste = (blockId: number, url: string): void => {
    if (!useStore.getState().smartLinkTitles) return // privacy toggle (Settings)
    void window.verso.fetchTitle(url).then((title) => {
      if (!title) return
      const cur = blocksRef.current
      const idx = indexOfBlock(cur, blockId)
      if (idx < 0 || cur[idx].text.trim() !== url) return
      const md = `[${title.replace(/[[\]]/g, '')}](${url})`
      const next = cloneBlocks(cur)
      next[idx] = { ...next[idx], text: md }
      undoStack.current.push({ blocks: cur, sel: null })
      redoStack.current = []
      lastCoalesceKey.current = null
      const body = serializeBlocks(next, '')
      lastBodyRef.current = body
      setBlocks(next)
      useStore.getState().setNoteBody(path, body)
      if (editingId === blockId) pendingCaret.current = { id: blockId, pos: md.length }
    })
  }

  /** The block id of the embed for video `key` in this note, or null. */
  const findVideoBlockId = (key: string): number | null => {
    for (const b of blocks) {
      const t = b.text.trim()
      const vm = t.match(/^\{\{video\s+(\S+)\}\}$/i)
      const url = vm ? vm[1] : /^https?:\/\/\S+$/.test(t) ? t : null
      const v = url ? parseVideoUrl(url) : null
      if (v && videoKey(v) === key) return b.id
    }
    return null
  }

  // Keyboard shortcut (⌘/Ctrl+;): stamp the current play time of the video you're watching.
  // If you're typing in a block it inserts the link at the caret (so you can keep typing);
  // otherwise it appends a timestamped note under the video, like the embed button.
  const insertTimestamp = (): void => {
    const key = activePlayerKey()
    if (!key) return
    const seconds = Math.floor(currentTime(key) ?? 0)
    if (editingId != null) {
      const ta = taRefs.current.get(editingId)
      const blk = blocks.find((b) => b.id === editingId)
      if (ta && blk) {
        const link = `[${formatTimestamp(seconds)}](video-seek:${key}:${seconds}) `
        const next = blk.text.slice(0, ta.selectionStart) + link + blk.text.slice(ta.selectionEnd)
        pendingCaret.current = { id: editingId, pos: ta.selectionStart + link.length }
        replaceText(editingId, next)
        return
      }
    }
    const vb = findVideoBlockId(key)
    if (vb != null) addVideoTimestamp(vb, key, seconds)
  }

  // Insert a timestamped note under a video embed: a clickable [m:ss](video-seek:…) link
  // that seeks the player, leaving the caret after it so you can type the note.
  const addVideoTimestamp = (videoBlockId: number, key: string, seconds: number): void => {
    const vIdx = indexOfBlock(blocks, videoBlockId)
    if (vIdx < 0) return
    const link = `[${formatTimestamp(seconds)}](video-seek:${key}:${seconds}) `
    const vLevel = blocks[vIdx].level

    // (3) If the caret is already on an empty bullet, fill that one instead of adding another.
    if (editingId != null) {
      const ci = indexOfBlock(blocks, editingId)
      if (ci >= 0 && blocks[ci].text.trim() === '') {
        const next = cloneBlocks(blocks)
        next[ci] = { ...next[ci], type: 'bullet', text: link }
        pendingCaret.current = { id: blocks[ci].id, pos: 'end' }
        commit(next)
        return
      }
    }

    // (2) Otherwise append below the notes already attached to this video (newest at the
    //     bottom), skipping past the contiguous run of timestamp notes / empty bullets.
    const isNote = (b: Block): boolean =>
      b.level >= vLevel && (b.text.trim() === '' || /\]\(video-seek:/.test(b.text))
    let end = vIdx + 1
    while (end < blocks.length && isNote(blocks[end])) end++
    const next = cloneBlocks(blocks)
    const block = makeBlock({ type: 'bullet', level: vLevel, text: link })
    next.splice(end, 0, block)
    setEditingId(block.id)
    pendingCaret.current = { id: block.id, pos: 'end' }
    commit(next)
  }

  // ---- ops (flat, immutable) ----
  const patchById = (id: number, patch: Partial<Block>, caret?: CaretPos, coalesceKey?: string): void => {
    // Always read `blocksRef.current` (not the render closure `blocks`): rapid events
    // firing before React commits a re-render (e.g. fast checkbox clicks) would
    // otherwise clone the previous render's array and revert the earlier toggle.
    const cur = blocksRef.current
    const idx = indexOfBlock(cur, id)
    if (idx < 0) return
    const next = cur.slice()
    next[idx] = { ...next[idx], ...patch }
    if (caret !== undefined) pendingCaret.current = { id, pos: caret }
    commit(next, coalesceKey)
  }

  // Typing edit — coalesces within the current word (see `coalesceGen`).
  const setText = (id: number, text: string): void =>
    patchById(id, { text }, undefined, `text:${id}#${coalesceGen.current}`)

  // One-off text replacement (bold, bracket-wrap, completions) — always its own undo
  // step. Set `pendingCaret` before calling if you need to place the caret/selection.
  const replaceText = (id: number, text: string): void => patchById(id, { text }, undefined, `op:${++opSeq.current}`)

  // In-note find & replace (⌘F). Declared here because it needs `commit` and
  // `replaceText`; hook ORDER is what React cares about, not position in the body.
  const {
    find,
    setFind,
    matches,
    activeMatch,
    barStyle,
    inputRef: findInputRef,
    openFind,
    closeFind,
    stepMatch,
    replaceCurrent,
    replaceAll,
    onFindKeyDown
  } = useFindReplace({
    path,
    blocks,
    setBlocks,
    setEditingId,
    pendingCaret,
    outlinerRef,
    commit,
    replaceText
  })

  /** Toggle an inline markdown wrapper (bold/italic/strike/highlight/code/wikilink)
   *  around the focused textarea's selection: unwrap when the markers are already there
   *  (just outside or inside the selection), wrap otherwise. The selection is kept so
   *  toolbar styles can stack (bold, then italic). Used by the toolbar and ⌘B/⌘I/⌘E. */
  const applyInline = (open: string, close = open): void => {
    if (editingId == null) return
    const ta = taRefs.current.get(editingId)
    const b = blocks.find((x) => x.id === editingId)
    if (!ta || !b || b.type === 'code' || b.type === 'table') return
    const val = ta.value
    const start = ta.selectionStart
    const end = ta.selectionEnd
    const sel = val.slice(start, end)
    if (start >= open.length && val.slice(start - open.length, start) === open && val.slice(end, end + close.length) === close) {
      // Markers sit just outside the selection → remove them.
      pendingCaret.current = { id: editingId, pos: start - open.length, end: end - open.length }
      replaceText(editingId, val.slice(0, start - open.length) + sel + val.slice(end + close.length))
    } else if (sel.length >= open.length + close.length && sel.startsWith(open) && sel.endsWith(close)) {
      // The selection includes the markers → strip them.
      const inner = sel.slice(open.length, sel.length - close.length)
      pendingCaret.current = { id: editingId, pos: start, end: start + inner.length }
      replaceText(editingId, val.slice(0, start) + inner + val.slice(end))
    } else if (sel) {
      pendingCaret.current = { id: editingId, pos: start + open.length, end: end + open.length }
      replaceText(editingId, val.slice(0, start) + open + sel + close + val.slice(end))
    } else {
      // No selection: insert empty markers with the caret between them.
      pendingCaret.current = { id: editingId, pos: start + open.length }
      replaceText(editingId, val.slice(0, start) + open + close + val.slice(end))
    }
  }

  /** Toolbar block-type toggles on the editing block: heading level, bullet, numbered, todo.
   *  Re-applying the block's current kind reverts it to a plain paragraph. */
  const setBlockKind = (kind: 1 | 2 | 3 | 'bullet' | 'ordered' | 'task' | 'quote'): void => {
    if (editingId == null) return
    const b = blocks.find((x) => x.id === editingId)
    if (!b || b.type === 'code' || b.type === 'table') return
    const caret: CaretPos = taRefs.current.get(editingId)?.selectionStart ?? 'end'
    const toParagraph: Partial<Block> = { type: 'paragraph', level: 0, ordered: undefined, checked: undefined }
    if (kind === 'quote') {
      if (b.type === 'quote') patchById(b.id, toParagraph, caret)
      else patchById(b.id, { type: 'quote', level: 0, ordered: undefined, checked: undefined }, caret)
    } else if (kind === 'bullet' || kind === 'ordered' || kind === 'task') {
      const type = kind === 'ordered' ? 'bullet' : kind
      const ordered = kind === 'ordered' ? true : undefined
      const same = b.type === type && (type !== 'bullet' || !!b.ordered === !!ordered)
      if (same) patchById(b.id, toParagraph, caret)
      else
        patchById(
          b.id,
          { type, level: isList(b) ? b.level : 0, ordered, checked: kind === 'task' ? false : undefined },
          caret
        )
    } else if (b.type === 'heading' && b.level === kind) {
      patchById(b.id, toParagraph, caret)
    } else {
      patchById(b.id, { type: 'heading', level: kind, ordered: undefined, checked: undefined }, caret)
    }
  }

  /** Right-click a row → corrections for the misspelled word under the pointer.
   *  The rendered view routes this through the misspelled span's own handler;
   *  while EDITING there are no spans to click (the text is a textarea), so
   *  hit-test the pointer against the underline layer's spans, which sit at
   *  exactly the same coordinates as the words they underline. Anything else
   *  falls through to the browser's own menu. */
  const onRowContextMenu = (b: Block, e: React.MouseEvent): void => {
    if (selWithSubtrees.has(b.id)) {
      e.preventDefault()
      setBlockMenu({ x: e.clientX, y: e.clientY })
      return
    }
    if (b.type === 'code' || b.type === 'table') return
    if (!spellcheckOn || editingId !== b.id) return
    const hit = spellSpanAt(b.id, e.clientX, e.clientY)
    if (!hit) return
    e.preventDefault()
    openSpellMenu(b.id, hit.word, e.clientX, e.clientY, hit.start)
  }

  /** The misspelled word under (x, y) in the editing block, if any. The mirror
   *  layer is `pointer-events: none`, so this measures its spans directly rather
   *  than asking the document what was clicked. */
  const spellSpanAt = (
    blockId: number,
    x: number,
    y: number
  ): { word: string; start: number } | null => {
    const ta = taRefs.current.get(blockId)
    const layer = ta?.parentElement?.querySelector('.spell-layer')
    if (!layer) return null
    for (const el of layer.querySelectorAll<HTMLElement>('.spell-hit')) {
      for (const r of el.getClientRects()) {
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
          return { word: el.dataset.word ?? el.textContent ?? '', start: Number(el.dataset.start ?? -1) }
        }
      }
    }
    return null
  }

  const insertAfter = (id: number, before: string, after: string): void => {
    const next = cloneBlocks(blocks)
    const idx = indexOfBlock(next, id)
    if (idx < 0) return
    const cur = next[idx]
    const [, secEnd] = childrenRange(next, idx)
    const hasKids = secEnd > idx + 1
    // Where the new line goes (Logseq semantics):
    // - collapsed parent → next sibling AFTER the whole hidden subtree (never dive
    //   into or re-parent the folded children);
    // - expanded list parent with children → new FIRST CHILD;
    // - the zoomed-in root also nests one deeper (a same-level sibling would land
    //   outside the zoom scope and be invisible);
    // - otherwise → next sibling right below.
    const foldedAway = cur.collapsed && hasKids
    const childOfZoom = id === zoomId && isList(cur)
    const asChild = isList(cur) && !foldedAway && (hasKids || childOfZoom)
    const insertIdx = foldedAway ? secEnd : idx + 1
    const childLevel = cur.level + 1
    let fresh: Block
    if (cur.type === 'heading') {
      // Splitting a heading: each non-empty side stays a heading; an empty side (e.g.
      // pressing Enter at the very start or end) becomes a plain paragraph. This keeps
      // the heading text styled and moves it down instead of stranding an empty heading.
      next[idx] = before ? { ...cur, text: before } : { ...cur, type: 'paragraph', level: 0, text: '' }
      fresh = after
        ? makeBlock({ type: 'heading', level: cur.level, text: after })
        : makeBlock({ type: 'paragraph', text: after })
    } else {
      next[idx] = { ...cur, text: before }
      fresh =
        cur.type === 'bullet'
          ? makeBlock({ type: 'bullet', ordered: cur.ordered, level: asChild ? childLevel : cur.level, text: after })
          : cur.type === 'task'
            ? makeBlock({ type: 'task', level: asChild ? childLevel : cur.level, checked: false, text: after })
            : makeBlock({ type: 'paragraph', text: after })
    }
    next.splice(insertIdx, 0, fresh)
    pendingCaret.current = { id: fresh.id, pos: 'start' }
    setEditingId(fresh.id)
    commit(next)
  }

  // While zoomed into a list item, the view only shows that item's deeper descendants,
  // so nothing may outdent to (or below) the zoom root's level — that would pop it out of
  // the zoomed pane and strand it. The minimum level allowed inside the current zoom.
  const zoomMinLevel = (): number => {
    if (zoomId == null) return 0
    const zb = blocks[indexOfBlock(blocks, zoomId)]
    return zb && isList(zb) ? zb.level + 1 : 0
  }

  // Shift a list item AND its descendants by `delta` levels (Logseq-style: children
  // move with the parent), in place — never repositioned.
  const shiftSubtree = (id: number, delta: -1 | 1, caret: number): void => {
    const idx = indexOfBlock(blocks, id)
    const b = blocks[idx]
    if (!b || !isList(b)) return
    let expandIdx = -1
    if (delta === 1) {
      // Can only indent one past the item *visibly* above. (The raw previous block may
      // be a hidden child of a collapsed subtree — capping on it allows runaway nesting.)
      const vis = visibleBlocks(blocks)
      const vi = vis.findIndex((v) => v.index === idx)
      const prev = vi > 0 ? vis[vi - 1] : undefined
      const max = prev && isList(prev.block) ? prev.block.level + 1 : 0
      if (b.level + 1 > max) return
      // Becoming a child of a collapsed item would hide the subtree — expand it.
      if (prev && prev.block.collapsed && b.level === prev.block.level) expandIdx = prev.index
    } else if (b.level <= zoomMinLevel()) return
    const [, e] = childrenRange(blocks, idx)
    const next = cloneBlocks(blocks)
    for (let k = idx; k < e; k++) if (isList(next[k])) next[k] = { ...next[k], level: next[k].level + delta }
    if (expandIdx >= 0) next[expandIdx] = { ...next[expandIdx], collapsed: false }
    pendingCaret.current = { id, pos: caret }
    commit(next)
  }
  const indent = (id: number, caret: number): void => shiftSubtree(id, 1, caret)
  const outdent = (id: number, caret: number): void => shiftSubtree(id, -1, caret)

  const mergeUp = (id: number): void => {
    const idx = indexOfBlock(blocks, id)
    const b = blocks[idx]
    if (!b) return
    // Backspace at start: outdent a nested item, un-style a styled one, else merge.
    if (isList(b) && b.level > 0) return outdent(id, 0)
    if (b.type !== 'paragraph') {
      return patchById(id, { type: 'paragraph', level: 0, checked: undefined, ordered: undefined }, 0)
    }
    const vis = visibleBlocks(blocks)
    const vi = vis.findIndex((v) => v.block.id === id)
    if (vi <= 0) return
    const prevId = vis[vi - 1].block.id
    const next = cloneBlocks(blocks)
    const pIdx = indexOfBlock(next, prevId)
    const cIdx = indexOfBlock(next, id)
    // Never glue paragraph text onto a code/table body — it corrupts the block
    // (e.g. `| a | b |hello`). If the paragraph is empty, delete it and step into
    // the block above; otherwise just move the caret there and keep both blocks.
    if (next[pIdx].type === 'code' || next[pIdx].type === 'table') {
      if (next[cIdx].text === '') {
        next.splice(cIdx, 1)
        setEditingId(prevId)
        pendingCaret.current = { id: prevId, pos: 'end' }
        commit(next)
      } else {
        setEditingId(prevId)
        pendingCaret.current = { id: prevId, pos: 'end' }
      }
      return
    }
    const joinPos = next[pIdx].text.length
    next[pIdx] = { ...next[pIdx], text: next[pIdx].text + next[cIdx].text }
    next.splice(cIdx, 1)
    pendingCaret.current = { id: prevId, pos: joinPos }
    setEditingId(prevId)
    commit(next)
  }

  // Move a block and its descendants up/down one sibling (carries children; swaps
  // whole subtrees via moveUnit, so it never interleaves into a neighbour's children).
  const move = (id: number, dir: -1 | 1, caret: number): void => {
    const idx = indexOfBlock(blocks, id)
    if (idx < 0) return
    const [, e] = childrenRange(blocks, idx)
    const next = moveUnit(blocks, idx, e, dir)
    if (!next) return
    pendingCaret.current = { id, pos: caret }
    commit(next)
  }

  const toggleCollapse = (id: number): void => {
    const cur = blocksRef.current
    const idx = indexOfBlock(cur, id)
    if (idx < 0 || !foldableAt(cur, idx)) return
    patchById(id, { collapsed: !cur[idx].collapsed })
  }

  const toggleTask = (id: number): void => {
    const cur = blocksRef.current
    const b = cur[indexOfBlock(cur, id)]
    if (b?.type === 'task') patchById(id, { checked: !b.checked })
  }

  const focusAdjacent = (id: number, dir: -1 | 1, pos: CaretPos): void => {
    const vis = visibleBlocks(blocks)
    const vi = vis.findIndex((v) => v.block.id === id)
    const target = vis[vi + dir]
    if (!target) return
    setEditingId(target.block.id)
    pendingCaret.current = { id: target.block.id, pos }
  }

  // ---- assets ----
  const insertAssetBlocks = (afterId: number, mds: string[]): void => {
    if (!mds.length) return
    // blocksRef, not the render closure: this runs after `await saveAsset` — words
    // typed during the await must not be reverted by a stale snapshot.
    const next = cloneBlocks(blocksRef.current)
    const idx = indexOfBlock(next, afterId)
    const fresh = mds.map((md) => makeBlock({ type: 'paragraph', text: md }))
    if (idx >= 0) next.splice(idx + 1, 0, ...fresh)
    else next.push(...fresh)
    commitRef.current(next) // latest commit closure — the render one may be stale too
  }
  const handleFiles = async (files: FileList, afterId: number): Promise<void> => {
    const mds: string[] = []
    for (const file of Array.from(files)) {
      try {
        const rel = await window.verso.saveAsset(file.name, await fileToBase64(file))
        if (rel) mds.push(file.type.startsWith('image/') ? `![${file.name}](${rel})` : `[${file.name}](${rel})`)
      } catch (err) {
        console.error(`Failed to save asset ${file.name}:`, err)
      }
    }
    if (mds.length) insertAssetBlocks(afterId, mds)
  }

  // ---- autocomplete (`[[` page links) ----
  // When two notes share a name, a bare [[Name]] is ambiguous (it resolves to the
  // shortest path), so we insert the full path for the colliding ones and always
  // show the folder in the dropdown to tell them apart.
  const acItems = (state: AcState): AcSuggestion[] => {
    const q = state.query.toLowerCase()
    if (state.kind === 'slash-menu') {
      // Match the COMMAND as well as its label: what you type after `/` is the
      // command name, and a label that reads well rarely contains it verbatim
      // (`/todo` never matched "To-do"; `/query` stopped matching once its label
      // was reworded).
      return SLASH_COMMANDS.filter(
        (c) => c.cmd.toLowerCase().includes(q) || c.label.toLowerCase().includes(q)
      ).map((c) => ({
        key: c.cmd,
        label: c.label,
        icon: c.icon,
        cmd: c.cmd
      }))
    }
    if (state.kind === 'slash-template') {
      const list = templates
        .filter((t) => t.name.toLowerCase().includes(q))
        .slice(0, 8)
        .map((t) => ({ key: t.path, label: t.name, icon: '▤', tplPath: t.path }))
      return list.length ? list : [{ key: '__none__', label: 'No templates — add .md files to Templates/', icon: '▤' }]
    }
    if (state.kind === 'tag') {
      // Supertags first (typed tags — completing one applies its field schema),
      // then the vault's plain tags.
      const stHits: AcSuggestion[] = [...supertagIndex.values()]
        .filter((st) => st.tag.includes(q) || st.name.toLowerCase().includes(q))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 6)
        .map((st) => {
          const n = resolveFields(st.tag, supertagIndex).length
          return {
            key: `st:${st.tag}`,
            label: st.name,
            icon: '▤',
            sub: n === 1 ? '1 field' : `${n} fields`,
            tag: st.name
          }
        })
      const plain = new Set<string>()
      for (const note of Object.values(parsed)) {
        for (const t of note.tags) if (!supertagIndex.has(normTag(t))) plain.add(t)
      }
      const tagHits: AcSuggestion[] = [...plain]
        .filter((t) => t.toLowerCase().includes(q))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 8)
        .map((t) => ({ key: `tag:${t}`, label: t, icon: '#', tag: t }))
      const rows = [...stHits, ...tagHits].slice(0, 9)
      // Offer to mint a definition note for the typed name. The row does two jobs —
      // create a brand-new tag, or give an existing plain tag its first schema — so
      // label it for whichever it actually is ("New tag" on a tag you already use
      // reads as a mistake).
      const name = state.query.trim()
      if (name && !supertagIndex.has(normTag(name))) {
        const known = [...plain].some((t) => normTag(t) === normTag(name))
        rows.push({
          key: '__new_st__',
          label: known ? `Add a schema to “${name}”` : `New tag “${name}”`,
          icon: '＋',
          createTag: name
        })
      }
      return rows
    }
    // Natural-language dates first: `[[tomo`, `[[next friday`, `[[3 days ago` →
    // the resolved daily note (inserting the ISO name, which navigates as a
    // journal day whether or not the note exists yet).
    const dateHits: AcSuggestion[] = dateSuggestions(state.query).map((d) => ({
      key: `date:${d.iso}`,
      label: d.label,
      icon: '☼',
      sub: `${formatLong(d.iso)} — daily note`,
      insert: d.iso
    }))
    const nameCounts = new Map<string, number>()
    for (const f of files) nameCounts.set(f.name.toLowerCase(), (nameCounts.get(f.name.toLowerCase()) ?? 0) + 1)
    const fileHits = files
      .filter((f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q))
      .slice(0, 8)
      .map((f) => {
        const ambiguous = (nameCounts.get(f.name.toLowerCase()) ?? 0) > 1
        return {
          key: f.path,
          label: f.name,
          icon: '[[ ]]',
          sub: dirname(f.path),
          excerpt: parsed[f.path]?.excerpt,
          insert: ambiguous ? stripMd(f.path) : f.name
        }
      })
    // Frontmatter aliases that match — inserting the alias links via the alias index.
    const aliasHits: AcSuggestion[] = index
      .aliasList()
      .filter((a) => a.alias.toLowerCase().includes(q))
      .slice(0, 4)
      .map((a) => ({ key: `alias:${a.alias}`, label: a.alias, icon: '[[ ]]', sub: `→ ${a.name}`, insert: a.alias }))
    return [...dateHits, ...fileHits, ...aliasHits].slice(0, 10)
  }
  // Recomputed only when the popup or its inputs change; onKeyDown and the row popup
  // both read this instead of re-scanning all files on every render.
  // Keyed on what the LIST depends on (block, query, kind) — not `ac` itself, whose
  // `index` (the highlighted row) changes on every ArrowDown and re-ran the scan.
  const acKey = ac ? `${ac.id}\0${ac.kind}\0${ac.query}` : ''
  // eslint-disable-next-line react-hooks/exhaustive-deps -- acKey stands in for ac
  const acList = useMemo(() => (ac ? acItems(ac) : []), [acKey, files, templates, parsed, index])

  const applyItem = (id: number, item: AcSuggestion): void => {
    if (item.cmd) return runSlash(id, item.cmd)
    if (item.tplPath) return void insertTemplate(id, item.tplPath)
    if (item.tag !== undefined || item.createTag !== undefined) {
      // Complete the trailing `#partial` to `#Tag ` — behaving exactly as if typed,
      // including the `<name> #<supertag> ` auto-entity rewrite. A createTag row also
      // mints the supertag's definition note in the background (no navigation).
      const name = item.createTag ?? item.tag!
      const ta = taRefs.current.get(id)
      if (!ta) return
      const before = ta.value.slice(0, ta.selectionStart)
      const after = ta.value.slice(ta.selectionStart)
      const start = before.lastIndexOf('#')
      if (start < 0) return
      const completed = before.slice(0, start) + `#${name} `
      if (item.createTag !== undefined) {
        void useStore.getState().createSupertag(item.createTag, { open: false })
      } else if (tryAutoEntity(id, completed, after)) return
      pendingCaret.current = { id, pos: completed.length }
      setAc(null)
      replaceText(id, completed + after)
      return
    }
    if (item.insert === undefined) return setAc(null) // placeholder row — close so Enter isn't swallowed forever
    const ta = taRefs.current.get(id)
    if (!ta) return
    const pos = ta.selectionStart
    const before = ta.value.slice(0, pos)
    const after = ta.value.slice(pos)
    const start = before.lastIndexOf('[[')
    const newBefore = before.slice(0, start) + `[[${item.insert}]]`
    pendingCaret.current = { id, pos: newBefore.length }
    setAc(null)
    replaceText(id, newBefore + after)
  }

  /** Run a `/` menu command on the block whose text is the `/…` query. */
  const runSlash = (id: number, cmd: string): void => {
    if (cmd === 'template') {
      // Second stage: keep a lone `/` (so typing keeps filtering) and list templates.
      setText(id, '/')
      pendingCaret.current = { id, pos: 1 }
      setAc({ id, query: '', index: 0, kind: 'slash-template' })
      return
    }
    setAc(null)
    if (cmd === 'table') return patchById(id, { type: 'table', text: TABLE_TEMPLATE }, 0)
    if (cmd === 'mermaid')
      return patchById(
        id,
        { type: 'code', lang: 'mermaid', text: MERMAID_TEMPLATE },
        MERMAID_TEMPLATE.length
      )
    if (cmd === 'quote') return patchById(id, { type: 'quote', text: '' }, 0)
    // Caret lands after `[!note] ` so the title is the first thing you type.
    if (cmd === 'callout') return patchById(id, { type: 'quote', text: CALLOUT_TEMPLATE }, CALLOUT_TEMPLATE.length)
    if (cmd === 'math') return patchById(id, { type: 'paragraph', text: MATH_TEMPLATE }, 2)
    if (cmd === 'query') return setQb({ id, initial: '' })
    if (cmd === 'base') return patchById(id, { text: '{{base }}' }, 7)
    // Caret lands inside the brackets, where `[[`-autocomplete takes over.
    if (cmd === 'embed') return patchById(id, { type: 'paragraph', text: '![[]]' }, 3)
    if (cmd === 'todo') return patchById(id, { type: 'task', checked: false, text: '' }, 0)
    if (cmd === 'bullet') return patchById(id, { type: 'bullet', ordered: false, text: '' }, 0)
    if (cmd === 'numbered') return patchById(id, { type: 'bullet', ordered: true, text: '' }, 0)
    if (cmd === 'h1' || cmd === 'h2' || cmd === 'h3')
      return patchById(id, { type: 'heading', level: Number(cmd[1]), text: '' }, 0)
  }

  /** Apply a template to the CURRENT note: merge its properties + insert its body. */
  const insertTemplate = async (id: number, tplPath: string): Promise<void> => {
    setAc(null)
    let raw: string
    try {
      raw = (await window.verso.readNote(tplPath))?.text ?? ''
    } catch (err) {
      console.error(`Failed to read template ${tplPath}:`, err)
      return
    }
    const title = files.find((f) => f.path === path)?.name ?? stripMd(basename(path))
    const applied = applyTemplate(raw, title, new Date())
    const { data: tplFm, body } = parseFrontmatter(applied)
    // Merge the template's frontmatter properties into this note — the note's own
    // existing values win, so re-applying never wipes data you've filled in.
    if (Object.keys(tplFm).length) {
      const noteFm = parseFrontmatter(useStore.getState().texts[path] ?? '').data
      await useStore.getState().setNoteProperties(path, { ...tplFm, ...noteFm }).catch((err) => {
        console.error(`Failed to apply template properties to ${path}:`, err)
      })
    }
    const add = parseBlocks(body).blocks
    // blocksRef, not the render closure: readNote/setNoteProperties awaited above —
    // words typed while the template loaded must not be reverted.
    const next = cloneBlocks(blocksRef.current)
    const idx = indexOfBlock(next, id)
    if (idx < 0) return
    if (!add.length) {
      next[idx] = { ...next[idx], text: '' }
      pendingCaret.current = { id, pos: 'start' }
    } else {
      next.splice(idx, 1, ...add)
      const last = add[add.length - 1]
      pendingCaret.current = { id: last.id, pos: 'end' }
      setEditingId(last.id)
    }
    commitRef.current(next) // latest commit closure — the render one may be stale too
  }

  const onChange = (b: Block, e: React.ChangeEvent<HTMLTextAreaElement>): void => {
    const value = e.target.value
    autoGrow(e.target)
    // `/` opens the slash command menu (Insert template, headings, table, …).
    // The block text stays `/<query>`; selecting a command acts on this block.
    if (b.type === 'paragraph' && /^\/\w*$/.test(value)) {
      const q = value.slice(1)
      setText(b.id, value)
      setAc((prev) =>
        prev && prev.id === b.id && prev.kind !== 'link'
          ? { ...prev, query: q, index: 0 }
          : { id: b.id, query: q, index: 0, kind: 'slash-menu' }
      )
      return
    }
    if (b.type === 'paragraph') {
      const sc = detectShortcut(value)
      if (sc) {
        patchById(b.id, { ...sc.patch, text: value.slice(sc.strip) }, 0)
        setAc(null)
        return
      }
    }
    // Inside a bullet, typing `[ ] ` / `[x] ` turns it into a task (the outline
    // already ate the leading `- `, so detectShortcut never sees it).
    if (b.type === 'bullet') {
      const tm = value.match(/^\[([ xX]?)\]\s/)
      if (tm) {
        patchById(b.id, { type: 'task', checked: tm[1].toLowerCase() === 'x', text: value.slice(tm[0].length) }, 0)
        setAc(null)
        return
      }
    }
    // Supertag auto-entity: typing `<name> #<supertag> ` turns <name> into a typed
    // entity — create/link its note, apply the tag, and leave a [[wikilink]] behind
    // (the tag's meaning now lives on the entity, not in this line).
    if (b.type !== 'code' && !(e.nativeEvent as InputEvent).isComposing) {
      const caret = e.target.selectionStart
      if (tryAutoEntity(b.id, value.slice(0, caret), value.slice(caret))) return
    }
    // Undo granularity: start a new step when switching insert↔delete, and end the
    // step after a whitespace (so each word is undoable on its own).
    const op = value.length > b.text.length ? 'ins' : value.length < b.text.length ? 'del' : 'rep'
    if (op !== lastOp.current) coalesceGen.current++
    lastOp.current = op === 'rep' ? lastOp.current : op
    setText(b.id, value)
    if (op === 'ins' && /\s/.test(value[e.target.selectionStart - 1] ?? '')) coalesceGen.current++
    const upto = value.slice(0, e.target.selectionStart)
    const wl = upto.match(/\[\[([^\]\n]*)$/)
    if (wl) {
      setAc({ id: b.id, query: wl[1], index: 0, kind: 'link' })
      return
    }
    // `#` at the start of a word → tag autocomplete (supertags listed first, badged).
    const tg = b.type !== 'code' ? upto.match(/(^|\s)#([\p{L}\d][\p{L}\d_/-]*)?$/u) : null
    setAc(tg ? { id: b.id, query: tg[2] ?? '', index: 0, kind: 'tag' } : null)
  }

  /** `[[Name]] #<supertag> ` before the caret → leave `[[Name]] ` and create/link
   *  the typed entity. The name must be an explicit link: matching any bare word
   *  before a typed tag turned prose ("finished a great book #books ") into an
   *  entity note called "book". Shared by typing (onChange) and the `#` picker. */
  const tryAutoEntity = (id: number, upto: string, tail: string): boolean => {
    const m = upto.match(/(^|\s)(\[\[[^\]\n]+\]\])[ \t]+#([\p{L}\d][\p{L}\d_/-]*)[ \t]$/u)
    if (!m || !supertagIndex.has(normTag(m[3]))) return false
    const entityName = m[2].replace(/^\[\[|\]\]$/g, '').trim()
    if (!entityName) return false
    const head = upto.slice(0, (m.index ?? 0) + m[1].length)
    const newUpto = `${head}[[${entityName}]] `
    pendingCaret.current = { id, pos: newUpto.length }
    replaceText(id, newUpto + tail)
    setAc(null)
    void ensureEntity(entityName, m[3])
    return true
  }

  const onKeyDown = (b: Block, e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposing(e)) return // the IME owns Enter/arrows/Escape mid-composition
    const ta = e.currentTarget
    const pos = ta.selectionStart
    const val = ta.value
    const mod = e.metaKey || e.ctrlKey

    // ⌘⇧V — paste as-is: flag the upcoming paste to skip markdown→block parsing, then
    // let the native paste run (a textarea pastes plain text, so the result is verbatim).
    if (mod && e.shiftKey && (e.key === 'v' || e.key === 'V')) {
      plainPasteRef.current = true
      return
    }

    // Highlight a phrase + `#` → open the supertag picker for that selection.
    // Only when supertags exist — otherwise let the `#` type normally.
    if (e.key === '#' && ta.selectionStart !== ta.selectionEnd && b.type !== 'code' && !mod && supertagIndex.size > 0) {
      e.preventDefault()
      const raw = val.slice(ta.selectionStart, ta.selectionEnd)
      const start = ta.selectionStart + (raw.length - raw.trimStart().length)
      const end = ta.selectionEnd - (raw.length - raw.trimEnd().length)
      const name = val.slice(start, end)
      if (name) {
        const r = ta.getBoundingClientRect()
        setTagPick({ id: b.id, start, end, text: val, name, x: r.left + 28, y: r.bottom, query: '', index: 0 })
      }
      return
    }

    if (ac && ac.id === b.id) {
      const list = acList
      if (list.length) {
        if (e.key === 'ArrowDown') return e.preventDefault(), setAc({ ...ac, index: (ac.index + 1) % list.length })
        if (e.key === 'ArrowUp') return e.preventDefault(), setAc({ ...ac, index: (ac.index - 1 + list.length) % list.length })
        if (e.key === 'Enter' || e.key === 'Tab') return e.preventDefault(), applyItem(b.id, list[ac.index])
        if (e.key === 'Escape') return e.preventDefault(), setAc(null)
      }
    }

    // Stamp the current video play time (⌘/Ctrl+;) at the caret.
    if (mod && e.key === ';') return e.preventDefault(), insertTimestamp()

    // Find & replace (⌘F open, ⌘G / ⇧⌘G step through matches).
    if (mod && (e.key === 'f' || e.key === 'F')) return e.preventDefault(), openFind()
    if (mod && (e.key === 'g' || e.key === 'G'))
      return e.preventDefault(), stepMatch(e.shiftKey)

    // Undo / redo (block-level history).
    if (mod && (e.key === 'z' || e.key === 'Z')) return e.preventDefault(), void (e.shiftKey ? redo() : undo())
    if (mod && e.key === 'y') return e.preventDefault(), redo()

    // ⌘A ladder: first press selects this block's text; second (text already fully
    // selected, or empty) selects the block + its subtree; a third press — now in
    // selection mode — falls to the container handler, which selects the whole view.
    if (mod && (e.key === 'a' || e.key === 'A')) {
      const wholeBlock = val.length === 0 || (ta.selectionStart === 0 && ta.selectionEnd === val.length)
      if (wholeBlock) {
        e.preventDefault()
        anchorRef.current = b.id
        const idx = indexOfBlock(blocks, b.id)
        const [s, en] = childrenRange(blocks, idx)
        const sub = new Set([b.id, ...blocks.slice(s, en).map((x) => x.id)])
        focusBlockSelection(new Set(visibleBlocks(blocks).filter((v) => sub.has(v.block.id)).map((v) => v.block.id)))
      }
      return // otherwise let the native textarea select-all (this block) run
    }

    // Escape: leave editing and select this whole bullet.
    if (e.key === 'Escape') {
      e.preventDefault()
      anchorRef.current = b.id
      focusBlockSelection(new Set([b.id]))
      return
    }

    // Code and table blocks: Enter inserts a newline.
    if (b.type === 'code' || b.type === 'table') {
      if (mod && e.key === '.') {
        e.preventDefault()
        toggleCollapse(b.id)
      }
      return
    }

    // Inline formatting: ⌘B bold, ⌘I italic, ⌘E code — same toggle the toolbar uses.
    if (mod && !e.shiftKey && (e.key === 'b' || e.key === 'i' || e.key === 'e')) {
      e.preventDefault()
      applyInline(e.key === 'b' ? '**' : e.key === 'i' ? '_' : '`')
      return
    }

    // Type a bracket/quote with text selected → wrap it instead of replacing. Press
    // again to nest (e.g. select a word, press [ twice → [[word]]); the word stays selected.
    if (WRAP_PAIRS[e.key] && ta.selectionStart !== ta.selectionEnd) {
      e.preventDefault()
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const inner = val.slice(start, end)
      pendingCaret.current = { id: b.id, pos: start + 1, end: end + 1 }
      replaceText(b.id, val.slice(0, start) + e.key + inner + WRAP_PAIRS[e.key] + val.slice(end))
      return
    }

    // Cmd/Ctrl+Enter cycles the line: text → ☐ → ☑ → text (no bullet).
    if (mod && e.key === 'Enter') {
      e.preventDefault()
      if (b.type === 'task') {
        if (!b.checked) patchById(b.id, { checked: true }, pos)
        else patchById(b.id, { type: 'paragraph', checked: undefined, ordered: undefined }, pos)
      } else if (b.type !== 'heading') {
        patchById(b.id, { type: 'task', checked: false, ordered: undefined }, pos)
      }
      return
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (isList(b) && b.text === '') {
        const minLvl = zoomMinLevel()
        // Empty list item + Enter normally exits the list (outdent, or un-list at level 0).
        // Inside a zoom, the root's direct children are the top level: don't outdent past
        // it (that escapes the zoom) and don't un-list it (a paragraph isn't a descendant
        // either) — just keep the empty bullet so the line stays put and in view.
        if (b.level > Math.max(0, minLvl)) outdent(b.id, 0)
        else if (minLvl === 0) patchById(b.id, { type: 'paragraph', ordered: undefined, checked: undefined }, 0)
        return
      }
      // ```lang on its own line + Enter → a code block tagged with that language.
      const fence = b.type === 'paragraph' && val.match(/^```([\w+#.-]*)$/)
      if (fence) {
        patchById(b.id, { type: 'code', lang: fence[1], text: '' }, 0)
        return
      }
      // A selection is REPLACED by Enter (standard editor behavior): the selected
      // text belongs to neither side of the split.
      insertAfter(b.id, val.slice(0, pos), val.slice(ta.selectionEnd))
    } else if (e.key === 'Tab') {
      e.preventDefault()
      if (isList(b)) (e.shiftKey ? outdent : indent)(b.id, pos)
    } else if (e.key === 'Backspace' && pos === 0 && ta.selectionEnd === 0) {
      e.preventDefault()
      mergeUp(b.id)
    } else if (mod && e.shiftKey && e.key === 'ArrowUp') {
      e.preventDefault()
      move(b.id, -1, pos)
    } else if (mod && e.shiftKey && e.key === 'ArrowDown') {
      e.preventDefault()
      move(b.id, 1, pos)
    } else if (mod && e.key === '.') {
      e.preventDefault()
      toggleCollapse(b.id)
    } else if (mod && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      foldAllInView(e.key === 'ArrowUp') // ⌥⌘↑ collapse all / ⌥⌘↓ expand all (view-scoped)
    } else if (mod && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Logseq: ⌘↑ collapses, ⌘↓ expands (directional, so each is idempotent).
      // Falls through to the native caret jump when there is nothing to fold.
      const idx = indexOfBlock(blocks, b.id)
      const canFold = idx >= 0 && foldableAt(blocks, idx)
      if (canFold && (e.key === 'ArrowUp' ? !b.collapsed : b.collapsed)) {
        e.preventDefault()
        toggleCollapse(b.id)
      }
    } else if (!mod && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Logseq: ⌥↑ / ⌥↓ select the current bullet and extend up/down.
      e.preventDefault()
      startBlockSelection(b.id, e.key === 'ArrowUp' ? -1 : 1)
    } else if (!mod && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      // Move by *visual* line within a wrapped/multiline block; only cross into the
      // adjacent block from the true top/bottom row. Mid-block presses fall through to
      // the textarea's native caret movement (so wrapped long lines step row by row).
      const up = e.key === 'ArrowUp'
      const { atFirst, atLast } = caretLine(ta)
      if (!(up ? atFirst : atLast)) return
      e.preventDefault()
      if (e.shiftKey) startBlockSelection(b.id, up ? -1 : 1)
      else focusAdjacent(b.id, up ? -1 : 1, up ? 'end' : 'start')
    }
  }

  // Drag-resize on a rendered image: rewrite its `![alt|width](src)` or `![[file|width]]` in place.
  const resizeImage = (blockId: number, src: string, width: number): void => {
    const blk = blocksRef.current.find((b) => b.id === blockId)
    if (!blk) return
    if (src.startsWith('wiki:')) {
      const target = src.slice(5)
      const re = new RegExp(`!\\[\\[${escapeRegExp(target)}(?:\\|[^\\]\\n]*)?\\]\\]`)
      const next = blk.text.replace(re, `![[${target}|${width}]]`)
      if (next !== blk.text) replaceText(blockId, next)
      return
    }
    const re = new RegExp(`!\\[([^\\]\\n]*)\\]\\(${escapeRegExp(src)}\\)`)
    const next = blk.text.replace(re, (_m, alt: string) => {
      const parts = String(alt).split('|')
      const isNum = (s?: string): boolean => !!s && /^\d+$/.test(s.trim())
      // Alt can be "300", "label", or "label|300" — keep the label, replace the width.
      const label = isNum(parts[0]) ? (parts[1] ?? '') : (parts[0] ?? '')
      return label.trim() ? `![${label}|${width}](${src})` : `![${width}](${src})`
    })
    if (next !== blk.text) replaceText(blockId, next)
  }

  // ---- rendering ----
  const inlineOf = (s: string, blockId?: number): React.ReactNode[] =>
    renderInline(s, {
      isResolved,
      onNavigate: navigate,
      onTag: openTag,
      supertagOf,
      onExpandEntity: expandEntity,
      spellcheck: spellcheckOn,
      onMisspelling:
        blockId != null ? (word, x, y) => openSpellMenu(blockId, word, x, y) : undefined,
      onImageResize: blockId != null ? (src, w) => resizeImage(blockId, src, w) : undefined
    })

  // Selection HIGHLIGHT mirrors selection SEMANTICS: operations on a selected
  // block take its whole subtree (selectedIndices), so the subtree must light up
  // too — otherwise Backspace on a selected heading silently deletes a section
  // of which only one row looked selected.
  const selWithSubtrees = useMemo(() => {
    if (!selIds.size) return selIds
    const out = new Set(selIds)
    for (const id of selIds) {
      const i = indexOfBlock(blocks, id)
      if (i < 0) continue
      const [s, e] = childrenRange(blocks, i)
      for (let k = s; k < e; k++) out.add(blocks[k].id)
    }
    return out
  }, [selIds, blocks])

  // Render a block's text with the active find match wrapped in <mark>, keeping inline
  // markdown around it. Used for plain-text blocks (callers skip code/table).
  const renderHighlighted = (b: Block, m: FindMatch): React.ReactNode => (
    <>
      {inlineOf(b.text.slice(0, m.start), b.id)}
      <mark className="find-hit">{b.text.slice(m.start, m.end)}</mark>
      {inlineOf(b.text.slice(m.end), b.id)}
    </>
  )

  const renderRich = (b: Block, tableWidths?: number[]): React.ReactNode => {
    // `{{query ...}}` renders a live list of matching blocks.
    const queryM = b.type !== 'code' && b.text.match(/^\{\{query\s+([^}]+)\}\}\s*$/i)
    if (queryM)
      return (
        // `path` is where a `follow:` chain starts walking from.
        <QueryView
          raw={queryM[1].trim()}
          host={path}
          onEdit={() => setQb({ id: b.id, initial: queryM[1].trim() })}
        />
      )
    const baseM = b.type !== 'code' && b.text.match(/^\{\{base\s+([^}]+)\}\}\s*$/i)
    if (baseM) return <BaseEmbed raw={baseM[1].trim()} />
    // `![[Note]]` alone on a line embeds that note, read-only. An `![[file.png]]`
    // is an ASSET embed and keeps its existing rendering — only note targets are
    // transcluded here.
    const embedM = b.type !== 'code' && b.type !== 'table' && b.text.trim().match(EMBED_BLOCK_RE)
    if (embedM) {
      const target = embedM[1].split('|')[0].trim()
      if (target && !FILE_LINK_RE.test(target)) return <NoteEmbed raw={target} host={path} />
    }
    // A block that's just a video URL (or `{{video <url>}}`) renders an in-app player.
    if (b.type !== 'code' && b.type !== 'table') {
      const t = b.text.trim()
      const vm = t.match(/^\{\{video\s+(\S+)\}\}$/i)
      const vurl = vm ? vm[1] : /^https?:\/\/\S+$/.test(t) ? t : null
      const video = vurl ? parseVideoUrl(vurl) : null
      if (video) return <VideoEmbed video={video} onAddTimestamp={(k, s) => addVideoTimestamp(b.id, k, s)} />
    }
    if (b.type === 'code') {
      // ```mermaid renders as a diagram; click it to edit the source, as with any block.
      if (b.lang?.toLowerCase() === 'mermaid') return <MermaidBlock text={b.text} />
      return <CodeBlock text={b.text} lang={b.lang} />
    }
    if (b.type === 'table') {
      const { header, rows, align } = parseTable(b.text)
      const ta = (i: number): React.CSSProperties | undefined => (align[i] ? { textAlign: align[i]! } : undefined)
      const w = tableWidths
      return (
        <table className={'bl-table' + (w ? ' bl-table-fixed' : '')}>
          {w && (
            <colgroup>
              {header.map((_, i) => (
                <col key={i} style={w[i] != null ? { width: w[i] + 'px' } : undefined} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              {header.map((h, i) => (
                <th key={i} style={ta(i)}>
                  {inlineOf(h, b.id)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>
                {r.map((c, ci) => (
                  <td key={ci} style={ta(ci)}>
                    {inlineOf(c, b.id)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    }
    // `---` / `***` / `___` on its own line → a horizontal rule.
    if (b.type === 'paragraph' && /^\s*([-*_])\1{2,}\s*$/.test(b.text)) return <hr className="bl-hr" />
    // `$$ … $$` alone in a paragraph → display math. Handled here rather than as
    // a Block type so it stays plain paragraph text on disk (as `---` does).
    const display = b.type === 'paragraph' && b.text.trim().match(/^\$\$([\s\S]+?)\$\$$/)
    if (display) return <MathBlock tex={display[1].trim()} />
    // A blockquote — or, when its first line is `[!kind]`, a callout.
    if (b.type === 'quote') {
      const callout = parseCallout(b.text)
      if (callout) return <Callout data={callout} renderLine={(l) => inlineOf(l, b.id)} />
    }
    if (b.text.trim() === '') return <span className="ol-placeholder">&nbsp;</span>
    const body = b.text.split('\n').map((line, i) => (
      <span key={i}>
        {i > 0 && <br />}
        {inlineOf(line, b.id)}
      </span>
    ))
    if (b.type === 'task') {
      return <span className={b.checked ? 'ol-done' : ''}>{body}</span>
    }
    return body
  }

  const editing = (b: Block, mono = false): React.JSX.Element => {
    const ta = (
    <textarea
      className={mono ? 'ol-input bl-code-input code-live' : 'ol-input'}
      rows={1}
      value={b.text}
      spellCheck={mono || spellcheckOn ? false : undefined}
      ref={(el) => {
        if (el) {
          taRefs.current.set(b.id, el)
          autoGrow(el)
        } else taRefs.current.delete(b.id)
      }}
      onChange={(e) => onChange(b, e)}
      onKeyDown={(e) => onKeyDown(b, e)}
      onScroll={
        mono
          ? (e) => {
              if (codePreRef.current) codePreRef.current.scrollLeft = e.currentTarget.scrollLeft
            }
          : undefined
      }
      onMouseDown={(e) => {
        // Double-click right after Click #1 mounted the textarea: select the word at caret.
        const prev = justMountedClickRef.current
        justMountedClickRef.current = null
        if (
          prev &&
          prev.id === b.id &&
          Date.now() - prev.time < 350 &&
          Math.abs(e.clientX - prev.x) + Math.abs(e.clientY - prev.y) < 6
        ) {
          const el = e.currentTarget
          const pos = el.selectionStart
          const v = el.value
          let lo = pos
          let hi = pos
          const isWord = (ch: string): boolean => /[\p{L}\p{N}_'-]/u.test(ch)
          while (lo > 0 && isWord(v[lo - 1])) lo--
          while (hi < v.length && isWord(v[hi])) hi++
          if (hi > lo) {
            e.preventDefault()
            el.setSelectionRange(lo, hi)
            return
          }
        }
        // Anchor a possible drag-out-to-multi-select from inside the field.
        dragRef.current = {
          anchor: b.id,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          fromTextarea: true,
          exitedTextarea: false,
          root: null,
          interactive: false
        }
        anchorRef.current = b.id
      }}
      onCopy={(e) => {
        if (mono) return
        const el = e.currentTarget
        if (el.selectionStart === el.selectionEnd) return
        const rawSlice = el.value.slice(el.selectionStart, el.selectionEnd)
        // Selecting the entire text of a list item copies it as a real list item too.
        if (isList(b) && el.selectionStart === 0 && el.selectionEnd === el.value.length) {
          const { plain, html, rawMd, clipBlocks } = blocksToClipboard([b], false)
          blockClip.set(clipBlocks, plain)
          e.preventDefault()
          e.clipboardData.setData('text/plain', plain)
          if (html) e.clipboardData.setData('text/html', html)
          e.clipboardData.setData('application/x-verso-md', rawMd)
          return
        }
        e.preventDefault()
        e.clipboardData.setData('text/plain', markdownToCleanPlain(rawSlice))
        e.clipboardData.setData('text/html', inlineMarkdownToHtml(rawSlice))
        e.clipboardData.setData('application/x-verso-md', rawSlice)
      }}
      onCut={(e) => {
        if (mono) return
        const el = e.currentTarget
        if (el.selectionStart === el.selectionEnd) return
        const start = el.selectionStart
        const end = el.selectionEnd
        const rawSlice = el.value.slice(start, end)
        e.preventDefault()
        if (isList(b) && start === 0 && end === el.value.length) {
          const { plain, html, rawMd, clipBlocks } = blocksToClipboard([b], true)
          blockClip.set(clipBlocks, plain)
          e.clipboardData.setData('text/plain', plain)
          if (html) e.clipboardData.setData('text/html', html)
          e.clipboardData.setData('application/x-verso-md', rawMd)
        } else {
          e.clipboardData.setData('text/plain', markdownToCleanPlain(rawSlice))
          e.clipboardData.setData('text/html', inlineMarkdownToHtml(rawSlice))
          e.clipboardData.setData('application/x-verso-md', rawSlice)
        }
        pendingCaret.current = { id: b.id, pos: start }
        replaceText(b.id, el.value.slice(0, start) + el.value.slice(end))
      }}
      onPaste={(e) => {
        const fs = e.clipboardData?.files
        if (fs && fs.length) {
          e.preventDefault()
          void handleFiles(fs, b.id)
          return
        }
        // ⌘⇧V (paste-as-is): insert the clipboard text verbatim — no block parsing.
        if (plainPasteRef.current) {
          plainPasteRef.current = false
          return
        }
        const el = e.currentTarget
        // Empty field + structured block clipboard → replace the empty block cleanly.
        if (b.type !== 'code' && b.type !== 'table' && el.value === '' && tryPasteBlocks(e, b.id)) {
          e.preventDefault()
          return
        }
        const versoMd = e.clipboardData?.getData('application/x-verso-md') ?? ''
        const rawText = versoMd || (e.clipboardData?.getData('text/plain') ?? '')
        const html = versoMd ? '' : (e.clipboardData?.getData('text/html') ?? '')
        const richMd = b.type !== 'code' && b.type !== 'table' ? htmlToMarkdown(html, rawText) : null
        const text = richMd ?? rawText
        // A bare (non-video) URL pasted on its own → fetch its title in the background.
        const u = rawText.trim()
        if (!richMd && !versoMd && /^https?:\/\/\S+$/.test(u) && !parseVideoUrl(u)) smartTitlePaste(b.id, u)
        if (b.type !== 'code' && b.type !== 'table' && pasteText(b, el, text)) {
          e.preventDefault()
          return
        }
        if (richMd || versoMd) {
          e.preventDefault()
          const ins = richMd ?? versoMd
          const before = el.value.slice(0, el.selectionStart)
          const after = el.value.slice(el.selectionEnd)
          pendingCaret.current = { id: b.id, pos: before.length + ins.length }
          replaceText(b.id, before + ins + after)
        }
      }}
      onBlur={() => setTimeout(() => setAc(null), 120)}
    />
    )
    // Code blocks get a live-highlight layer painted underneath the (transparent-text)
    // textarea, so syntax colours show while editing.
    if (mono) {
      return (
        <div className="code-edit-wrap">
          <CodeHighlightLayer text={b.text} lang={b.lang} preRef={codePreRef} />
          {ta}
        </div>
      )
    }
    // Prose blocks get the spelling underlines painted underneath, so the marks
    // don't disappear the moment the block takes focus — which is exactly when
    // you're most likely to be fixing the typo you just spotted.
    return spellcheckOn ? (
      <div className="spell-edit-wrap">
        <SpellLayer text={b.text} tick={spellTick} />
        {ta}
      </div>
    ) : (
      ta
    )
  }

  // Tables are keyed for width-persistence by their ordinal among table blocks (stable across
  // edits to non-table blocks), stored in the note's `_tableWidths` frontmatter.
  // One pass per `blocks` change rather than a slice+filter per table row per render.
  const tableOrdinals = useMemo(() => {
    const out = new Map<number, number>()
    let n = 0
    blocks.forEach((x, i) => x.type === 'table' && out.set(i, n++))
    return out
  }, [blocks])
  const tableOrdinal = (index: number): number => tableOrdinals.get(index) ?? 0
  // Ordered-list labels computed in one single-pass O(N) scan per `blocks` change.
  const orderedLabels = useMemo(() => computeOrderedLabels(blocks), [blocks])
  // Parsed once per frontmatter CHANGE — body keystrokes leave the fm block string
  // identical, and a full YAML parse per table per render is real work.
  const fmRaw = frontmatterRawFast(externalText)
  const tableWidthsMap = useMemo(
    () =>
      (parseFrontmatter(useStore.getState().texts[path] ?? '').data as {
        _tableWidths?: Record<string, number[]>
      })._tableWidths,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fmRaw, path]
  )
  const tableWidthsFor = (index: number): number[] | undefined => tableWidthsMap?.[tableOrdinal(index)]

  /** Zoom into a list item (bullet/number click) and start editing it. */
  const zoomInto = (id: number): void => {
    setZoomId(id)
    setEditingId(id)
  }

  /** The editing surface for a block: TableEditor for tables, the textarea otherwise. */
  const renderEditing = (b: Block, index: number): React.JSX.Element =>
    b.type === 'table' ? (
      <TableEditor
        text={b.text}
        widths={tableWidthsFor(index)}
        onChange={(md) => setText(b.id, md)}
        onWidths={(w) => void useStore.getState().setTableWidths(path, tableOrdinal(index), w)}
        onExit={() => setEditingId(null)}
      />
    ) : (
      editing(b, b.type === 'code')
    )

  // The memoized rows call the latest closures through this ref (stable identity),
  // so a keystroke re-renders only the edited row — see BlockRow.
  const rowApi = useRef<RowApi>({} as RowApi)
  rowApi.current = {
    onRowMouseDown,
    onRowGutterMouseDown,
    onHandleMouseDown,
    toggleCollapse,
    toggleTask,
    // A drag-reorder ends with a click on the handle — swallow it so it doesn't zoom.
    zoomInto: (id) => {
      if (justDragged()) return
      zoomInto(id)
    },
    applyItem,
    onRowContextMenu,
    renderRich,
    renderHighlighted,
    renderEditing,
    acKind: () => ac?.kind ?? null
  }

  // Bumped when vault-wide data changes so cached rows refresh link resolution,
  // entity chips, and spell squiggles; typing in one block leaves the rest cached.
  // Crucially NOT bumped when the only change is this note's own body reparse
  // (the debounced rebuild ~200ms after each pause in typing) — that used to
  // re-render every visible row continuously while writing, defeating the memo.
  // Foreign parses, file-set changes, alias changes (they shift resolution), and
  // edits to a supertag definition (they restyle entity chips) still bump.
  const dataTickRef = useRef(0)
  const prevTickDeps = useRef({ files, spellTick, aliases: parsed[path]?.aliases ?? [] })
  const dataTick = useMemo(() => {
    const prev = prevTickDeps.current
    const aliases = parsed[path]?.aliases ?? []
    prevTickDeps.current = { files, spellTick, aliases }
    // The store now reports WHICH notes were re-parsed, so "did anything foreign
    // change?" is a walk of that short list. This used to scan every parsed note
    // twice (plus a JSON.stringify) on every 200ms rebuild while typing — O(vault)
    // work on the one path that must stay cheap.
    const onlyThisNote = parsedChanges.paths?.every((p) => p === path) ?? false
    if (
      prev.files === files &&
      prev.spellTick === spellTick &&
      onlyThisNote &&
      // A supertag definition restyles entity chips everywhere, including here.
      !path.startsWith(TAGS_DIR + '/') &&
      // An alias change shifts how OTHER notes' links resolve into this one.
      sameStrings(prev.aliases, aliases)
    ) {
      return dataTickRef.current
    }
    return ++dataTickRef.current
    // `parsed`/`path` are read but deliberately not deps: `parsedChanges` already
    // fires exactly when `parsed` changed, and adding the map itself would defeat
    // the whole point (it's a new object on every rebuild). `index` IS a dep —
    // link resolution can shift without this note's own entry changing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsedChanges, files, index, spellTick])

  // Zoom: restrict to a block + its section, rebasing indent. Memoized because
  // visibleBlocks() is an O(n) scan and this sits in the per-keystroke render path.
  const { rows, crumbs, zoomIdx } = useMemo(() => {
    const zoomIdx = zoomId != null ? indexOfBlock(blocks, zoomId) : -1
    let rows = visibleBlocks(blocks)
    const crumbs: Block[] = []
    if (zoomIdx >= 0) {
      const [s, e] = childrenRange(blocks, zoomIdx)
      const base = isList(blocks[zoomIdx]) ? blocks[zoomIdx].level : 0
      rows = rows
        .filter((r) => r.index === zoomIdx || (r.index >= s && r.index < e))
        .map((r) => ({ ...r, depth: Math.max(0, r.depth - base) }))
      let lvl = base
      for (let k = zoomIdx - 1; k >= 0; k--) {
        const bk = blocks[k]
        if (bk.type === 'heading') {
          crumbs.unshift(bk)
          break
        }
        if (isList(bk) && bk.level < lvl) {
          crumbs.unshift(bk)
          lvl = bk.level
        }
      }
    }
    return { rows, crumbs, zoomIdx }
  }, [blocks, zoomId])

  const editBlock = editingId != null ? (blocks.find((b) => b.id === editingId) ?? null) : null

  // A bar rendered OUTSIDE this editor (the journal's single top bar) needs a
  // handle on these closures. Publish while focused; release on blur/unmount,
  // but only if we still hold the slot — clicking straight from one day's editor
  // into another fires the new editor's publish before this one's cleanup.
  const ownerRef = useRef<symbol>(Symbol('editor'))
  const formatter: Formatter = { owner: ownerRef.current, applyInline, setBlockKind, block: editBlock }
  useEffect(() => {
    const owner = ownerRef.current
    if (editingId === null) clearFormatter(owner)
    else setFormatter({ owner, applyInline, setBlockKind, block: editBlock })
    // Re-published whenever the focused block changes so pressed states track it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingId, editBlock])
  useEffect(() => {
    const owner = ownerRef.current
    return () => clearFormatter(owner)
  }, [])

  return (
    <>
    {qb && (
      <QueryBuilder
        initial={qb.initial}
        onCancel={() => setQb(null)}
        onApply={(query) => {
          patchById(qb.id, { text: `{{query ${query}}}` }, 0)
          setQb(null)
        }}
      />
    )}
    <div
      className="outliner"
      ref={outlinerRef}
      tabIndex={-1}
      onKeyDown={onContainerKeyDown}
      onPaste={(e) => {
        if (editingId !== null) return // the focused textarea handles its own paste
        const cur = blocksRef.current
        const idxs = selectedIndices()
        const afterId = idxs.length ? cur[idxs[idxs.length - 1]].id : (cur[cur.length - 1]?.id ?? -1)
        if (tryPasteBlocks(e, afterId)) return e.preventDefault()
        // No field focused: parse the pasted HTML/markdown into real blocks.
        const versoMd = e.clipboardData?.getData('application/x-verso-md') ?? ''
        const rawText = versoMd || (e.clipboardData?.getData('text/plain') ?? '')
        const html = versoMd ? '' : (e.clipboardData?.getData('text/html') ?? '')
        const text = htmlToMarkdown(html, rawText) ?? rawText
        const parsed = parseBlocks(text).blocks
        if (parsed.length) {
          e.preventDefault()
          pasteBlocks(afterId, parsed)
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (e.dataTransfer.files.length) {
          e.preventDefault()
          void handleFiles(e.dataTransfer.files, editingId ?? blocks[blocks.length - 1]?.id ?? -1)
        }
      }}
    >
      {toolbar === 'always' && <FormatBar fmt={formatter} />}
      {find && (
        <div className="find-bar" style={barStyle} onKeyDown={onFindKeyDown}>
          <input
            ref={findInputRef}
            className="find-input"
            placeholder="Find"
            value={find.q}
            onChange={(e) => setFind({ ...find, q: e.target.value, idx: -1 })}
          />
          <span className="find-count">
            {find.q ? `${find.idx >= 0 ? find.idx + 1 : 0}/${matches.length}` : ''}
          </span>
          <button
            className="find-btn"
            title="Previous match (⇧⌘G)"
            disabled={!matches.length}
            onClick={() => stepMatch(true)}
          >
            ↑
          </button>
          <button
            className="find-btn"
            title="Next match (⌘G)"
            disabled={!matches.length}
            onClick={() => stepMatch(false)}
          >
            ↓
          </button>
          <input
            className="find-input find-replace"
            placeholder="Replace"
            value={find.r}
            onChange={(e) => setFind({ ...find, r: e.target.value })}
          />
          <button className="find-btn find-text" title="Replace this match" disabled={!matches.length} onClick={replaceCurrent}>
            Replace
          </button>
          <button className="find-btn find-text" title="Replace all in note" disabled={!matches.length} onClick={replaceAll}>
            All
          </button>
          <button className="find-btn find-close" title="Close (Esc)" onClick={() => closeFind()}>
            ×
          </button>
        </div>
      )}
      {zoomIdx >= 0 && (
        <div className="ol-breadcrumb">
          <span onClick={() => setZoomId(null)}>⌂ Home</span>
          {crumbs.map((c) => (
            <span key={c.id} onClick={() => setZoomId(c.id)}>
              {' / '}
              {c.text.replace(/^#{1,6}\s+/, '').slice(0, 30) || 'untitled'}
            </span>
          ))}
        </div>
      )}
      {rows.map((r) => (
        <BlockRow
          key={r.block.id}
          b={r.block}
          index={r.index}
          depth={r.depth}
          foldable={foldableAt(blocks, r.index)}
          selected={selWithSubtrees.has(r.block.id)}
          isEditing={editingId === r.block.id}
          orderedLbl={orderedLabels.get(r.index) ?? null}
          tableWidths={r.block.type === 'table' ? tableWidthsFor(r.index) : undefined}
          acList={ac && ac.id === r.block.id ? acList : null}
          acIndex={ac && ac.id === r.block.id ? ac.index : 0}
          activeMatch={activeMatch && activeMatch.id === r.block.id ? activeMatch : null}
          dataTick={dataTick}
          guides={indentGuides}
          titleDup={r.index === 0 && r.depth === 0 && zoomIdx < 0 && isTitleDup(r.block, path)}
          api={rowApi}
        />
      ))}
      <div className="ol-tail" onMouseDown={onTailMouseDown} title="Click to write" />
      {dropHint && (
        <div
          className="ol-drop-line"
          style={{ top: dropHint.top, left: dropHint.left, width: dropHint.width }}
        />
      )}
      {entityPop && (
        <>
          <div className="entity-pop-backdrop" onMouseDown={() => setEntityPop(null)} />
          <div
            className="entity-pop"
            style={{
              left: Math.max(8, Math.min(entityPop.x, window.innerWidth - 320)),
              top: Math.max(8, Math.min(entityPop.y + 6, window.innerHeight - 360))
            }}
          >
            <EntityCard path={entityPop.path} onClose={() => setEntityPop(null)} />
          </div>
        </>
      )}
      {blockMenu && (
        <ContextMenu
          x={blockMenu.x}
          y={blockMenu.y}
          onClose={() => setBlockMenu(null)}
          items={[
            { label: 'Copy', onClick: () => copySelected(false) },
            { label: 'Cut', onClick: () => copySelected(true) },
            { label: 'Delete', danger: true, onClick: () => deleteSelected() }
          ]}
        />
      )}
      {spellMenu && (
        <ContextMenu
          x={spellMenu.x}
          y={spellMenu.y}
          onClose={() => setSpellMenu(null)}
          items={[
            ...spellMenu.suggestions.map((s) => ({
              label: s,
              onClick: () => applySpellFix(spellMenu.blockId, spellMenu.word, spellMenu.at, s)
            })),
            ...(spellMenu.suggestions.length ? [] : [{ label: 'No suggestions', onClick: () => {} }]),
            { label: `Add “${spellMenu.word}” to dictionary`, onClick: () => ignoreSpellWord(spellMenu.word) }
          ]}
        />
      )}
      {tagPick &&
        (() => {
          const items = [...supertagIndex.values()].filter((s) =>
            s.name.toLowerCase().includes(tagPick.query.toLowerCase())
          )
          const idx = Math.min(tagPick.index, Math.max(0, items.length - 1))
          return (
            <>
              <div className="entity-pop-backdrop" onMouseDown={() => setTagPick(null)} />
              <div
                className="tagpick"
                style={{
                  left: Math.max(8, Math.min(tagPick.x, window.innerWidth - 260)),
                  top: Math.max(8, Math.min(tagPick.y + 4, window.innerHeight - 280))
                }}
                onMouseDown={(e) => e.stopPropagation()}
              >
                <div className="tagpick-head">
                  Tag “{tagPick.name}” as…
                </div>
                <input
                  className="tagpick-input"
                  autoFocus
                  placeholder="tag…"
                  value={tagPick.query}
                  onChange={(e) => setTagPick({ ...tagPick, query: e.target.value, index: 0 })}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setTagPick({ ...tagPick, index: Math.min(idx + 1, items.length - 1) })
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setTagPick({ ...tagPick, index: Math.max(0, idx - 1) })
                    } else if (e.key === 'Enter') {
                      e.preventDefault()
                      if (items[idx]) applyTagPick(items[idx].name)
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setTagPick(null)
                    }
                  }}
                />
                <div className="tagpick-list">
                  {items.length === 0 && (
                    <div className="tagpick-empty">No matching tag — create one on the Tags page.</div>
                  )}
                  {items.map((s, i) => (
                    <div
                      key={s.tag}
                      className={'tagpick-item' + (i === idx ? ' sel' : '')}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        applyTagPick(s.name)
                      }}
                    >
                      <span className="tagpick-avatar" style={{ background: tagAvatarColor(s.name) }}>
                        {s.name.charAt(0).toUpperCase()}
                      </span>
                      <span className="tagpick-name">#{s.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            </>
          )
        })()}
    </div>
    </>
  )
}
