import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { assetUrl } from '../lib/assets'
import { basename } from '../lib/links'
import { pdfBus } from '../lib/pdfbus'
import { noteBus } from '../lib/notebus'
import { useStore } from '../store'
import { HL_COLORS, type Highlight, type HlRect, loadHighlights, saveHighlights } from '../lib/highlights'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const DEFAULT_SCALE = 1.35
const ZOOM_MIN = 0.6
const ZOOM_MAX = 3
const ZOOM_STEP = 0.2
const round2 = (n: number): number => Math.round(n * 100) / 100

function escapeParens(s: string): string {
  return s.replace(/\(/g, '%28').replace(/\)/g, '%29')
}

function newId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10)
}

interface PageDim {
  num: number
  w: number
  h: number
}
interface ToolbarState {
  x: number
  y: number
  page: number
  text: string
  rects: HlRect[]
}
interface DragBox {
  left: number
  top: number
  width: number
  height: number
}
interface OutlineNode {
  title: string
  dest: string | Array<unknown> | null
  depth: number
}
interface SearchHit {
  page: number
  ordinal: number
}

function flattenOutline(
  items: Array<{ title: string; dest: string | Array<unknown> | null; items?: unknown[] }> | null | undefined,
  depth = 0
): OutlineNode[] {
  if (!items?.length) return []
  const out: OutlineNode[] = []
  for (const it of items) {
    if (it.title) out.push({ title: it.title, dest: it.dest, depth })
    if (Array.isArray(it.items) && it.items.length > 0 && depth < 3) {
      out.push(
        ...flattenOutline(
          it.items as Array<{ title: string; dest: string | Array<unknown> | null; items?: unknown[] }>,
          depth + 1
        )
      )
    }
  }
  return out
}

function highlightTextLayer(tl: HTMLElement, query: string, activeOrdinal: number | null): void {
  const q = query.trim().toLowerCase()
  const spans = Array.from(tl.querySelectorAll<HTMLElement>('span'))
  let hitOrd = 0
  for (const sp of spans) {
    const raw = sp.dataset.rawText ?? sp.textContent ?? ''
    if (sp.dataset.rawText === undefined) sp.dataset.rawText = raw
    if (!q || !raw.toLowerCase().includes(q)) {
      if (sp.querySelector('mark')) sp.textContent = raw
      continue
    }
    const lower = raw.toLowerCase()
    const frag = document.createDocumentFragment()
    let pos = 0
    let idx = lower.indexOf(q, pos)
    while (idx !== -1) {
      if (idx > pos) frag.appendChild(document.createTextNode(raw.slice(pos, idx)))
      const mark = document.createElement('mark')
      mark.className = 'pdf-search-hit' + (activeOrdinal === hitOrd ? ' current' : '')
      mark.textContent = raw.slice(idx, idx + q.length)
      frag.appendChild(mark)
      hitOrd++
      pos = idx + q.length
      idx = lower.indexOf(q, pos)
    }
    if (pos < raw.length) frag.appendChild(document.createTextNode(raw.slice(pos)))
    sp.innerHTML = ''
    sp.appendChild(frag)
  }
}

