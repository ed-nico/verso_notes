/**
 * A note as an editable mind map, by touch.
 *
 * The model, every edit and the layout are the desktop's (`@vlib/mindmap`), so a branch
 * can only ever move where Markdown can hold it. This file is just the phone's hands:
 * drag to pan, pinch to zoom, tap to select, tap again to type, hold then drag to move a
 * branch, and a bar of actions where the desktop has keys.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AlignLeft, ArrowDown, ArrowUp, CornerDownRight, Link2, ListTodo, Maximize, Pencil, Plus, Trash2, Undo2 } from 'lucide-react'
import { indexOfBlock, parseBlocks, serializeBlocks, type Block } from '@vlib/blocks'
import { fitTransform, screenToWorld, zoomAt, type Transform } from '@vlib/canvas'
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
  initialFolds,
  layoutMap,
  moveNode,
  removeNode,
  reorderNode,
  ROOT_ID,
  setNodeText,
  toggleChecked,
  type Added,
  type DropWhere,
  type MapNode,
  type MoveResult,
  type Placed,
  type Size
} from '@vlib/mindmap'
import { renderInline } from './inline'
import { useApp } from './state'

const COLORS = ['blue', 'orange', 'green', 'purple', 'pink', 'teal', 'yellow', 'red'].map((c) => `var(--oc-${c})`)
const SLOP = 8
const HOLD_MS = 380
const NO_LINKS = { onWikilink: () => undefined, onUrl: () => undefined }

interface Drop {
  id: number
  where: DropWhere
}
type Gesture =
  | { kind: 'press'; id: number | null; x: number; y: number; timer: number }
  | { kind: 'pan'; x: number; y: number; t: Transform }
  | { kind: 'pinch'; gap: number; world: { x: number; y: number }; zoom: number }
  | { kind: 'move'; id: number; own: Set<number>; drop: Drop | null }

export function MindMap({
  path,
  onLink,
  onOpenText
}: {
  path: string
  onLink: (target: string) => void
  onOpenText: (blockIndex: number) => void
}): React.JSX.Element {
  const text = useApp((s) => s.texts[path] ?? '')
  const name = path.replace(/\.md$/i, '').split('/').pop() ?? ''
  const [blocks, setBlocks] = useState<Block[]>(() => parseBlocks(text).blocks)
  const blocksRef = useRef(blocks)
  const root = useMemo(() => buildMap(blocks, name), [blocks, name])
  const [folded, setFolded] = useState(() => initialFolds(root, 40))
  const [selected, setSelected] = useState<number | null>(ROOT_ID)
  const [editing, setEditing] = useState<number | null>(null)
  const [sizes, setSizes] = useState<Map<number, Size>>(() => new Map())
  const [view, setView] = useState<Transform>({ tx: 0, ty: 0, zoom: 1 })
  const [drag, setDrag] = useState<{ id: number; x: number; y: number; drop: Drop | null } | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [undoable, setUndoable] = useState(0)

  const host = useRef<HTMLDivElement>(null)
  const nodes = useRef(new Map<number, HTMLElement>())
  const viewRef = useRef(view)
  const undoStack = useRef<Block[][]>([])
  /** The open field. `before` is set while its node is a draft, which is never written
   *  until it has text; abandoning it puts `before` back. */
  const edit = useRef<{ id: number; text: string; before: Block[] | null } | null>(null)
  const moveView = useCallback((t: Transform): void => {
    viewRef.current = t
    setView(t)
  }, [])

  // ---- blocks ↔ note ----
  const written = useRef(text)
  const show = useCallback((next: Block[]): void => {
    blocksRef.current = next
    setBlocks(next)
  }, [])
  const write = useCallback(
    (next: Block[]): void => {
      show(next)
      const s = useApp.getState()
      written.current = serializeBlocks(next, parseBlocks(s.texts[path] ?? '').frontmatter)
      void s.saveNote(path, written.current)
    },
    [path, show]
  )
  const apply = useCallback(
    (next: Block[], before = blocksRef.current): void => {
      undoStack.current = [...undoStack.current.slice(-99), before]
      setUndoable(undoStack.current.length)
      write(next)
    },
    [write]
  )
  // Changed elsewhere (a sync, a refresh): the note always wins.
  useEffect(() => {
    if (text === written.current) return
    written.current = text
    if (edit.current?.before) {
      edit.current = null
      setEditing(null)
    }
    show(carryIds(blocksRef.current, parseBlocks(text).blocks))
    undoStack.current = []
    setUndoable(0)
  }, [text, show])

  const endEdit = useCallback((): void => {
    const e = edit.current
    if (!e) return
    edit.current = null
    setEditing(null)
    const line = e.text.replace(/\s*\n\s*/g, ' ').trim()
    const cur = blocksRef.current
    if (e.before) {
      if (line) return apply(setNodeText(cur, e.id, line), e.before)
      show(e.before)
      setSelected(null)
    } else if (line && cur[indexOfBlock(cur, e.id)]?.text.split('\n')[0] !== line) apply(setNodeText(cur, e.id, line))
  }, [apply, show])
  // Half-typed words count: land them on Back, on leaving the map, and when Android
  // puts the app in the background, where it may simply be killed.
  useEffect(() => {
    const hide = (): void => {
      if (document.hidden) endEdit()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      endEdit()
    }
  }, [endEdit])

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 4500)
    return () => clearTimeout(t)
  }, [notice])

  // ---- layout (one-sided: a phone is tall and narrow) ----
  const placed = useMemo(
    () => layoutMap(root, sizes, folded, assignSides(root, false, new Map())),
    [root, sizes, folded]
  )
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
  const measure = useCallback((): void => {
    setSizes((prev) => {
      const next = new Map([...nodes.current].map(([id, el]) => [id, { w: el.offsetWidth, h: el.offsetHeight }]))
      const same = next.size === prev.size && [...next].every(([id, s]) => prev.get(id)?.w === s.w && prev.get(id)?.h === s.h)
      return same ? prev : next
    })
  }, [])
  useLayoutEffect(measure, [shown, editing, measure])

  const fit = useCallback((): void => {
    const el = host.current
    const all = [...placedRef.current.values()]
    if (!el || !all.length) return
    const x = Math.min(...all.map((p) => p.x))
    const y = Math.min(...all.map((p) => p.y))
    const width = Math.max(...all.map((p) => p.x + p.w)) - x
    const height = Math.max(...all.map((p) => p.y + p.h)) - y
    const t = fitTransform({ x, y, width, height }, el.clientWidth, el.clientHeight, 20)
    // Never enlarged, and never shrunk past reading: a big map opens on its centre.
    if (t.zoom > 1) moveView(zoomAt(t, 1, { x: el.clientWidth / 2, y: el.clientHeight / 2 }))
    else if (t.zoom < 0.55) moveView({ zoom: 0.8, tx: 20 - x * 0.8, ty: el.clientHeight / 2 })
    else moveView(t)
  }, [moveView])
  const fitted = useRef(false)
  useLayoutEffect(() => {
    if (fitted.current || !sizes.size) return
    fitted.current = true
    fit()
  }, [sizes, fit])

  /** Nudge the view just enough to show the selected node. */
  const active = selected === null ? undefined : placed.get(selected)
  const activeRef = useRef(active)
  activeRef.current = active
  const follow = useRef(false)
  const reveal = useCallback((): void => {
    const el = host.current
    const a = activeRef.current
    if (!el || !a || !follow.current) return
    const t = viewRef.current
    const l = a.x * t.zoom + t.tx
    const top = a.y * t.zoom + t.ty
    let { tx, ty } = t
    tx -= Math.max(0, l + a.w * t.zoom - (el.clientWidth - 16))
    if (l + tx - t.tx < 16) tx = t.tx + 16 - l
    ty -= Math.max(0, top + a.h * t.zoom - (el.clientHeight - 16))
    if (top + ty - t.ty < 16) ty = t.ty + 16 - top
    if (tx !== t.tx || ty !== t.ty) moveView({ ...t, tx, ty })
  }, [moveView])
  useLayoutEffect(reveal, [active, reveal])
  // The on-screen keyboard shrinks the map, usually over the node being typed in.
  useEffect(() => {
    const ro = new ResizeObserver(reveal)
    if (host.current) ro.observe(host.current)
    return () => ro.disconnect()
  }, [reveal])
  const select = (id: number | null, show = false): void => {
    follow.current = show
    setSelected(id)
  }

  // ---- actions ----
  const setFold = (id: number, on: boolean): void =>
    setFolded((prev) => {
      const next = new Set(prev)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  const startEdit = (id: number): void => {
    endEdit()
    const b = blocksRef.current[indexOfBlock(blocksRef.current, id)]
    if (!b) return
    edit.current = { id, text: b.text.split('\n')[0], before: null }
    select(id, true)
    setEditing(id)
  }
  const add = (make: (b: Block[], title: string, id: number) => Added | null, unfold: boolean): void => {
    endEdit()
    const id = selected ?? ROOT_ID
    const added = make(blocksRef.current, name, id)
    if (!added) return
    edit.current = { id: added.id, text: '', before: blocksRef.current }
    show(added.blocks)
    if (unfold) setFold(id, false)
    select(added.id, true)
    setEditing(added.id)
  }
  const finishMove = (res: MoveResult | null, id: number): void => {
    if (!res) return
    if ('error' in res) return setNotice(res.error)
    apply(res.blocks)
    select(id, true)
  }
  const remove = (id: number): void => {
    endEdit()
    const hit = findNode(buildMap(blocksRef.current, name), id)
    const res = removeNode(blocksRef.current, name, id)
    if (!hit || !res) return
    if (hasHiddenText(hit.node) && !window.confirm(`Delete “${hit.node.text}” and the text written under it?`)) return
    apply(res.blocks)
    select(res.focus, true)
  }
  const undo = (): void => {
    endEdit()
    const last = undoStack.current.pop()
    if (!last) return
    setUndoable(undoStack.current.length)
    write(last)
    if (selected !== null && selected !== ROOT_ID && indexOfBlock(last, selected) < 0) select(null)
  }

  // ---- touch ----
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const gesture = useRef<Gesture | null>(null)
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const r = host.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const cancel = (): void => {
    if (gesture.current?.kind === 'press') clearTimeout(gesture.current.timer)
    gesture.current = null
    setDrag(null)
  }
  useEffect(() => cancel, [])
  // Two quick taps open a node for typing. Left alone, the browser then replays them as
  // a mouse double-click on the new field, which selects a word — and typing replaces it.
  useEffect(() => {
    const el = host.current
    const stop = (e: TouchEvent): void => {
      if (e.cancelable && !(e.target as HTMLElement).closest('button, input, textarea')) e.preventDefault()
    }
    el?.addEventListener('touchend', stop, { passive: false })
    return () => el?.removeEventListener('touchend', stop)
  }, [])

  /** Middle of a node, or just past its end → inside it. Edges and gaps → beside it. */
  const dropAt = (p: { x: number; y: number }, own: Set<number>): Drop | null => {
    let best: Drop | null = null
    let bestGap = 24
    for (const n of placedRef.current.values()) {
      if (own.has(n.id)) continue
      const inY = p.y >= n.y && p.y <= n.y + n.h
      const past = p.x - (n.x + n.w)
      if (inY && past > 0 && past < 44) return { id: n.id, where: 'child' }
      if (p.x < n.x || past > 0) continue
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

  const lift = (id: number, p: { x: number; y: number }): void => {
    const hit = findNode(buildMap(blocksRef.current, name), id)
    if (!hit || edit.current?.id === id) return
    endEdit()
    const own = new Set<number>()
    const walk = (n: MapNode): void => {
      own.add(n.id)
      n.children.forEach(walk)
    }
    walk(hit.node)
    navigator.vibrate?.(15)
    select(id)
    gesture.current = { kind: 'move', id, own, drop: null }
    setDrag({ id, ...screenToWorld(p, viewRef.current), drop: null })
  }

  const onDown = (e: React.PointerEvent): void => {
    if ((e.target as HTMLElement).closest('button, input, textarea')) return
    const p = at(e)
    host.current!.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, p)
    cancel()
    const [a, b] = [...pointers.current.values()]
    if (b) {
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
      gesture.current = {
        kind: 'pinch',
        gap: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        world: screenToWorld(mid, viewRef.current),
        zoom: viewRef.current.zoom
      }
      return
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-node-id]')
    const id = el ? Number(el.dataset.nodeId) : null
    const timer = window.setTimeout(() => id !== null && id !== ROOT_ID && lift(id, p), HOLD_MS)
    gesture.current = { kind: 'press', id, ...p, timer }
  }
  const onMove = (e: React.PointerEvent): void => {
    if (!pointers.current.has(e.pointerId)) return
    const p = at(e)
    pointers.current.set(e.pointerId, p)
    const g = gesture.current
    if (!g) return
    if (g.kind === 'press') {
      if (Math.hypot(p.x - g.x, p.y - g.y) < SLOP) return
      clearTimeout(g.timer)
      follow.current = false
      gesture.current = { kind: 'pan', x: g.x, y: g.y, t: viewRef.current }
      onMove(e)
    } else if (g.kind === 'pan') {
      moveView({ ...g.t, tx: g.t.tx + p.x - g.x, ty: g.t.ty + p.y - g.y })
    } else if (g.kind === 'pinch') {
      const [a, b] = [...pointers.current.values()]
      if (!b) return
      follow.current = false
      const zoom = Math.min(2.5, Math.max(0.2, (g.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / g.gap))
      moveView({ zoom, tx: (a.x + b.x) / 2 - g.world.x * zoom, ty: (a.y + b.y) / 2 - g.world.y * zoom })
    } else {
      const w = screenToWorld(p, viewRef.current)
      g.drop = dropAt(w, g.own)
      setDrag({ id: g.id, ...w, drop: g.drop })
    }
  }
  const onUp = (e: React.PointerEvent): void => {
    if (!pointers.current.delete(e.pointerId)) return
    const g = gesture.current
    cancel()
    // One finger left after a pinch carries on as a pan, without a jump.
    const left = [...pointers.current.values()][0]
    if (left) gesture.current = { kind: 'pan', ...left, t: viewRef.current }
    if (e.type === 'pointercancel' || !g) return
    if (g.kind === 'move' && g.drop) finishMove(moveNode(blocksRef.current, name, g.id, g.drop.id, g.drop.where), g.id)
    if (g.kind !== 'press') return
    if (g.id !== null && g.id === selected && g.id !== ROOT_ID) startEdit(g.id)
    else {
      endEdit()
      select(g.id)
    }
  }

  const colorOf = (p: Placed): string | undefined => (p.branch >= 0 ? COLORS[p.branch % COLORS.length] : undefined)
  const sel = selected === null ? null : findNode(root, selected)?.node
  const branch = sel && sel.id !== ROOT_ID ? sel : null
  const link = branch?.text.match(/\[\[([^\]|\n]+)/)?.[1]
  /** Buttons act without taking focus, so the keyboard stays up between two ideas. */
  const tool = (label: string, icon: React.ReactNode, act: () => void, disabled = false): React.JSX.Element => (
    <button aria-label={label} title={label} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={act}>
      {icon}
    </button>
  )

  return (
    <div className="mm">
      <div className="mm-stage" ref={host} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <div className="mm-world" style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.zoom})` }}>
          <svg className="mm-edges">
            {shown.map((n) => {
              const p = placed.get(n.id)
              const from = p?.parent == null ? undefined : placed.get(p.parent)
              if (!p || !from) return null
              const [x1, y1, y2] = [from.x + from.w, from.y + from.h / 2, p.y + p.h / 2]
              const mx = (x1 + p.x) / 2
              return <path key={n.id} d={`M${x1} ${y1}C${mx} ${y1} ${mx} ${y2} ${p.x} ${y2}`} style={{ stroke: colorOf(p) }} />
            })}
          </svg>
          {shown.map((n) => {
            const p = placed.get(n.id)
            if (!p) return null
            const drop = drag?.drop?.id === n.id ? ` drop-${drag.drop.where}` : ''
            return (
              <div
                key={n.id}
                data-node-id={n.id}
                ref={(el) => {
                  if (el) nodes.current.set(n.id, el)
                  else nodes.current.delete(n.id)
                }}
                className={
                  `mm-node d${Math.min(p.depth, 2)}${drop}` +
                  (selected === n.id ? ' on' : '') +
                  (n.checked ? ' is-done' : '') +
                  (drag?.id === n.id ? ' lifted' : '')
                }
                style={{ left: p.x, top: p.y, ['--branch' as string]: colorOf(p) }}
              >
                {n.checked !== undefined && (
                  <input
                    type="checkbox"
                    className="check"
                    checked={n.checked}
                    onChange={() => {
                      endEdit()
                      apply(toggleChecked(blocksRef.current, n.id))
                    }}
                  />
                )}
                {editing === n.id ? (
                  <Field
                    text={n.text}
                    onText={(t) => {
                      if (edit.current) edit.current.text = t
                      measure()
                    }}
                    onDone={endEdit}
                  />
                ) : (
                  <span className="mm-text">{n.text.trim() ? renderInline(n.text, NO_LINKS) : 'Empty'}</span>
                )}
                {(n.body.length > 0 || !!n.extra.trim()) && editing !== n.id && (
                  <button
                    className="mm-more"
                    aria-label="Open the text in the note"
                    onClick={() => onOpenText(Math.max(0, indexOfBlock(blocksRef.current, n.body[0]?.id ?? n.id)))}
                  >
                    <AlignLeft />
                  </button>
                )}
                {n.id !== ROOT_ID && n.children.length > 0 && (
                  <button
                    className="mm-fold"
                    aria-label={folded.has(n.id) ? 'Unfold branch' : 'Fold branch'}
                    onClick={() => setFold(n.id, !folded.has(n.id))}
                  >
                    {folded.has(n.id) ? countNodes(n) - 1 : '–'}
                  </button>
                )}
              </div>
            )
          })}
          {drag && (
            <div className="mm-ghost" style={{ left: drag.x + 8, top: drag.y - 44 }}>
              {findNode(root, drag.id)?.node.text}
            </div>
          )}
        </div>
        {(notice || !root.children.length) && (
          <div className="mm-hint" role="status">
            {notice ?? 'Tap ＋ below to add your first idea.'}
          </div>
        )}
      </div>
      <div className="mm-bar">
        {tool('Add an idea inside', <CornerDownRight />, () => add(addChild, true))}
        {tool('Add an idea beside', <Plus />, () => add(addSibling, !branch))}
        {branch && tool('Edit text', <Pencil />, () => startEdit(branch.id))}
        {branch?.kind === 'item' &&
          tool('Task', <ListTodo />, () => {
            endEdit()
            const next = cycleTask(blocksRef.current, branch.id)
            if (next) apply(next)
          })}
        {branch && tool('Move up', <ArrowUp />, () => (endEdit(), finishMove(reorderNode(blocksRef.current, name, branch.id, -1), branch.id)))}
        {branch && tool('Move down', <ArrowDown />, () => (endEdit(), finishMove(reorderNode(blocksRef.current, name, branch.id, 1), branch.id)))}
        {link && tool('Open link', <Link2 />, () => (endEdit(), onLink(link.trim())))}
        {branch && tool('Delete', <Trash2 />, () => remove(branch.id))}
        <span className="mm-gap" />
        {tool('Undo', <Undo2 />, undo, !undoable)}
        {tool('Fit the whole map', <Maximize />, fit)}
      </div>
    </div>
  )
}

function Field({ text, onText, onDone }: { text: string; onText: (t: string) => void; onDone: () => void }): React.JSX.Element {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    ref.current?.focus({ preventScroll: true })
    ref.current?.setSelectionRange(text.length, text.length)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the field opens
  }, [])
  return (
    <textarea
      ref={ref}
      className="mm-input"
      defaultValue={text}
      rows={1}
      enterKeyHint="done"
      aria-label="Idea"
      onChange={(e) => onText(e.target.value)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
        e.preventDefault()
        onDone()
      }}
      onBlur={onDone}
    />
  )
}
