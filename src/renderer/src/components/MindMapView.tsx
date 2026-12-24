import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlignLeft, ChevronsDownUp, ChevronsUpDown, Columns2, Maximize, Minus, PanelLeft, Plus } from 'lucide-react'
import { useStore } from '../store'
import { indexOfBlock, parseBlocks, serializeBlocks, type Block } from '../lib/blocks'
import { fitTransform, screenToWorld, zoomAt, type Transform } from '../lib/canvas'
import { registerFlusher } from '../lib/flushbus'
import { parseFrontmatter } from '../lib/frontmatter'
import { isComposing } from '../lib/ime'
import { basename, dirname } from '../lib/links'
import {
  addChild,
  addSibling,
  assignSides,
  buildMap,
  carryIds,
  countNodes,
  cycleTask,
  findNode,
  hasHiddenText,
  hasTitleHeading,
  initialFolds,
  layoutMap,
  moveNode,
  neighbour,
  removeNode,
  reorderNode,
  ROOT_ID,
  setNodeText,
  toggleChecked,
  type Added,
  type Arrow,
  type DropWhere,
  type MapNode,
  type MoveResult,
  type Placed,
  type Side,
  type Size
} from '../lib/mindmap'
import { renderInline } from './InlineMarkdown'

const DRAG_THRESHOLD = 5
const LAYOUT_KEY = 'verso-map-layout'
/** One colour per main branch, from the same theme-aware tokens Select chips use. */
const BRANCH_COLORS = ['blue', 'orange', 'green', 'purple', 'pink', 'teal', 'yellow', 'red'].map((c) => `var(--oc-${c})`)
const ARROWS: Record<string, Arrow> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

type InlineOpts = Parameters<typeof renderInline>[1]

interface Drop {
  id: number
  where: DropWhere
}

/** Same gate as BlockEditor: a note still streaming in must not be read as empty. */
export function MindMapView({ path }: { path: string }): React.JSX.Element {
  const notLoaded = useStore((s) => s.texts[path] === undefined && s.fileSet.has(path))
  if (notLoaded) return <div className="mm" aria-busy="true" />
  return <MindMap key={path} path={path} />
}

/**
 * A note as a mind map. The note stays the only source of truth: this holds the same
 * `Block[]` the outliner would, every edit goes through lib/mindmap and back out via
 * `setNoteBody`, and nothing about the map (positions, folds) is written to the file.
 */
