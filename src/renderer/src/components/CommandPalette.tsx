import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore, templatesFromFiles } from '../store'
import { dirname } from '../lib/links'
import { fuzzyScore, searchNotes } from '../lib/search'
import { REVEAL_LABEL } from '../lib/platform'
import { copyRichText } from '../lib/richText'
import { exportNotePdf } from '../lib/exportNote'
import { FolderPicker } from './FolderPicker'
import { isComposing } from '../lib/ime'

interface Item {
  id: string
  label: string
  hint?: string
  /** Keyboard shortcut, shown right-aligned. Putting it here rather than inside
   *  the label is what lets the palette double as the app's shortcut sheet: every
   *  command that has one shows it, in one column, every time you open it. */
  keys?: string
  icon: string
  /** Section heading shown above the first item carrying it. */
  group?: string
  run: (opts?: { side?: boolean }) => void
}

/** Mounted once at the app root; subscribes to nothing else while closed. */
export function CommandPalette(): React.JSX.Element | null {
  const open = useStore((s) => s.paletteOpen)
  if (!open) return null
  return <CommandPaletteBody />
}

function CommandPaletteBody(): React.JSX.Element {
  const setPalette = useStore((s) => s.setPalette)
  const files = useStore((s) => s.files)
  const history = useStore((s) => s.history)
  const activePath = useStore((s) => s.activePath)
  const templates = useMemo(() => templatesFromFiles(files), [files])
  const openNote = useStore((s) => s.openNote)
  const navigate = useStore((s) => s.navigate)
  const openView = useStore((s) => s.openView)
  const openTag = useStore((s) => s.openTag)
  const openModal = useStore((s) => s.openModal)
  const toggleTheme = useStore((s) => s.toggleTheme)
  const toggleZen = useStore((s) => s.toggleZen)
  const toggleMap = useStore((s) => s.toggleMap)
  const asMap = useStore((s) => !!(s.activePath && s.mapNotes[s.activePath]))
  const togglePin = useStore((s) => s.togglePin)
  const duplicateNote = useStore((s) => s.duplicateNote)
  const revealNote = useStore((s) => s.revealNote)
  const deleteNote = useStore((s) => s.deleteNote)
  const openInSidePane = useStore((s) => s.openInSidePane)
  const isPinned = useStore(
    (s) => !!(s.activePath && (s.parsed[s.activePath]?.frontmatter as { pinned?: unknown } | undefined)?.pinned)
  )
  const newFromTemplate = useStore((s) => s.newFromTemplate)
  const reloadVault = useStore((s) => s.reloadVault)

  const [query, setQuery] = useState('')
  const [sel, setSel] = useState(0)
  // The folder picker takes the palette's place rather than opening beside it —
  // one overlay at a time, and Escape still means "back out of all this".
  const [moving, setMoving] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 0)
    return () => clearTimeout(t)
  }, [])

  const close = (): void => setPalette(false)
  const act = (fn: () => void): void => {
    close()
    fn()
  }

  const uniqueUntitled = (): string => {
    const taken = new Set(files.map((f) => f.path.toLowerCase()))
    let name = 'Untitled.md'
    let i = 1
    while (taken.has(name.toLowerCase())) name = `Untitled ${i++}.md`
    return name.replace(/\.md$/i, '')
  }

  const nameOf = (p: string): string => files.find((f) => f.path === p)?.name ?? p.replace(/\.md$/i, '')

  const commands: Item[] = useMemo(() => {
    // Actions on the note you're looking at come FIRST: the palette is meant to be
    // the one way in, and "do something to this note" was the job it couldn't do.
    const forNote: Item[] = activePath
      ? [
          {
            id: 'note-side',
            label: 'Open this note beside the current one',
            icon: '◫',
            group: 'This note',
            run: () => act(() => openInSidePane(activePath))
          },
          {
            id: 'note-map',
            label: asMap ? 'Back from the mind map to the note' : 'Show this note as a mind map',
            icon: '⌥',
            keys: '⌘⇧M',
            group: 'This note',
            // The palette opens from any view, so bring the note up first.
            run: () =>
              act(() => {
                openNote(activePath)
                toggleMap(activePath)
              })
          },
          {
            id: 'note-pin',
            label: isPinned ? 'Unpin this note' : 'Pin this note to the top',
            icon: '★',
            group: 'This note',
            run: () => act(() => void togglePin(activePath))
          },
          {
            id: 'note-move',
            label: 'Move this note to a folder…',
            icon: '▸',
            group: 'This note',
            run: () => setMoving(activePath)
          },
          {
            id: 'note-dup',
            label: 'Duplicate this note',
            icon: '⧉',
            group: 'This note',
            run: () => act(() => void duplicateNote(activePath))
          },
          {
            id: 'note-copy-link',
            label: 'Copy a [[link]] to this note',
            icon: '⧉',
            group: 'This note',
            run: () => act(() => void navigator.clipboard.writeText(`[[${nameOf(activePath)}]]`))
          },
          {
            id: 'note-copy-rich',
            label: 'Copy note as Rich Text',
            icon: '⧉',
            group: 'This note',
            run: () =>
              act(() => {
                const md = useStore.getState().texts[activePath] ?? ''
                void copyRichText(md)
              })
          },
          {
            id: 'compile',
            label: 'Compile note from its links…',
            icon: '⧉',
            group: 'This note',
            run: () => act(() => openModal('compile'))
          },
          {
            id: 'export-pdf',
            label: 'Export note as PDF…',
            icon: '⤓',
            group: 'This note',
            run: () => act(() => void exportNotePdf(activePath))
          },
          {
            id: 'note-reveal',
            label: REVEAL_LABEL,
            icon: '⌕',
            group: 'This note',
            run: () => act(() => void revealNote(activePath))
          },
          {
            id: 'note-delete',
            label: 'Move this note to the Trash…',
            icon: '⌫',
            group: 'This note',
            run: () =>
              act(() => {
                if (window.confirm(`Move “${nameOf(activePath)}” to the Trash?`)) void deleteNote(activePath)
              })
          }
        ]
      : []
    return [
      ...forNote,
      {
        id: 'new',
        label: 'New note',
        keys: '⌘N',
        icon: '＋',
        group: 'Create',
        run: (opts) => act(() => void navigate(uniqueUntitled(), opts?.side))
      },
      ...templates.map((t) => ({
        id: `tmpl:${t.path}`,
        label: `New from template: ${t.name}`,
        icon: '▤',
        group: 'Create',
        run: () => act(() => void newFromTemplate(t.path))
      })),
      {
        id: 'task-today',
        label: 'Add a task to today',
        keys: '⌘⇧T',
        icon: '✓',
        group: 'Create',
        run: () => act(() => openModal('task'))
      },
      { id: 'journal', label: 'Open Journal', keys: '⌘D', icon: '☼', group: 'Go to', run: () => act(() => openView('journal')) },
      { id: 'todos', label: 'Open Todos', icon: '✓', group: 'Go to', run: () => act(() => openView('todos')) },
      { id: 'graph', label: 'Open Graph', icon: '⦿', group: 'Go to', run: () => act(() => openView('graph')) },
      { id: 'bases', label: 'Open Bases', icon: '▦', group: 'Go to', run: () => act(() => openView('database')) },
      { id: 'tags', label: 'Open Tags', icon: '#', group: 'Go to', run: () => act(() => openTag(null)) },
      { id: 'assets', label: 'Open Assets', icon: '⧉', group: 'Go to', run: () => act(() => openView('assets')) },
      { id: 'zen', label: 'Zen mode — hide everything but the note', keys: '⌘⌥\\', icon: '◻', group: 'View', run: () => act(() => toggleZen()) },
      { id: 'sidebar', label: 'Toggle the sidebar', keys: '⌘\\', icon: '◧', group: 'View', run: () => act(() => useStore.getState().toggleSidebar()) },
      { id: 'rightbar', label: 'Toggle the right panel', keys: '⌘⇧\\', icon: '◨', group: 'View', run: () => act(() => useStore.getState().toggleRightbar()) },
      { id: 'theme', label: 'Cycle theme (dark / paper / light)', icon: '☾', group: 'View', run: () => act(() => toggleTheme()) },
      { id: 'reload', label: 'Reload / re-scan vault folder', icon: '⟳', group: 'App', run: () => act(() => void reloadVault()) },
      { id: 'settings', label: 'Open Settings', icon: '⚙', group: 'App', run: () => act(() => openModal('settings')) },
      { id: 'help', label: 'Open Help & shortcuts', icon: '?', group: 'App', run: () => act(() => openModal('help')) }
    ]
    // eslint-disable-next-line react-hooks/exhaustive-deps -- action references from store are stable
  }, [asMap, templates, files, activePath, isPinned])

  // Most-recently-opened notes (deduped, newest first), for the empty-query view.
  const fileByPath = useMemo(() => new Map(files.map((f) => [f.path, f])), [files])
  const recent: Item[] = useMemo(() => {
    const seen = new Set<string>()
    const out: Item[] = []
    for (let i = history.length - 1; i >= 0 && out.length < 7; i--) {
      const e = history[i]
      if (e.kind !== 'note') continue
      const p = e.path
      if (p === activePath || seen.has(p)) continue
      seen.add(p)
      const f = fileByPath.get(p)
      if (!f) continue
      out.push({
        id: `recent:${p}`,
        label: f.name,
        hint: dirname(p),
        icon: '◷',
        group: 'Recent',
        run: (opts) => act(() => (opts?.side ? openInSidePane(p) : openNote(p)))
      })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openNote/openInSidePane are stable
  }, [history, activePath, fileByPath])

  const items: Item[] = useMemo(() => {
    const q = query.trim()
    if (!q) return [...recent, ...commands]
    const ql = q.toLowerCase()
    const scored = commands
      .map((c) => ({ c, s: fuzzyScore(q, c.label), sub: c.label.toLowerCase().includes(ql) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => Number(b.sub) - Number(a.sub) || b.s - a.s)
    // A command the query spells out (substring) is a strong hit; a scattered fuzzy
    // match ("reading" → "REloAD … fInG…") is weak and must not outrank notes.
    const strongCmds = scored.filter((x) => x.sub).map((x) => x.c)
    const weakCmds = scored.filter((x) => !x.sub).map((x) => x.c)
    // Read `texts` imperatively: the map is mutated in place while typing, so a
    // subscription would never fire anyway — and the palette already re-renders
    // on every query keystroke, which is exactly when this needs to be fresh.
    const noteHits: Item[] = searchNotes(q, files, useStore.getState().texts, 12, {
      aliasOf: (p) => useStore.getState().parsed[p]?.aliases ?? [],
      parsed: useStore.getState().parsed
    }).map((h) => ({
      id: `note:${h.path}`,
      label: h.name,
      hint: h.snippet || h.path,
      icon: '▢',
      group: 'Notes',
      run: (opts) => act(() => (opts?.side ? openInSidePane(h.path) : openNote(h.path)))
    }))
    const create: Item[] = files.some((f) => f.name.toLowerCase() === q.toLowerCase())
      ? []
      : [
          {
            id: 'create',
            label: `Create note “${q}”`,
            icon: '＋',
            run: (opts) => act(() => void navigate(q, opts?.side))
          }
        ]
    // A note whose NAME starts with the query is what you meant — it goes first.
    const nameHit = (it: Item): boolean => it.label.toLowerCase().startsWith(ql)
    const topNotes = noteHits.filter(nameHit)
    const otherNotes = noteHits.filter((it) => !nameHit(it))
    return [...topNotes, ...strongCmds, ...otherNotes, ...weakCmds, ...create]
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openNote/openInSidePane/navigate are stable
  }, [query, commands, recent, files])

  useEffect(() => {
    if (sel >= items.length) setSel(Math.max(0, items.length - 1))
  }, [items.length, sel])

  const kbdNav = useRef(false)

  const onKey = (e: React.KeyboardEvent): void => {
    if (isComposing(e)) return
    if (e.key === 'Escape') return e.preventDefault(), close()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      kbdNav.current = true
      return setSel((s) => Math.min(items.length - 1, s + 1))
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      kbdNav.current = true
      return setSel((s) => Math.max(0, s - 1))
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      items[sel]?.run({ side: e.metaKey || e.ctrlKey })
    }
  }

  if (moving) return <FolderPicker path={moving} name={nameOf(moving)} onClose={close} />

  return (
    <div className="palette-overlay" onMouseDown={close}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="palette-input"
          placeholder="Search notes or run a command… (⌘↵ opens beside)"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setSel(0)
          }}
          onKeyDown={onKey}
        />
        <div className="palette-list">
          {items.length === 0 && <div className="palette-empty">No matches</div>}
          {items.map((it, i) => (
            <div key={'w:' + it.id}>
              {it.group && it.group !== items[i - 1]?.group && <div className="palette-group">{it.group}</div>}
              <div
                key={it.id}
                className={'palette-item' + (i === sel ? ' sel' : '')}
                ref={
                  i === sel
                    ? (el) => {
                        if (kbdNav.current) el?.scrollIntoView({ block: 'nearest' })
                      }
                    : undefined
                }
                onMouseEnter={() => {
                  kbdNav.current = false
                  setSel(i)
                }}
                onMouseDown={(e) => {
                  e.preventDefault()
                  it.run({ side: e.metaKey || e.ctrlKey })
                }}
              >
                <span className="palette-icon">{it.icon}</span>
                <span className="palette-label">{it.label}</span>
                {it.hint && <span className="palette-hint">{it.hint}</span>}
                {it.keys && <span className="palette-keys">{it.keys}</span>}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