function PdfView({
  path,
  highlights,
  scale,
  activeColor,
  auto,
  area,
  readingFilter,
  searchQuery,
  activeHit,
  outlineOpen,
  onOutlineCount,
  onPageProgress,
  jumpRequestRef,
  onCreate,
  onCreateArea,
  onDelete
}: {
  path: string
  highlights: Highlight[]
  scale: number
  activeColor: string
  auto: boolean
  area: boolean
  readingFilter: boolean
  searchQuery: string
  activeHit: SearchHit | null
  outlineOpen: boolean
  onOutlineCount: (count: number) => void
  onPageProgress: (current: number, total: number) => void
  jumpRequestRef: React.MutableRefObject<((page: number) => void) | null>
  onCreate: (hl: Highlight) => void
  onCreateArea: (page: number, dataUrl: string, rect: HlRect) => void
  onDelete: (id: string) => void
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)
  const pdfRef = useRef<pdfjs.PDFDocumentProxy | null>(null)
  /** Unscaled (`scale: 1`) page dimensions; seeded immediately from Page 1 on load and refined lazily. */
  const baseDimsRef = useRef<PageDim[]>([])
  const [baseVersion, setBaseVersion] = useState(0)
  const [numPages, setNumPages] = useState(0)
  const [outline, setOutline] = useState<OutlineNode[]>([])
  const [toolbar, setToolbar] = useState<ToolbarState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const dragRef = useRef<{ pageEl: HTMLElement; page: number; x0: number; y0: number } | null>(null)
  const [dragBox, setDragBox] = useState<DragBox | null>(null)

  const jumpToPage = useCallback((pageNum: number): void => {
    const root = containerRef.current
    if (!root) return
    const target = root.querySelector<HTMLElement>(`.pdf-page[data-page="${pageNum}"]`)
    if (target) target.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior })
  }, [])

  useEffect(() => {
    jumpRequestRef.current = jumpToPage
    return () => {
      jumpRequestRef.current = null
    }
  }, [jumpRequestRef, jumpToPage])

  // Load the document once per path: read ONLY Page 1's unscaled dimensions up front so
  // even a 500-page PDF mounts instantaneously instead of calling getPage(1..N) sequentially.
  useEffect(() => {
    let cancelled = false
    baseDimsRef.current = []
    setBaseVersion((v) => v + 1)
    setNumPages(0)
    setOutline([])
    onOutlineCount(0)
    setError(null)
    pdfRef.current = null
    const task = pdfjs.getDocument({ url: assetUrl(path) })
    task.promise
      .then(async (pdf) => {
        if (cancelled) return
        pdfRef.current = pdf
        const total = pdf.numPages
        const first = await pdf.getPage(1)
        if (cancelled) return
        const vp1 = first.getViewport({ scale: 1 })
        baseDimsRef.current = Array.from({ length: total }, (_, idx) => ({
          num: idx + 1,
          w: vp1.width,
          h: vp1.height
        }))
        setNumPages(total)
        setBaseVersion((v) => v + 1)
        onPageProgress(1, total)
        try {
          const rawOutline = await pdf.getOutline()
          if (!cancelled) {
            const flat = flattenOutline(rawOutline)
            setOutline(flat)
            onOutlineCount(flat.length)
          }
        } catch {
          /* outline optional */
        }
      })
      .catch((e) => !cancelled && setError(String(e?.message || e)))
    return () => {
      cancelled = true
      void task.destroy()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- callbacks are stable refs from parent
  }, [path])

  // Pure O(N) math on zoom — zero IPC/worker round-trips!
  const doc = useMemo(() => {
    void baseVersion
    return {
      scale,
      pages: baseDimsRef.current.map((d) => ({
        num: d.num,
        w: Math.round(d.w * scale),
        h: Math.round(d.h * scale)
      }))
    }
  }, [scale, baseVersion])

  // Track visible page number on scroll (rAF-throttled).
  useEffect(() => {
    const root = containerRef.current
    if (!root || !numPages) return
    let raf = 0
    const updateCurrent = (): void => {
      raf = 0
      const mid = root.scrollTop + root.clientHeight * 0.35
      const els = root.querySelectorAll<HTMLElement>('.pdf-page')
      let current = 1
      for (const el of els) {
        if (el.offsetTop <= mid) current = Number(el.dataset.page) || current
        else break
      }
      onPageProgress(current, numPages)
    }
    const onScroll = (): void => {
      if (!raf) raf = requestAnimationFrame(updateCurrent)
    }
    root.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      root.removeEventListener('scroll', onScroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPageProgress is stable
  }, [numPages])

  // Render canvas (at Retina DPR) + text layer only for pages NEAR the viewport,
  // cancelling in-flight RenderTasks when scrolled past and freeing canvases far away.
  useEffect(() => {
    const pdf = pdfRef.current
    const root = containerRef.current
    if (!pdf || !root || doc.pages.length === 0) return
    const docScale = doc.scale
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let cancelled = false
    const queue: HTMLElement[] = []
    const activeTasks = new Map<number, pdfjs.RenderTask>()
    let running = false

    const render = async (el: HTMLElement): Promise<void> => {
      const pageNum = Number(el.dataset.page)
      if (el.dataset.renderedScale === String(docScale)) return
      const page = await pdf.getPage(pageNum)
      if (cancelled || el.dataset.near !== '1') return

      // Lazily refine unscaled dimensions if this page differs from Page 1 (e.g. landscape figure).
      const unscaled = page.getViewport({ scale: 1 })
      const curBase = baseDimsRef.current[pageNum - 1]
      if (curBase && (Math.abs(curBase.w - unscaled.width) > 1 || Math.abs(curBase.h - unscaled.height) > 1)) {
        baseDimsRef.current[pageNum - 1] = { num: pageNum, w: unscaled.width, h: unscaled.height }
        setBaseVersion((v) => v + 1)
      }

      const vp = page.getViewport({ scale: docScale })
      const canvas = el.querySelector('canvas')!
      canvas.width = Math.floor(vp.width * dpr)
      canvas.height = Math.floor(vp.height * dpr)
      canvas.style.width = `${vp.width}px`
      canvas.style.height = `${vp.height}px`

      const rTask = page.render({
        canvasContext: canvas.getContext('2d')!,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined
      })
      activeTasks.set(pageNum, rTask)
      try {
        await rTask.promise
      } finally {
        if (activeTasks.get(pageNum) === rTask) activeTasks.delete(pageNum)
      }
      if (cancelled || el.dataset.near !== '1') return

      const tl = el.querySelector<HTMLElement>('.textLayer')!
      tl.innerHTML = ''
      try {
        const textLayer = new pdfjs.TextLayer({
          textContentSource: await page.getTextContent(),
          container: tl,
          viewport: vp
        })
        await textLayer.render()
      } catch {
        /* text layer optional */
      }
      if (cancelled || el.dataset.near !== '1') return
      el.dataset.renderedScale = String(docScale)
      if (searchQuery.trim()) {
        highlightTextLayer(
          tl,
          searchQuery,
          activeHit && activeHit.page === pageNum ? activeHit.ordinal : null
        )
      }
    }

    const pump = async (): Promise<void> => {
      if (running) return
      running = true
      while (queue.length && !cancelled) {
        const el = queue.shift()!
        if (el.dataset.near === '1') await render(el).catch(() => undefined)
      }
      running = false
    }

    const release = (el: HTMLElement): void => {
      const pageNum = Number(el.dataset.page)
      activeTasks.get(pageNum)?.cancel()
      activeTasks.delete(pageNum)
      if (!el.dataset.renderedScale) return
      const canvas = el.querySelector('canvas')!
      canvas.width = 0
      canvas.height = 0
      el.querySelector<HTMLElement>('.textLayer')!.innerHTML = ''
      delete el.dataset.renderedScale
    }

    const near = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const el = e.target as HTMLElement
          const pageNum = Number(el.dataset.page)
          if (e.isIntersecting) {
            el.dataset.near = '1'
            queue.push(el)
          } else {
            el.dataset.near = '0'
            activeTasks.get(pageNum)?.cancel()
            activeTasks.delete(pageNum)
          }
        }
        void pump()
      },
      { root, rootMargin: '100% 0px' }
    )
    const far = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (!e.isIntersecting) release(e.target as HTMLElement)
      },
      { root, rootMargin: '400% 0px' }
    )
    const pages = Array.from(root.querySelectorAll<HTMLElement>('.pdf-page'))
    for (const el of pages) {
      if (el.dataset.renderedScale !== String(docScale)) delete el.dataset.renderedScale
      near.observe(el)
      far.observe(el)
    }
    return () => {
      cancelled = true
      for (const t of activeTasks.values()) t.cancel()
      activeTasks.clear()
      near.disconnect()
      far.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- searchQuery/activeHit handled by dedicated effect below
  }, [doc])

  // Refresh search <mark> highlights on already-rendered text layers whenever query/activeHit changes.
  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    const pages = Array.from(root.querySelectorAll<HTMLElement>('.pdf-page'))
    for (const el of pages) {
      if (!el.dataset.renderedScale) continue
      const pageNum = Number(el.dataset.page)
      const tl = el.querySelector<HTMLElement>('.textLayer')
      if (tl) {
        highlightTextLayer(
          tl,
          searchQuery,
          activeHit && activeHit.page === pageNum ? activeHit.ordinal : null
        )
      }
    }
  }, [searchQuery, activeHit])

  // Jump-to-highlight from clicks elsewhere (instant scroll so IntersectionObserver renders immediately).
  useEffect(
    () =>
      pdfBus.subscribe((id) => {
        const el = containerRef.current?.querySelector(`[data-hl-id="${id}"]`)
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
          el.classList.add('hl-flash')
          setTimeout(() => el.classList.remove('hl-flash'), 1200)
        }
      }),
    []
  )

  const goOutlineItem = async (node: OutlineNode): Promise<void> => {
    const pdf = pdfRef.current
    if (!pdf || !node.dest) return
    try {
      const destArr = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest
      if (!Array.isArray(destArr) || destArr.length === 0) return
      const ref = destArr[0]
      let pageNum = 1
      if (typeof ref === 'number') pageNum = ref + 1
      else if (ref && typeof ref === 'object') {
        pageNum = (await pdf.getPageIndex(ref as Parameters<typeof pdf.getPageIndex>[0])) + 1
      }
      jumpToPage(Math.max(1, Math.min(numPages, pageNum)))
    } catch {
      /* ignore unresolvable destination */
    }
  }

  // ---- text selection → highlight -----------------------------------------
  const createHl = (color: string, t: ToolbarState): void => {
    onCreate({ id: newId(), page: t.page, color, text: t.text, rects: t.rects, createdAt: Date.now() })
    window.getSelection()?.removeAllRanges()
    setToolbar(null)
  }

  const onMouseUp = (e: React.MouseEvent): void => {
    if (area) return finishArea(e)
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setToolbar(null)
      return
    }
    const range = sel.getRangeAt(0)
    const text = sel.toString().trim()
    const pageEl = (range.startContainer.parentElement as HTMLElement | null)?.closest('.pdf-page') as HTMLElement | null
    if (!text || !pageEl) {
      setToolbar(null)
      return
    }
    const pr = pageEl.getBoundingClientRect()
    const rects: HlRect[] = Array.from(range.getClientRects())
      .filter((r) => r.width > 1 && r.height > 1)
      .map((r) => ({
        left: (r.left - pr.left) / pr.width,
        top: (r.top - pr.top) / pr.height,
        width: r.width / pr.width,
        height: r.height / pr.height
      }))
    if (rects.length === 0) {
      setToolbar(null)
      return
    }
    const clientRects = range.getClientRects()
    const last = clientRects[clientRects.length - 1]
    const t: ToolbarState = { x: last.right, y: last.bottom, page: Number(pageEl.dataset.page), text, rects }
    if (auto) createHl(activeColor, t)
    else setToolbar(t)
  }

  // ---- area capture → image -------------------------------------------------
  const onMouseDown = (e: React.MouseEvent): void => {
    if (!area) return
    const pageEl = (e.target as HTMLElement).closest('.pdf-page') as HTMLElement | null
    if (!pageEl) return
    e.preventDefault()
    dragRef.current = { pageEl, page: Number(pageEl.dataset.page), x0: e.clientX, y0: e.clientY }
    setDragBox({ left: e.clientX, top: e.clientY, width: 0, height: 0 })
  }
  const onMouseMove = (e: React.MouseEvent): void => {
    const d = dragRef.current
    if (!d) return
    setDragBox({
      left: Math.min(d.x0, e.clientX),
      top: Math.min(d.y0, e.clientY),
      width: Math.abs(e.clientX - d.x0),
      height: Math.abs(e.clientY - d.y0)
    })
  }
  const finishArea = (e: React.MouseEvent): void => {
    const d = dragRef.current
    dragRef.current = null
    setDragBox(null)
    if (!d) return
    const left = Math.min(d.x0, e.clientX)
    const top = Math.min(d.y0, e.clientY)
    const bw = Math.abs(e.clientX - d.x0)
    const bh = Math.abs(e.clientY - d.y0)
    if (bw < 6 || bh < 6) return
    const canvas = d.pageEl.querySelector('canvas')
    if (!canvas || canvas.width === 0) return
    const pr = d.pageEl.getBoundingClientRect()
    const fx = canvas.width / pr.width
    const fy = canvas.height / pr.height
    const sx = Math.max(0, (left - pr.left) * fx)
    const sy = Math.max(0, (top - pr.top) * fy)
    const sw = Math.min(canvas.width - sx, bw * fx)
    const sh = Math.min(canvas.height - sy, bh * fy)
    if (sw < 4 || sh < 4) return
    const tmp = document.createElement('canvas')
    tmp.width = Math.round(sw)
    tmp.height = Math.round(sh)
    tmp.getContext('2d')!.drawImage(canvas, sx, sy, sw, sh, 0, 0, tmp.width, tmp.height)
    const rect: HlRect = {
      left: Math.max(0, (left - pr.left) / pr.width),
      top: Math.max(0, (top - pr.top) / pr.height),
      width: bw / pr.width,
      height: bh / pr.height
    }
    onCreateArea(d.page, tmp.toDataURL('image/png'), rect)
  }

  if (error) {
    return (
      <div className="pdf-view">
        <p className="empty-note" style={{ padding: 24 }}>
          Couldn&rsquo;t open this PDF: {error}
        </p>
      </div>
    )
  }

  return (
    <div className="pdf-body-wrap">
      {outlineOpen && outline.length > 0 && (
        <aside className="pdf-outline">
          <div className="pdf-outline-head">Contents</div>
          {outline.map((item, idx) => (
            <button
              type="button"
              key={idx}
              className="pdf-outline-item"
              style={{ paddingLeft: 10 + item.depth * 12 }}
              onClick={() => void goOutlineItem(item)}
              title={item.title}
            >
              {item.title}
            </button>
          ))}
        </aside>
      )}
      <div
        className={
          'pdf-view' + (area ? ' area-mode' : '') + (readingFilter ? ' pdf-reading-filter' : '')
        }
        ref={containerRef}
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
      >
        {doc.pages.length === 0 && <p className="empty-note" style={{ padding: 24 }}>Loading PDF…</p>}
        {doc.pages.map((p) => (
          <div
            key={p.num}
            className="pdf-page"
            data-page={p.num}
            style={
              {
                width: p.w,
                height: p.h,
                '--scale-factor': doc.scale,
                '--total-scale-factor': doc.scale
              } as React.CSSProperties
            }
          >
            <canvas />
            <div className="textLayer" />
            <div className="hl-overlay">
              {highlights
                .filter((h) => h.page === p.num)
                .map((h) => (
                  <div key={h.id}>
                    {h.rects.map((r, i) => (
                      <div
                        key={i}
                        data-hl-id={i === 0 ? h.id : undefined}
                        className={'hl-rect' + (h.kind === 'area' ? ' area' : '')}
                        style={
                          h.kind === 'area'
                            ? {
                                left: `${r.left * 100}%`,
                                top: `${r.top * 100}%`,
                                width: `${r.width * 100}%`,
                                height: `${r.height * 100}%`,
                                border: `2px solid ${h.color}`,
                                background: h.color + '1f'
                              }
                            : {
                                left: `${r.left * 100}%`,
                                top: `${r.top * 100}%`,
                                width: `${r.width * 100}%`,
                                height: `${r.height * 100}%`,
                                background: h.color + '66'
                              }
                        }
                      />
                    ))}
                    {h.rects[0] && (
                      <button
                        className="hl-del-handle"
                        title="Remove highlight"
                        style={{
                          left: `${(h.rects[0].left + h.rects[0].width) * 100}%`,
                          top: `${h.rects[0].top * 100}%`
                        }}
                        onClick={() => onDelete(h.id)}
                      >
                        ✕
                      </button>
                    )}
                  </div>
                ))}
            </div>
          </div>
        ))}
        {dragBox && (
          <div
            className="pdf-area-rect"
            style={{ left: dragBox.left, top: dragBox.top, width: dragBox.width, height: dragBox.height }}
          />
        )}
        {toolbar && (
          <div
            className="hl-toolbar"
            style={{
              left: Math.max(8, Math.min(toolbar.x, window.innerWidth - 200)),
              top: Math.max(8, Math.min(toolbar.y + 6, window.innerHeight - 48))
            }}
          >
            {HL_COLORS.map((c) => (
              <button
                key={c}
                className="hl-swatch"
                style={{ background: c }}
                onMouseDown={(e) => {
                  e.preventDefault()
                  createHl(c, toolbar)
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/** Right side pane: a PDF viewer whose highlights flow into the chosen note. */
export function PdfWorkspace({
  path,
  width,
  paneIndex
}: {
  path: string
  width?: number
  paneIndex?: number
}): React.JSX.Element {
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [scale, setScale] = useState(DEFAULT_SCALE)
  const [activeColor, setActiveColor] = useState<string>(() => localStorage.getItem('pdf.hlColor') || HL_COLORS[0])
  const [auto, setAuto] = useState<boolean>(() => localStorage.getItem('pdf.autoNote') !== 'off')
  const [readingFilter, setReadingFilter] = useState<boolean>(
    () => localStorage.getItem('pdf.readingFilter') === 'on'
  )
  const [area, setArea] = useState(false)
  const [outlineCount, setOutlineCount] = useState(0)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages, setTotalPages] = useState(0)
  const [pageInput, setPageInput] = useState('1')
  const [editingPage, setEditingPage] = useState(false)

  // In-PDF search state
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [hitIdx, setHitIdx] = useState(0)
  const findInputRef = useRef<HTMLInputElement>(null)
  const pageTextCacheRef = useRef<Map<number, string[]>>(new Map())
  const searchPdfRef = useRef<pdfjs.PDFDocumentProxy | null>(null)
  const jumpRequestRef = useRef<((page: number) => void) | null>(null)

  const closeSidePane = useStore((s) => s.closeSidePane)
  const view = useStore((s) => s.view)
  const activePath = useStore((s) => s.activePath)
  const sidePanes = useStore((s) => s.sidePanes)

  // Available open note targets for highlight insertion
  const noteTargets = useMemo(() => {
    const out: string[] = []
    if (view === 'editor' && activePath) out.push(activePath)
    for (const sp of sidePanes) {
      if (sp.kind === 'note' && !out.includes(sp.path)) out.push(sp.path)
    }
    if (out.length === 0 && activePath) out.push(activePath)
    return out
  }, [view, activePath, sidePanes])

  const [selectedTarget, setSelectedTarget] = useState<string>('')
  const effectiveTarget = noteTargets.includes(selectedTarget) ? selectedTarget : (noteTargets[0] ?? '')

  useEffect(() => {
    pageTextCacheRef.current = new Map()
    if (searchPdfRef.current) {
      void searchPdfRef.current.destroy()
      searchPdfRef.current = null
    }
    setFindQuery('')
    setHits([])
    setHitIdx(0)
    setOutlineOpen(false)
  }, [path])

  useEffect(() => {
    return () => {
      if (searchPdfRef.current) {
        void searchPdfRef.current.destroy()
        searchPdfRef.current = null
      }
    }
  }, [])

  // Lazy text extraction for in-PDF search
  useEffect(() => {
    const q = findQuery.trim().toLowerCase()
    if (!findOpen || !q || !totalPages) {
      setHits([])
      setHitIdx(0)
      return
    }
    let cancelled = false
    ;(async () => {
      if (!searchPdfRef.current) {
        searchPdfRef.current = await pdfjs.getDocument({ url: assetUrl(path) }).promise
      }
      const pdf = searchPdfRef.current
      if (cancelled || !pdf) return
      const found: SearchHit[] = []
      for (let n = 1; n <= totalPages; n++) {
        if (cancelled) return
        let spans = pageTextCacheRef.current.get(n)
        if (!spans) {
          const page = await pdf.getPage(n)
          const tc = await page.getTextContent()
          spans = tc.items.map((it) => ('str' in it && typeof it.str === 'string' ? it.str : ''))
          pageTextCacheRef.current.set(n, spans)
        }
        let ord = 0
        for (const str of spans) {
          const lower = str.toLowerCase()
          let pos = 0
          let at = lower.indexOf(q, pos)
          while (at !== -1) {
            found.push({ page: n, ordinal: ord++ })
            pos = at + q.length
            at = lower.indexOf(q, pos)
          }
        }
      }
      if (!cancelled) {
        setHits(found)
        setHitIdx(0)
        if (found[0]) jumpRequestRef.current?.(found[0].page)
      }
    })().catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [findOpen, findQuery, totalPages, path])

  const stepHit = (delta: -1 | 1): void => {
    if (!hits.length) return
    const next = (hitIdx + delta + hits.length) % hits.length
    setHitIdx(next)
    jumpRequestRef.current?.(hits[next].page)
  }

  useEffect(() => {
    let cancelled = false
    loadHighlights(path)
      .then((h) => !cancelled && setHighlights(h))
      .catch((err) => {
        if (!cancelled) {
          console.error(`Failed to load highlights for ${path}:`, err)
          setHighlights([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [path])

  const pickColor = (c: string): void => {
    setActiveColor(c)
    localStorage.setItem('pdf.hlColor', c)
  }
  const toggleAuto = (): void => {
    setAuto((a) => {
      localStorage.setItem('pdf.autoNote', a ? 'off' : 'on')
      return !a
    })
  }
  const toggleReadingFilter = (): void => {
    setReadingFilter((r) => {
      localStorage.setItem('pdf.readingFilter', r ? 'off' : 'on')
      return !r
    })
  }

  const mutate = (fn: (prev: Highlight[]) => Highlight[]): void => {
    setHighlights((prev) => {
      const next = fn(prev)
      void saveHighlights(path, next).then((err) => {
        if (err) useStore.setState({ saveError: `Couldn't save highlights: ${err}` })
      })
      return next
    })
  }

  const insertIntoNote = (md: string): void => {
    const target = effectiveTarget || useStore.getState().activePath
    if (!target) return
    if (!noteBus.insert(target, md)) {
      const cur = useStore.getState().texts[target] ?? ''
      useStore.getState().editNote(target, cur.replace(/\s*$/, '') + `\n\n${md}\n`)
    }
  }

  const safePdfPath = escapeParens(path)

  const onCreate = (hl: Highlight): void => {
    mutate((p) => [...p, hl])
    const text = hl.text.replace(/\n+/g, ' ').trim()
    insertIntoNote(`- ${text} [p.${hl.page}](hl:${safePdfPath}#${hl.id})`)
  }

  const onCreateArea = async (page: number, dataUrl: string, rect: HlRect): Promise<void> => {
    const base64 = dataUrl.split(',')[1] ?? ''
    const rel = await window.verso.saveAsset(`pdf-area-${newId()}.png`, base64)
    if (!rel) return
    const id = newId()
    mutate((p) => [
      ...p,
      { id, page, color: activeColor, text: `Area — p.${page}`, rects: [rect], kind: 'area', createdAt: Date.now() }
    ])
    const fname = path.split('/').pop()
    insertIntoNote(`- ![${fname} p.${page}|360](${escapeParens(rel)}) [p.${page}](hl:${safePdfPath}#${id})`)
  }

  const onPageProgress = useCallback(
    (cur: number, total: number): void => {
      setCurrentPage(cur)
      setTotalPages(total)
      if (!editingPage) setPageInput(String(cur))
    },
    [editingPage]
  )

  const commitPageJump = (raw: string): void => {
    setEditingPage(false)
    const n = parseInt(raw, 10)
    if (Number.isFinite(n) && totalPages > 0) {
      const clamped = Math.max(1, Math.min(totalPages, n))
      setCurrentPage(clamped)
      setPageInput(String(clamped))
      jumpRequestRef.current?.(clamped)
    } else {
      setPageInput(String(currentPage))
    }
  }

  const name = path.split('/').pop()
  const pct = Math.round((scale / DEFAULT_SCALE) * 100)
  const activeHit = findOpen && hits[hitIdx] ? hits[hitIdx] : null

  return (
    <div
      className="pdf-pane"
      style={width ? { width } : undefined}
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && (e.key === 'f' || e.key === 'F')) {
          e.preventDefault()
          e.stopPropagation()
          setFindOpen(true)
          requestAnimationFrame(() => findInputRef.current?.focus())
        }
      }}
    >
      <div className="pdf-pane-head">
        <span className="pdf-pane-title" title={path}>
          {name}
        </span>
        <div className="pane-head-actions">
          {noteTargets.length > 1 ? (
            <select
              className="pdf-target-sel"
              value={effectiveTarget}
              title="Target note for new highlights"
              onChange={(e) => setSelectedTarget(e.target.value)}
            >
              {noteTargets.map((p) => (
                <option key={p} value={p}>
                  → {basename(p)}
                </option>
              ))}
            </select>
          ) : effectiveTarget ? (
            <span className="pdf-target-badge" title={`Highlights insert into ${effectiveTarget}`}>
              → {basename(effectiveTarget)}
            </span>
          ) : null}
          <button className="icon-btn" title="Close PDF" onClick={() => closeSidePane(paneIndex)}>
            ✕
          </button>
        </div>
      </div>
      <div className="pdf-toolbar">
        {outlineCount > 0 && (
          <button
            className={'pdf-tool toggle' + (outlineOpen ? ' on' : '')}
            title="Table of contents"
            onClick={() => setOutlineOpen((o) => !o)}
          >
            ☰
          </button>
        )}
        {totalPages > 0 && (
          <span className="pdf-page-jump" title="Type page number and press Enter">
            <input
              className="pdf-page-in"
              value={editingPage ? pageInput : String(currentPage)}
              onFocus={(e) => {
                setEditingPage(true)
                setPageInput(String(currentPage))
                e.currentTarget.select()
              }}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                else if (e.key === 'Escape') {
                  setEditingPage(false)
                  setPageInput(String(currentPage))
                  e.currentTarget.blur()
                }
              }}
              onBlur={(e) => commitPageJump(e.currentTarget.value)}
            />
            <span className="pdf-page-total">/ {totalPages}</span>
          </span>
        )}
        <span className="pdf-tool-sep" />
        <button
          className="pdf-tool"
          title="Zoom out"
          disabled={scale <= ZOOM_MIN}
          onClick={() => setScale((s) => Math.max(ZOOM_MIN, round2(s - ZOOM_STEP)))}
        >
          −
        </button>
        <span className="pdf-zoom" title="Reset zoom" onClick={() => setScale(DEFAULT_SCALE)}>
          {pct}%
        </span>
        <button
          className="pdf-tool"
          title="Zoom in"
          disabled={scale >= ZOOM_MAX}
          onClick={() => setScale((s) => Math.min(ZOOM_MAX, round2(s + ZOOM_STEP)))}
        >
          ＋
        </button>
        <span className="pdf-tool-sep" />
        {HL_COLORS.map((c) => (
          <button
            key={c}
            className={'hl-swatch' + (activeColor === c ? ' active' : '')}
            style={{ background: c }}
            title="Highlight colour"
            onClick={() => pickColor(c)}
          />
        ))}
        <span className="pdf-tool-sep" />
        <button
          className={'pdf-tool toggle' + (auto ? ' on' : '')}
          title="Create a note automatically when you highlight text"
          onClick={toggleAuto}
        >
          Auto
        </button>
        <button
          className={'pdf-tool toggle' + (area ? ' on' : '')}
          title="Area highlight — drag a box to capture a region as an image note"
          onClick={() => setArea((a) => !a)}
        >
          ▣ Area
        </button>
        <button
          className={'pdf-tool toggle' + (readingFilter ? ' on' : '')}
          title="Harmonize PDF page background with current theme"
          onClick={toggleReadingFilter}
        >
          ☾
        </button>
        <button
          className={'pdf-tool toggle' + (findOpen ? ' on' : '')}
          title="Search in PDF (⌘F)"
          onClick={() => {
            setFindOpen((f) => {
              if (!f) requestAnimationFrame(() => findInputRef.current?.focus())
              return !f
            })
          }}
        >
          ⌕
        </button>
      </div>
      {findOpen && (
        <div className="pdf-find-bar">
          <input
            ref={findInputRef}
            className="find-input"
            placeholder="Search in PDF…"
            value={findQuery}
            onChange={(e) => setFindQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setFindOpen(false)
              } else if (e.key === 'Enter') {
                e.preventDefault()
                stepHit(e.shiftKey ? -1 : 1)
              }
            }}
          />
          <span className="find-count">
            {findQuery.trim() ? `${hits.length ? hitIdx + 1 : 0}/${hits.length}` : ''}
          </span>
          <button className="find-btn" disabled={!hits.length} onClick={() => stepHit(-1)} title="Previous match">
            ↑
          </button>
          <button className="find-btn" disabled={!hits.length} onClick={() => stepHit(1)} title="Next match">
            ↓
          </button>
          <button className="find-btn find-close" onClick={() => setFindOpen(false)} title="Close (Esc)">
            ×
          </button>
        </div>
      )}
      <PdfView
        path={path}
        highlights={highlights}
        scale={scale}
        activeColor={activeColor}
        auto={auto}
        area={area}
        readingFilter={readingFilter}
        searchQuery={findOpen ? findQuery : ''}
        activeHit={activeHit}
        outlineOpen={outlineOpen}
        onOutlineCount={setOutlineCount}
        onPageProgress={onPageProgress}
        jumpRequestRef={jumpRequestRef}
        onCreate={onCreate}
        onCreateArea={onCreateArea}
        onDelete={(id) => mutate((p) => p.filter((h) => h.id !== id))}
      />
    </div>
  )
}