function MindMap({ path }: { path: string }): React.JSX.Element {
  const name = useStore((s) => s.files.find((f) => f.path === path)?.name ?? path.replace(/\.md$/i, '').split('/').pop() ?? '')
  const navigate = useStore((s) => s.navigate)
  const openTag = useStore((s) => s.openTag)
  const resolveLink = useStore((s) => s.resolveLink)
  const toggleMap = useStore((s) => s.toggleMap)
  const index = useStore((s) => s.index)
  const fileResolver = useStore((s) => s.fileResolver)

  const [blocks, setBlocks] = useState<Block[]>(() => parseBlocks(useStore.getState().texts[path] ?? '').blocks)
  const root = useMemo(() => buildMap(blocks, name), [blocks, name])
  const [folded, setFolded] = useState<Set<number>>(() => initialFolds(root))
  const [selected, setSelected] = useState<number | null>(ROOT_ID)
  const [editing, setEditing] = useState<number | null>(null)
  const [balanced, setBalanced] = useState(() => localStorage.getItem(LAYOUT_KEY) !== 'right')
  const [transform, setTransformState] = useState<Transform>({ tx: 0, ty: 0, zoom: 1 })
  const [sizes, setSizes] = useState<Map<number, Size>>(() => new Map())
  const [drag, setDrag] = useState<{ id: number; x: number; y: number; drop: Drop | null } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const hostRef = useRef<HTMLDivElement>(null)
  const nodeEls = useRef(new Map<number, HTMLElement>())
  const blocksRef = useRef(blocks)
  blocksRef.current = blocks
  const transformRef = useRef(transform)
  const undoStack = useRef<{ blocks: Block[]; sel: number | null }[]>([])
  const redoStack = useRef<{ blocks: Block[]; sel: number | null }[]>([])
  /** The open text field. `before` is set while its node is a DRAFT: a just-added node
   *  isn't written to disk until it has text, and cancelling restores `before`. */
  const editRef = useRef<{ id: number; text: string; before: Block[] | null; sel: number | null } | null>(null)

  const setT = useCallback((t: Transform): void => {
    transformRef.current = t
    setTransformState(t)
  }, [])
  const focusHost = (): void => hostRef.current?.focus({ preventScroll: true })

  // ---- blocks ↔ note ----
  const lastBody = useRef<string | null>(null)
  const lastRaw = useRef<string | null>(parseFrontmatter(useStore.getState().texts[path] ?? '').body)

  const write = useCallback(
    (next: Block[]): void => {
      blocksRef.current = next
      setBlocks(next)
      const body = serializeBlocks(next)
      lastBody.current = body
      lastRaw.current = null
      useStore.getState().setNoteBody(path, body)
    },
    [path]
  )
  const apply = useCallback(
    (next: Block[], before: Block[] = blocksRef.current, sel: number | null = null): void => {
      undoStack.current.push({ blocks: before, sel })
      if (undoStack.current.length > 200) undoStack.current.shift()
      redoStack.current = []
      write(next)
    },
    [write]
  )

  /** Close the text field. Safe to call twice (Enter closes it, then blur fires). */
  const endEdit = useCallback(
    (keep: boolean): void => {
      const ed = editRef.current
      if (!ed) return
      editRef.current = null
      setEditing(null)
      const text = ed.text.replace(/\s*\n\s*/g, ' ').trim()
      if (ed.before) {
        if (keep && text) apply(setNodeText(blocksRef.current, ed.id, text), ed.before, ed.sel)
        else {
          blocksRef.current = ed.before
          setBlocks(ed.before)
          setSelected(ed.sel)
        }
        return
      }
      if (!keep || !text) return // an emptied node keeps its text; Delete removes it
      const cur = blocksRef.current
      if (ed.id === ROOT_ID) {
        if (text === name) return
        const titled = hasTitleHeading(cur, name)
        void useStore
          .getState()
          .renameNote(path, text)
          .then(() => {
            // The heading that doubles as the title follows it, or it would turn into a
            // branch — but only once the rename has really happened (names can clash).
            const s = useStore.getState()
            const dir = dirname(path)
            const to = `${text.includes('/') || !dir ? '' : dir + '/'}${text.replace(/\.md$/i, '')}.md`
            if (!titled || s.fileSet.has(path) || s.texts[to] === undefined) return
            s.setNoteBody(to, serializeBlocks(setNodeText(cur, cur[0].id, basename(to).replace(/\.md$/i, ''))))
          })
        return
      }
      const b = cur[indexOfBlock(cur, ed.id)]
      if (b && b.text.split('\n')[0] !== text) apply(setNodeText(cur, ed.id, text), cur, ed.id)
    },
    [apply, name, path]
  )
  const endEditRef = useRef(endEdit)
  endEditRef.current = endEdit

  // A half-typed node counts as an edit: land it when the window closes, the note is
  // switched, or the map is toggled off (toggleMap runs the flushers first).
  useEffect(() => registerFlusher(() => endEditRef.current(true)), [])
  useEffect(() => () => endEditRef.current(true), [])

  // The note changed underneath us (sync, another pane, a property edit). The map never
  // holds unsaved text outside an open field, so the store's version always wins.
  const externalText = useStore((s) => s.texts[path] ?? '')
  useEffect(() => {
    const body = parseFrontmatter(externalText).body
    if (body === lastRaw.current || body.trim() === lastBody.current?.trim()) return
    lastRaw.current = body
    lastBody.current = null
    if (editRef.current?.before) {
      editRef.current = null
      setEditing(null)
    }
    const next = carryIds(blocksRef.current, parseBlocks(externalText).blocks)
    blocksRef.current = next
    setBlocks(next)
    undoStack.current = []
    redoStack.current = []
  }, [externalText])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(t)
  }, [notice])

  // ---- layout ----
  const sidesRef = useRef<Map<number, Side>>(new Map())
  const sides = useMemo(() => {
    const next = assignSides(root, balanced, sidesRef.current)
    sidesRef.current = balanced ? next : new Map()
    return next
  }, [root, balanced])
  const placed = useMemo(() => layoutMap(root, sizes, folded, sides), [root, sizes, folded, sides])
  const placedRef = useRef(placed)
  placedRef.current = placed

  const shown = useMemo(() => {
    const out: MapNode[] = []
    const walk = (n: MapNode): void => {
      out.push(n)
      if (!folded.has(n.id)) n.children.forEach(walk)
    }
    walk(root)
    return out
  }, [root, folded])

  // Sizes come from the DOM (text wraps, links and maths render), so nodes are laid out
  // in two passes. The layout effect does it before paint; the observer catches what
  // settles later — an image or KaTeX loading, a field growing as you type.
  const measure = useCallback((): void => {
    setSizes((prev) => {
      let changed = prev.size !== nodeEls.current.size
      const next = new Map<number, Size>()
      for (const [id, el] of nodeEls.current) {
        const s = { w: el.offsetWidth, h: el.offsetHeight }
        const p = prev.get(id)
        if (!p || p.w !== s.w || p.h !== s.h) changed = true
        next.set(id, s)
      }
      return changed ? next : prev
    })
  }, [])
  const observer = useMemo(() => new ResizeObserver(() => measure()), [measure])
  useEffect(() => () => observer.disconnect(), [observer])
  const register = useCallback(
    (id: number, el: HTMLElement | null): void => {
      const old = nodeEls.current.get(id)
      if (old && old !== el) observer.unobserve(old)
      if (el) {
        nodeEls.current.set(id, el)
        observer.observe(el)
      } else nodeEls.current.delete(id)
    },
    [observer]
  )
  useLayoutEffect(measure, [shown, editing, measure])

  // ---- view ----
  const fit = useCallback((): void => {
    const el = hostRef.current
    const all = [...placedRef.current.values()]
    if (!el || !all.length) return
    const x = Math.min(...all.map((p) => p.x))
    const y = Math.min(...all.map((p) => p.y))
    const width = Math.max(...all.map((p) => p.x + p.w)) - x
    const height = Math.max(...all.map((p) => p.y + p.h)) - y
    const t = fitTransform({ x, y, width, height }, el.clientWidth, el.clientHeight, 48)
    // Never blown up, and never shrunk past reading: a big map opens on its centre.
    if (t.zoom > 1) setT(zoomAt(t, 1, { x: el.clientWidth / 2, y: el.clientHeight / 2 }))
    else if (t.zoom < 0.45) {
      const zoom = 0.6
      const onlyRight = all.every((p) => p.side === 1)
      setT({ zoom, tx: onlyRight ? 48 - x * zoom : el.clientWidth / 2, ty: el.clientHeight / 2 })
    } else setT(t)
  }, [setT])
  const fitted = useRef(false)
  useLayoutEffect(() => {
    if (fitted.current || !sizes.size) return
    fitted.current = true
    fit()
  }, [sizes, fit])
  const refit = useRef(false)
  useLayoutEffect(() => {
    if (!refit.current) return
    refit.current = false
    fit()
  }, [placed, fit])
  useEffect(() => {
    if (useStore.getState().focusTitleFor !== path) focusHost()
  }, [path])

  const zoomBy = useCallback(
    (factor: number): void => {
      const el = hostRef.current
      if (el) setT(zoomAt(transformRef.current, transformRef.current.zoom * factor, { x: el.clientWidth / 2, y: el.clientHeight / 2 }))
    },
    [setT]
  )

  // Follow the keyboard: nudge the view just enough to show the selected node.
  const active = selected === null ? undefined : placed.get(selected)
  const followRef = useRef(false)
  useLayoutEffect(() => {
    const el = hostRef.current
    if (!followRef.current || !active || !el) return
    const t = transformRef.current
    const pad = 28
    const l = active.x * t.zoom + t.tx
    const top = active.y * t.zoom + t.ty
    const r = l + active.w * t.zoom
    const b = top + active.h * t.zoom
    let { tx, ty } = t
    if (r > el.clientWidth - pad) tx -= r - (el.clientWidth - pad)
    if (l < pad) tx = t.tx + pad - l
    if (b > el.clientHeight - pad) ty -= b - (el.clientHeight - pad)
    if (top < pad) ty = t.ty + pad - top
    if (tx !== t.tx || ty !== t.ty) setT({ ...t, tx, ty })
  }, [active, setT])
  const select = useCallback((id: number | null, follow = false): void => {
    followRef.current = follow
    setSelected(id)
  }, [])

  // Native listener: React's wheel handler is passive, so it can't stop the page zoom.
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault()
      followRef.current = false
      const t = transformRef.current
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect()
        setT(zoomAt(t, t.zoom * Math.exp(-e.deltaY * 0.01), { x: e.clientX - r.left, y: e.clientY - r.top }))
      } else setT({ ...t, tx: t.tx - e.deltaX, ty: t.ty - e.deltaY })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [setT])

  // ---- actions ----
  const startEdit = useCallback(
    (id: number): void => {
      endEditRef.current(true)
      const b = blocksRef.current[indexOfBlock(blocksRef.current, id)]
      if (id !== ROOT_ID && !b) return
      editRef.current = { id, text: id === ROOT_ID ? name : b.text.split('\n')[0], before: null, sel: id }
      select(id, true)
      setEditing(id)
    },
    [name, select]
  )
  const startDraft = (added: Added | null, unfold: number | null): void => {
    if (!added) return
    editRef.current = { id: added.id, text: '', before: blocksRef.current, sel: selected }
    blocksRef.current = added.blocks
    setBlocks(added.blocks)
    if (unfold !== null) setFold(unfold, false)
    select(added.id, true)
    setEditing(added.id)
  }
  const child = (id: number): void => startDraft(addChild(blocksRef.current, name, id), id)
  const sibling = (id: number): void =>
    startDraft(addSibling(blocksRef.current, name, id), id === ROOT_ID ? ROOT_ID : null)

  const setFold = (id: number, on: boolean): void =>
    setFolded((prev) => {
      if (prev.has(id) === on) return prev
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const toggleFold = useCallback((id: number): void => {
    setFolded((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const foldAll = (): void => {
    const anyOpen = root.children.some((c) => c.children.length && !folded.has(c.id))
    refit.current = true
    setFolded(anyOpen ? new Set(root.children.filter((c) => c.children.length).map((c) => c.id)) : new Set())
    if (anyOpen) select(ROOT_ID)
  }
  const remove = (id: number): void => {
    const hit = findNode(buildMap(blocksRef.current, name), id)
    const res = removeNode(blocksRef.current, name, id)
    if (!hit || !res) return
    if (hasHiddenText(hit.node) && !window.confirm(`Delete “${hit.node.text}” and the text written under it?`)) return
    apply(res.blocks, blocksRef.current, id)
    select(res.focus, true)
  }
  const finishMove = (res: MoveResult | null, id: number): void => {
    if (!res) return
    if ('error' in res) return setNotice(res.error)
    apply(res.blocks, blocksRef.current, id)
    select(id, true)
  }
  const step = (from: typeof undoStack, to: typeof redoStack): void => {
    const snap = from.current.pop()
    if (!snap) return
    to.current.push({ blocks: blocksRef.current, sel: snap.sel })
    write(snap.blocks)
    const kept = snap.sel === ROOT_ID || indexOfBlock(snap.blocks, snap.sel ?? -1) >= 0
    select(kept ? snap.sel : ROOT_ID, true)
  }

  /** Back to the outline, scrolled to this node's line (or the text under it). */
  const openInNote = useCallback(
    (id: number): void => {
      const hit = findNode(buildMap(blocksRef.current, name), id)
      const target = hit?.node.body[0]?.id ?? id
      const at = Math.max(0, indexOfBlock(blocksRef.current, target))
      const pane = hostRef.current?.parentElement
      toggleMap(path)
      let tries = 0
      const reveal = (): void => {
        // The outliner re-parses the file, so ids differ — but nothing is folded on a
        // fresh mount, which makes the nth row the nth block.
        const row = pane?.querySelectorAll('.doc .bl-row')[at]
        if (row) row.scrollIntoView({ block: 'center' })
        else if (tries++ < 30) requestAnimationFrame(reveal)
      }
      requestAnimationFrame(reveal)
    },
    [name, path, toggleMap]
  )

  // ---- keyboard ----
  const onKeyDown = (e: React.KeyboardEvent): void => {
    // Only when the map itself has focus: links, buttons and the text field own theirs.
    if (e.target !== hostRef.current || isComposing(e)) return
    const mod = e.metaKey || e.ctrlKey
    const id = selected ?? ROOT_ID
    const done = (): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    if (mod && !e.altKey) {
      const k = e.key.toLowerCase()
      if (k === 'z') {
        done()
        if (e.shiftKey) step(redoStack, undoStack)
        else step(undoStack, redoStack)
      } else if (k === 'enter') {
        done()
        const next = cycleTask(blocksRef.current, id)
        if (next) apply(next, blocksRef.current, id)
      } else if (k === '0') {
        done()
        fit()
      } else if (k === '=' || k === '+') {
        done()
        zoomBy(1.2)
      } else if (k === '-') {
        done()
        zoomBy(1 / 1.2)
      }
      return
    }
    if (mod) return
    const arrow = ARROWS[e.key]
    if (arrow) {
      done()
      if (e.altKey) {
        if (arrow === 'up' || arrow === 'down')
          finishMove(reorderNode(blocksRef.current, name, id, arrow === 'up' ? -1 : 1), id)
        return
      }
      const cur = placed.get(id)
      const outward = cur && id !== ROOT_ID && arrow === (cur.side === 1 ? 'right' : 'left')
      if (outward && folded.has(id)) return setFold(id, false)
      const to = neighbour(placed, id, arrow)
      if (to !== null) select(to, true)
      return
    }
    if (e.altKey) return
    if (e.key === 'Tab') {
      done()
      if (!e.shiftKey) return child(id)
      const parent = findNode(root, id)?.parent
      if (parent && parent.id !== ROOT_ID) finishMove(moveNode(blocksRef.current, name, id, parent.id, 'after'), id)
    } else if (e.key === 'Enter') {
      done()
      sibling(id)
    } else if (e.key === 'F2' || e.key === ' ') {
      done()
      startEdit(id)
    } else if (e.key === 'Backspace' || e.key === 'Delete') {
      done()
      remove(id)
    } else if (e.key === 'f') {
      done()
      if (id !== ROOT_ID && findNode(root, id)?.node.children.length) toggleFold(id)
    }
  }

  const onEditKey = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isComposing(e)) return
    const id = editRef.current?.id
    if (id === undefined) return
    if (e.key === 'Escape' || e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      const kept = !!editRef.current!.text.trim()
      endEditRef.current(e.key !== 'Escape')
      focusHost()
      // Tab keeps you typing: this idea, then straight into one beneath it.
      if (e.key === 'Tab' && !e.shiftKey && kept) childRef.current(id)
    }
  }, [])
  const childRef = useRef(child)
  childRef.current = child
  const onEditText = useCallback((text: string): void => {
    if (editRef.current) editRef.current.text = text
  }, [])
  const onEditBlur = useCallback((): void => endEditRef.current(true), [])

  // ---- pointer ----
  const world = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const r = hostRef.current!.getBoundingClientRect()
    return screenToWorld({ x: e.clientX - r.left, y: e.clientY - r.top }, transformRef.current)
  }

  /** Middle of a node, or just past its outer end → inside it. Edges and gaps → beside it. */
  const dropAt = (p: { x: number; y: number }, own: Set<number>): Drop | null => {
    let best: Drop | null = null
    let bestGap = 22
    for (const n of placedRef.current.values()) {
      if (own.has(n.id)) continue
      const inY = p.y >= n.y && p.y <= n.y + n.h
      const inX = p.x >= n.x && p.x <= n.x + n.w
      const past = n.side > 0 ? p.x - (n.x + n.w) : n.x - p.x
      if (inY && !inX && past > 0 && past < 40 && n.id !== ROOT_ID) return { id: n.id, where: 'child' }
      if (!inX) continue
      if (inY) {
        const f = (p.y - n.y) / n.h
        if (n.id === ROOT_ID || (f > 0.25 && f < 0.75)) return { id: n.id, where: 'child' }
        return { id: n.id, where: f <= 0.25 ? 'before' : 'after' }
      }
      const gap = p.y < n.y ? n.y - p.y : p.y - (n.y + n.h)
      if (n.id !== ROOT_ID && gap < bestGap) {
        bestGap = gap
        best = { id: n.id, where: p.y < n.y ? 'before' : 'after' }
      }
    }
    return best
  }

  const onNodeDown = (e: React.PointerEvent, id: number): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    if (editRef.current?.id === id) return // clicking inside the open field
    focusHost()
    select(id)
    if (id === ROOT_ID) return
    const hit = findNode(root, id)
    if (!hit) return
    const own = new Set<number>()
    const walk = (n: MapNode): void => {
      own.add(n.id)
      n.children.forEach(walk)
    }
    walk(hit.node)
    const start = { x: e.clientX, y: e.clientY }
    let live = false
    let drop: Drop | null = null
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('keydown', onKey, true)
      setDrag(null)
    }
    const onMove = (ev: PointerEvent): void => {
      if (!live && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_THRESHOLD) return
      live = true
      const p = world(ev)
      drop = dropAt(p, own)
      setDrag({ id, ...p, drop })
    }
    const onUp = (): void => {
      stop()
      if (!live || !drop) return
      const res = moveNode(blocksRef.current, name, id, drop.id, drop.where)
      // A main branch dropped among the others takes the side it was dropped on.
      const target = placedRef.current.get(drop.id)
      if (res && 'blocks' in res && target && drop.id !== ROOT_ID) sidesRef.current.set(id, target.side)
      finishMove(res, id)
    }
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key !== 'Escape') return
      ev.preventDefault()
      ev.stopPropagation()
      stop()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('keydown', onKey, true)
  }
  const onNodeDownRef = useRef(onNodeDown)
  onNodeDownRef.current = onNodeDown
  const nodeDown = useCallback((e: React.PointerEvent, id: number): void => onNodeDownRef.current(e, id), [])

  const onBackgroundDown = (e: React.PointerEvent): void => {
    if (e.button === 2) return
    e.preventDefault()
    focusHost()
    const start = { x: e.clientX, y: e.clientY }
    const t0 = transformRef.current
    let moved = false
    const onMove = (ev: PointerEvent): void => {
      const dx = ev.clientX - start.x
      const dy = ev.clientY - start.y
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      moved = true
      followRef.current = false
      setT({ ...t0, tx: t0.tx + dx, ty: t0.ty + dy })
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (!moved) select(null)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onToggleTask = useCallback(
    (id: number): void => apply(toggleChecked(blocksRef.current, id), blocksRef.current, id),
    [apply]
  )

  // A new object whenever link resolution could change, which is what re-renders nodes.
  const inline = useMemo<InlineOpts>(() => {
    void index
    void fileResolver
    return {
      isResolved: (raw) => resolveLink(raw) !== null,
      onNavigate: (raw, side) => void navigate(raw, side),
      onTag: openTag
    }
  }, [index, fileResolver, resolveLink, navigate, openTag])

  const setLayout = (next: boolean): void => {
    localStorage.setItem(LAYOUT_KEY, next ? 'both' : 'right')
    refit.current = true
    setBalanced(next)
  }

  const dragNode = drag ? findNode(root, drag.id)?.node : null
  const colorOf = (p: Placed | undefined): string | undefined =>
    p && p.branch >= 0 ? BRANCH_COLORS[p.branch % BRANCH_COLORS.length] : undefined

  return (
    <div className="mm" ref={hostRef} tabIndex={0} role="tree" aria-label={`Mind map of ${name}`} onKeyDown={onKeyDown} onPointerDown={onBackgroundDown}>
      <div
        className={'mm-world' + (sizes.size ? '' : ' is-measuring')}
        style={{ transform: `translate(${transform.tx}px, ${transform.ty}px) scale(${transform.zoom})` }}
      >
        <svg className="mm-edges">
          {shown.map((n) => {
            const p = placed.get(n.id)
            const from = p?.parent == null ? undefined : placed.get(p.parent)
            if (!p || !from) return null
            return (
              <path
                key={n.id}
                d={edge(from, p)}
                style={{ stroke: colorOf(p) }}
                className={p.depth === 1 ? 'is-main' : undefined}
              />
            )
          })}
        </svg>
        {shown.map((n) => {
          const p = placed.get(n.id)
          if (!p) return null
          return (
            <NodeCard
              key={n.id}
              id={n.id}
              text={n.text}
              checked={n.checked}
              more={n.body.length > 0 || !!n.extra.trim()}
              hidden={folded.has(n.id) ? countNodes(n) - 1 : 0}
              foldable={n.id !== ROOT_ID && n.children.length > 0}
              x={p.x}
              y={p.y}
              side={p.side}
              depth={p.depth}
              color={colorOf(p)}
              selected={selected === n.id}
              editing={editing === n.id}
              dragging={drag?.id === n.id}
              drop={drag?.drop?.id === n.id ? drag.drop.where : null}
              inline={inline}
              register={register}
              onDown={nodeDown}
              onEdit={startEdit}
              onFold={toggleFold}
              onToggleTask={onToggleTask}
              onOpenText={openInNote}
              onEditKey={onEditKey}
              onEditText={onEditText}
              onEditBlur={onEditBlur}
            />
          )
        })}
        {drag && dragNode && (
          <div className="mm-ghost" style={{ left: drag.x + 10, top: drag.y + 8 }}>
            {dragNode.text || 'Untitled'}
          </div>
        )}
      </div>

      {notice ? (
        <div className="canvas-hint mm-hint is-notice" role="status">{notice}</div>
      ) : (
        !root.children.length && (
          <div className="canvas-hint mm-hint">
            Press <kbd>Tab</kbd> to add your first idea, <kbd>↵</kbd> for the next one beside it
          </div>
        )
      )}

      <div className="canvas-controls mm-controls" onPointerDown={(e) => e.stopPropagation()}>
        <button
          className="canvas-tool"
          title={balanced ? 'Branches on both sides — switch to one side' : 'Branches on one side — switch to both'}
          aria-label="Change layout"
          onClick={() => setLayout(!balanced)}
        >
          {balanced ? <Columns2 /> : <PanelLeft />}
        </button>
        <button className="canvas-tool" title="Fold or unfold everything" aria-label="Fold or unfold everything" onClick={foldAll}>
          {folded.size ? <ChevronsUpDown /> : <ChevronsDownUp />}
        </button>
        <span className="canvas-tool-sep" />
        <button className="canvas-tool" title="Zoom out (⌘-)" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>
          <Minus />
        </button>
        <span className="canvas-zoom">{Math.round(transform.zoom * 100)}%</span>
        <button className="canvas-tool" title="Zoom in (⌘+)" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>
          <Plus />
        </button>
        <button className="canvas-tool" title="Fit the whole map (⌘0)" aria-label="Fit the whole map" onClick={fit}>
          <Maximize />
        </button>
      </div>
    </div>
  )
}

/** Parent's outer edge → child's inner edge, leaving and arriving level. */
function edge(from: Placed, to: Placed): string {
  const x1 = from.id === ROOT_ID ? to.side * (from.w / 2) : from.side > 0 ? from.x + from.w : from.x
  const y1 = from.y + from.h / 2
  const x2 = to.side > 0 ? to.x : to.x + to.w
  const y2 = to.y + to.h / 2
  const mx = (x1 + x2) / 2
  return `M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`
}

interface CardProps {
  id: number
  text: string
  checked?: boolean
  /** Has paragraphs or further lines the map doesn't draw. */
  more: boolean
  /** How many nodes are folded away under it. */
  hidden: number
  foldable: boolean
  x: number
  y: number
  side: Side
  depth: number
  color?: string
  selected: boolean
  editing: boolean
  dragging: boolean
  drop: DropWhere | null
  inline: InlineOpts
  register: (id: number, el: HTMLElement | null) => void
  onDown: (e: React.PointerEvent, id: number) => void
  onEdit: (id: number) => void
  onFold: (id: number) => void
  onToggleTask: (id: number) => void
  onOpenText: (id: number) => void
  onEditKey: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onEditText: (text: string) => void
  onEditBlur: () => void
}

const NodeCard = memo(function NodeCard(p: CardProps): React.JSX.Element {
  const { id, register } = p
  const ref = useCallback((el: HTMLDivElement | null) => register(id, el), [id, register])
  const cls =
    `mm-node d${Math.min(p.depth, 3)}` +
    (p.side < 0 ? ' is-left' : '') +
    (p.selected ? ' is-selected' : '') +
    (p.checked ? ' is-done' : '') +
    (p.dragging ? ' is-dragging' : '') +
    (p.drop ? ` drop-${p.drop}` : '')
  return (
    <div
      ref={ref}
      className={cls}
      data-node-id={id}
      role="treeitem"
      aria-selected={p.selected}
      style={{ left: p.x, top: p.y, ['--branch' as string]: p.color }}
      onPointerDown={(e) => p.onDown(e, id)}
      onDoubleClick={() => p.onEdit(id)}
    >
      {p.checked !== undefined && (
        <input
          type="checkbox"
          className="ol-checkbox"
          checked={p.checked}
          tabIndex={-1}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onChange={() => p.onToggleTask(id)}
        />
      )}
      {p.editing ? (
        <EditField text={p.text} onKey={p.onEditKey} onText={p.onEditText} onBlur={p.onEditBlur} />
      ) : (
        <span className="mm-text">{p.text.trim() ? renderInline(p.text, p.inline) : <em className="mm-empty">Empty</em>}</span>
      )}
      {p.more && !p.editing && (
        <button
          className="mm-more"
          tabIndex={-1}
          title="Has more text — open it in the note"
          aria-label="Open the text in the note"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => p.onOpenText(id)}
        >
          <AlignLeft />
        </button>
      )}
      {p.foldable && (
        <button
          className={'mm-fold' + (p.hidden ? ' is-folded' : '')}
          tabIndex={-1}
          title={p.hidden ? `Show ${p.hidden} hidden` : 'Fold this branch (F)'}
          aria-label={p.hidden ? 'Unfold branch' : 'Fold branch'}
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={() => p.onFold(id)}
        >
          {p.hidden || '–'}
        </button>
      )}
    </div>
  )
})

function EditField({
  text,
  onKey,
  onText,
  onBlur
}: {
  text: string
  onKey: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onText: (text: string) => void
  onBlur: () => void
}): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.select()
  }, [])
  return (
    <textarea
      ref={ref}
      className="mm-input"
      defaultValue={text}
      rows={1}
      spellCheck={false}
      aria-label="Node text"
      onChange={(e) => onText(e.target.value)}
      onKeyDown={onKey}
      onBlur={onBlur}
    />
  )
}
