import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { dirname, parseTarget, splitWikiLink, stripMd } from '../lib/links'
import { fuzzyScore } from '../lib/search'
import { buildSupertagIndex, normTag, supertagsForNote, supertagsFromParsed } from '../lib/supertags'
import { isComposing } from '../lib/ime'

interface Candidate {
  path: string
  name: string
  folder: string
  insert: string
  supertag?: string
}

function unwrapLink(v: string): { rawTarget: string; label: string; isWiki: boolean } {
  const trimmed = v.trim()
  const m = trimmed.match(/^\[\[([^\]\n]+)\]\]$/)
  if (m) {
    const { linkPart, alias } = splitWikiLink(m[1])
    const base = linkPart.split('#')[0].split('/').pop() ?? linkPart
    return { rawTarget: m[1], label: alias ?? base, isWiki: true }
  }
  return { rawTarget: trimmed, label: trimmed, isWiki: false }
}

function useLinkCandidates(query: string, targetTag?: string, restrictToTag = true): {
  items: Candidate[]
  exactMatch: boolean
} {
  const files = useStore((s) => s.files)
  const parsed = useStore((s) => s.parsed)

  const stIndex = useMemo(() => buildSupertagIndex(supertagsFromParsed(parsed)), [parsed])

  const allCandidates = useMemo<Candidate[]>(() => {
    const counts = new Map<string, number>()
    for (const f of files) {
      const k = f.name.toLowerCase()
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    const wantTag = targetTag && restrictToTag ? normTag(targetTag) : ''
    const out: Candidate[] = []
    for (const f of files) {
      if (f.path.startsWith('Tags/')) continue
      const note = parsed[f.path]
      const noteTags = note?.tags ?? []
      if (wantTag && !noteTags.some((t) => normTag(t) === wantTag)) continue
      const st = supertagsForNote(noteTags, stIndex)[0]?.name
      const ambiguous = (counts.get(f.name.toLowerCase()) ?? 0) > 1
      const folder = dirname(f.path)
      out.push({
        path: f.path,
        name: f.name,
        folder: folder === '.' ? '' : folder,
        insert: ambiguous ? stripMd(f.path) : f.name,
        supertag: st
      })
    }
    return out
  }, [files, parsed, stIndex, targetTag, restrictToTag])

  return useMemo(() => {
    const q = query.trim()
    const ql = q.toLowerCase()
    const exactMatch = !!q && files.some((f) => f.name.toLowerCase() === ql)
    if (!q) return { items: allCandidates.slice(0, 20), exactMatch }
    const scored = allCandidates
      .map((c) => {
        const sName = fuzzyScore(q, c.name)
        const sPath = fuzzyScore(q, c.path)
        const best = Math.max(sName, sPath)
        const starts = c.name.toLowerCase().startsWith(ql)
        const sub = c.name.toLowerCase().includes(ql)
        return { c, best, starts, sub }
      })
      .filter((x) => x.best >= 0)
      .sort((a, b) => Number(b.starts) - Number(a.starts) || Number(b.sub) - Number(a.sub) || b.best - a.best)
      .slice(0, 20)
      .map((x) => x.c)
    return { items: scored, exactMatch }
  }, [allCandidates, files, query])
}

/**
 * Fuzzy `[[Note]]` picker for relational `link` properties in PropertiesPanel,
 * EntityCard, and BaseView cells. Supports optional supertag target filtering
 * and inline entity creation.
 */
export function LinkPicker({
  value,
  targetTag,
  onCommit,
  onOpenNote,
  autoOpen = false,
  onClose
}: {
  value: unknown
  targetTag?: string
  onCommit: (v: unknown) => void
  onOpenNote?: (raw: string, side?: boolean) => void
  autoOpen?: boolean
  onClose?: () => void
}): React.JSX.Element {
  const navigate = useStore((s) => s.navigate)
  const ensureEntity = useStore((s) => s.ensureEntity)
  const parsed = useStore((s) => s.parsed)
  const resolveLink = useStore((s) => s.resolveLink)
  const fileResolver = useStore((s) => s.fileResolver)
  const index = useStore((s) => s.index)
  void fileResolver
  void index

  const rawStr = typeof value === 'string' ? value.trim() : ''
  const { rawTarget, label } = unwrapLink(rawStr)
  const resolvedPath = rawTarget ? resolveLink(parseTarget(rawTarget).page) : null
  const stIndex = useMemo(() => buildSupertagIndex(supertagsFromParsed(parsed)), [parsed])
  const linkedSupertag = useMemo(() => {
    if (!resolvedPath) return undefined
    const tags = parsed[resolvedPath]?.tags ?? []
    return supertagsForNote(tags, stIndex)[0]?.name
  }, [resolvedPath, parsed, stIndex])

  const [open, setOpen] = useState(autoOpen)
  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null)

  const anchorRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const close = (): void => {
    setOpen(false)
    setQuery('')
    setShowAll(false)
    onClose?.()
  }

  const { items, exactMatch } = useLinkCandidates(query, targetTag, !showAll)
  const canCreate = query.trim().length > 0 && !exactMatch
  const totalRows = items.length + (canCreate ? 1 : 0)

  useEffect(() => {
    if (sel >= totalRows) setSel(Math.max(0, totalRows - 1))
  }, [sel, totalRows])

  useEffect(() => {
    if (!open) return
    const r = anchorRef.current?.getBoundingClientRect()
    if (!r) return
    const width = Math.max(r.width, 240)
    const estHeight = 280
    setAt({
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      top: r.bottom + 4 + estHeight > window.innerHeight ? Math.max(8, r.top - estHeight - 4) : r.bottom + 4,
      width
    })
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!popRef.current?.contains(t) && !anchorRef.current?.contains(t)) close()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close only resets local state + onClose
  }, [open])

  const pickNote = (insert: string): void => {
    onCommit(`[[${insert}]]`)
    close()
  }

  const createAndLink = async (): Promise<void> => {
    const q = query.trim()
    if (!q) return
    if (targetTag) {
      await ensureEntity(q, targetTag)
    }
    onCommit(`[[${q}]]`)
    close()
  }

  const openLinked = (e: React.MouseEvent): void => {
    e.stopPropagation()
    if (!rawTarget) return
    const side = e.metaKey || e.ctrlKey
    if (onOpenNote) onOpenNote(rawTarget, side)
    else void navigate(rawTarget, side)
  }

  return (
    <div className="link-picker" ref={anchorRef}>
      {rawTarget ? (
        <div className="link-picker-val">
          <button
            type="button"
            className={'link-picker-chip' + (resolvedPath ? '' : ' unresolved') + (linkedSupertag ? ' is-entity' : '')}
            onClick={openLinked}
            title={resolvedPath ? `${resolvedPath} (⌘-click to open beside)` : `Create/open ${rawTarget}`}
          >
            <span className="link-picker-title">{label}</span>
            {linkedSupertag && <span className="link-picker-badge">#{linkedSupertag}</span>}
          </button>
          <button
            type="button"
            className="prop-jump"
            title="Change linked note"
            onClick={(e) => {
              e.stopPropagation()
              setOpen((v) => !v)
            }}
          >
            ✎
          </button>
          <button
            type="button"
            className="prop-jump"
            title="Clear link"
            onClick={(e) => {
              e.stopPropagation()
              onCommit('')
            }}
          >
            ✕
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="link-picker-empty"
          onClick={() => setOpen((v) => !v)}
        >
          {targetTag ? `＋ Link #${targetTag}…` : '＋ Link note…'}
        </button>
      )}

      {open && at && (
        <div
          className="link-picker-pop"
          ref={popRef}
          style={{ left: at.left, top: at.top, minWidth: at.width }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="link-picker-head">
            <input
              ref={inputRef}
              className="link-picker-input"
              placeholder={targetTag && !showAll ? `Search #${targetTag}…` : 'Search notes…'}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setSel(0)
              }}
              onKeyDown={(e) => {
                if (isComposing(e)) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  close()
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setSel((s) => Math.min(Math.max(0, totalRows - 1), s + 1))
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setSel((s) => Math.max(0, s - 1))
                } else if (e.key === 'Enter') {
                  e.preventDefault()
                  if (sel < items.length && items[sel]) pickNote(items[sel].insert)
                  else if (canCreate) void createAndLink()
                }
              }}
            />
            {targetTag && (
              <button
                type="button"
                className="link-picker-scope"
                onClick={() => setShowAll((v) => !v)}
                title={showAll ? `Filter to #${targetTag}` : 'Search all notes in vault'}
              >
                {showAll ? 'All notes' : `#${targetTag}`}
              </button>
            )}
          </div>
          <div className="link-picker-list">
            {items.length === 0 && !canCreate && (
              <div className="link-picker-none">
                {targetTag && !showAll ? `No #${targetTag} notes yet` : 'No matching notes'}
              </div>
            )}
            {items.map((c, i) => (
              <div
                key={c.path}
                className={'link-picker-item' + (i === sel ? ' sel' : '')}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  pickNote(c.insert)
                }}
              >
                <span className="link-picker-item-name">{c.name}</span>
                {c.supertag ? (
                  <span className="link-picker-badge">#{c.supertag}</span>
                ) : (
                  c.folder && <span className="link-picker-item-dir">{c.folder}</span>
                )}
              </div>
            ))}
            {canCreate && (
              <div
                className={'link-picker-item create' + (sel === items.length ? ' sel' : '')}
                onMouseEnter={() => setSel(items.length)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  void createAndLink()
                }}
              >
                <span className="link-picker-item-name">
                  ＋ Create &ldquo;{query.trim()}&rdquo;{targetTag ? ` (#${targetTag})` : ''}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * Interactive chip-list editor for `list` properties, with `[[` fuzzy note completion
 * so multi-link relational fields (`attendees`, `authors`, `related`) work seamlessly.
 */
export function LinkListEditor({
  value,
  targetTag,
  onCommit,
  onOpenNote
}: {
  value: unknown
  targetTag?: string
  onCommit: (v: string[]) => void
  onOpenNote?: (raw: string, side?: boolean) => void
}): React.JSX.Element {
  const navigate = useStore((s) => s.navigate)
  const ensureEntity = useStore((s) => s.ensureEntity)
  const resolveLink = useStore((s) => s.resolveLink)
  const fileResolver = useStore((s) => s.fileResolver)
  const index = useStore((s) => s.index)
  void fileResolver
  void index

  const list: string[] = useMemo(() => {
    if (Array.isArray(value)) return value.map(String).filter(Boolean)
    if (typeof value === 'string' && value.trim()) {
      return value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    }
    return []
  }, [value])

  const [draft, setDraft] = useState('')
  const [sel, setSel] = useState(0)
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const linkMode = draft.startsWith('[[') || (!!targetTag && draft.trim().length > 0)
  const linkQuery = draft.startsWith('[[') ? draft.slice(2).replace(/\]\]$/, '') : draft
  const { items, exactMatch } = useLinkCandidates(linkMode ? linkQuery : '', targetTag, true)
  const canCreate = linkMode && linkQuery.trim().length > 0 && !exactMatch
  const totalRows = items.length + (canCreate ? 1 : 0)

  useEffect(() => {
    if (!linkMode) {
      setAt(null)
      return
    }
    const r = wrapRef.current?.getBoundingClientRect()
    if (!r) return
    const width = Math.max(r.width, 220)
    const estHeight = 240
    setAt({
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      top: r.bottom + 4 + estHeight > window.innerHeight ? Math.max(8, r.top - estHeight - 4) : r.bottom + 4,
      width
    })
  }, [linkMode, draft])

  const append = (entry: string): void => {
    const clean = entry.trim()
    if (!clean) return
    if (!list.includes(clean)) onCommit([...list, clean])
    setDraft('')
    setSel(0)
  }

  const removeAt = (idx: number): void => {
    onCommit(list.filter((_, i) => i !== idx))
  }

  return (
    <div className="prop-list-ed" ref={wrapRef}>
      {list.map((item, idx) => {
        const u = unwrapLink(item)
        if (u.isWiki) {
          const resolved = resolveLink(parseTarget(u.rawTarget).page)
          return (
            <span key={idx + ':' + item} className={'prop-list-chip is-link' + (resolved ? '' : ' unresolved')}>
              <button
                type="button"
                className="prop-list-link"
                onClick={(e) => {
                  const side = e.metaKey || e.ctrlKey
                  if (onOpenNote) onOpenNote(u.rawTarget, side)
                  else void navigate(u.rawTarget, side)
                }}
              >
                {u.label}
              </button>
              <button type="button" className="prop-tag-x" title="Remove" onClick={() => removeAt(idx)}>
                ✕
              </button>
            </span>
          )
        }
        return (
          <span key={idx + ':' + item} className="prop-list-chip">
            <span>{item}</span>
            <button type="button" className="prop-tag-x" title="Remove" onClick={() => removeAt(idx)}>
              ✕
            </button>
          </span>
        )
      })}
      <input
        ref={inputRef}
        className="prop-list-in"
        value={draft}
        placeholder={list.length === 0 ? (targetTag ? `add #${targetTag}…` : 'add item or [[note…') : '＋'}
        onChange={(e) => {
          setDraft(e.target.value)
          setSel(0)
        }}
        onKeyDown={(e) => {
          if (isComposing(e)) return
          if (linkMode && (items.length > 0 || canCreate)) {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSel((s) => Math.min(Math.max(0, totalRows - 1), s + 1))
              return
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSel((s) => Math.max(0, s - 1))
              return
            }
            if (e.key === 'Escape') {
              e.preventDefault()
              setDraft('')
              return
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              if (sel < items.length && items[sel]) {
                append(`[[${items[sel].insert}]]`)
              } else if (canCreate) {
                const q = linkQuery.trim()
                if (targetTag) void ensureEntity(q, targetTag)
                append(`[[${q}]]`)
              }
              return
            }
          }
          if (e.key === 'Enter' || (e.key === ',' && !draft.startsWith('[['))) {
            if (draft.trim()) {
              e.preventDefault()
              append(draft.replace(/,$/, ''))
            }
          } else if (e.key === 'Backspace' && draft === '' && list.length > 0) {
            removeAt(list.length - 1)
          }
        }}
        onBlur={() => {
          if (draft.trim() && !draft.startsWith('[[')) append(draft)
          else setDraft('')
        }}
      />
      {linkMode && at && (items.length > 0 || canCreate) && (
        <div
          className="link-picker-pop"
          style={{ left: at.left, top: at.top, minWidth: at.width }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="link-picker-list">
            {items.map((c, i) => (
              <div
                key={c.path}
                className={'link-picker-item' + (i === sel ? ' sel' : '')}
                onMouseEnter={() => setSel(i)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  append(`[[${c.insert}]]`)
                  inputRef.current?.focus()
                }}
              >
                <span className="link-picker-item-name">{c.name}</span>
                {c.supertag ? (
                  <span className="link-picker-badge">#{c.supertag}</span>
                ) : (
                  c.folder && <span className="link-picker-item-dir">{c.folder}</span>
                )}
              </div>
            ))}
            {canCreate && (
              <div
                className={'link-picker-item create' + (sel === items.length ? ' sel' : '')}
                onMouseEnter={() => setSel(items.length)}
                onMouseDown={(e) => {
                  e.preventDefault()
                  const q = linkQuery.trim()
                  if (targetTag) void ensureEntity(q, targetTag)
                  append(`[[${q}]]`)
                  inputRef.current?.focus()
                }}
              >
                <span className="link-picker-item-name">
                  ＋ Create &ldquo;{linkQuery.trim()}&rdquo;{targetTag ? ` (#${targetTag})` : ''}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
