import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useStore } from '../store'
import { tendReport, type Suggestion, type BrokenLink } from '../lib/tend'
import type { DuplicatePair } from '../lib/similar'
import { basename, dirname } from '../lib/links'
import { CompareView } from './CompareView'
import { FolderPicker } from './FolderPicker'
import type { NoteFile } from '@shared/types'
import { VaultLoadingNote } from './VaultLoading'

/** Most rows shown per section before the "+N more" tail. */
const ROW_CAP = 30

function age(mtime: number, now: number): string {
  const days = Math.floor((now - mtime) / (24 * 60 * 60 * 1000))
  if (days < 60) return `${days} days ago`
  const months = Math.floor(days / 30)
  return months < 24 ? `${months} months ago` : `${Math.floor(months / 12)} years ago`
}

function Section({
  label,
  count,
  hint,
  defaultOpen = false,
  children
}: {
  label: string
  count: number
  hint: string
  defaultOpen?: boolean
  children: React.ReactNode
}): React.JSX.Element | null {
  const [open, setOpen] = useState(defaultOpen)
  if (count === 0) return null
  return (
    <div className="tend-section">
      <h3 className="bl-section-head" onClick={() => setOpen((v) => !v)}>
        <ChevronRight className={'bl-caret' + (open ? ' open' : '')} />
        {count} {label}
        {count === 1 ? '' : 's'}
        <span className="tend-hint">{hint}</span>
      </h3>
      {open && children}
    </div>
  )
}

/** Clickable note name with its folder as a dim hint. */
function NoteRef({ file }: { file: { path: string; name: string } }): React.JSX.Element {
  const openNote = useStore((s) => s.openNote)
  const dir = dirname(file.path)
  return (
    <span className="tend-note" role="link" tabIndex={0} onClick={() => openNote(file.path)}>
      {file.name}
      {dir && <span className="tend-dir">{dir}</span>}
    </span>
  )
}

function SuggestionRow({ s }: { s: Suggestion }): React.JSX.Element {
  const openNote = useStore((st) => st.openNote)
  const linkAllUnlinked = useStore((st) => st.linkAllUnlinked)
  const files = useStore((st) => st.files)
  const nameOf = (p: string): string => files.find((f) => f.path === p)?.name ?? p
  return (
    <div className="tend-row">
      <NoteRef file={{ path: s.path, name: s.name }} />
      <span className="tend-detail">
        mentioned in{' '}
        {s.sources.slice(0, 4).map((p, i) => (
          <span key={p}>
            {i > 0 && ', '}
            <span className="tend-src" role="link" tabIndex={0} onClick={() => openNote(p)}>
              {nameOf(p)}
            </span>
          </span>
        ))}
        {s.sources.length > 4 && ` +${s.sources.length - 4} more`} — without a link
      </span>
      <button
        className="bl-link-btn"
        title="Turn every mention into a [[link]]"
        onClick={() => void linkAllUnlinked(s.path)}
      >
        ↩ Link all
      </button>
    </div>
  )
}

function BrokenRow({ b }: { b: BrokenLink }): React.JSX.Element {
  const openNote = useStore((st) => st.openNote)
  const navigate = useStore((st) => st.navigate)
  const files = useStore((st) => st.files)
  const nameOf = (p: string): string => files.find((f) => f.path === p)?.name ?? p
  return (
    <div className="tend-row">
      <span className="tend-broken">[[{b.raw}]]</span>
      <span className="tend-detail">
        referenced in{' '}
        {b.sources.slice(0, 4).map((p, i) => (
          <span key={p}>
            {i > 0 && ', '}
            <span className="tend-src" role="link" tabIndex={0} onClick={() => openNote(p)}>
              {nameOf(p)}
            </span>
          </span>
        ))}
        {b.sources.length > 4 && ` +${b.sources.length - 4} more`} — but doesn't exist
      </span>
      <button className="bl-link-btn" title="Create this note" onClick={() => void navigate(b.raw)}>
        ＋ Create
      </button>
    </div>
  )
}

function DuplicateRow({
  d,
  onCompare
}: {
  d: DuplicatePair
  onCompare: (p: { a: string; b: string }) => void
}): React.JSX.Element {
  const openNote = useStore((st) => st.openNote)
  const nameOf = (p: string): string => basename(p)
  return (
    <div className="tend-row">
      <span className="tend-note" role="link" tabIndex={0} onClick={() => openNote(d.a)}>
        {nameOf(d.a)}
      </span>
      <span className="tend-detail">
        and{' '}
        <span className="tend-src" role="link" tabIndex={0} onClick={() => openNote(d.b)}>
          {nameOf(d.b)}
        </span>{' '}
        are {Math.round(d.score * 100)}% alike
      </span>
      <button className="bl-link-btn" title="Show what differs" onClick={() => onCompare({ a: d.a, b: d.b })}>
        ⇔ Compare
      </button>
    </div>
  )
}

function capped<T>(items: T[], render: (item: T) => React.ReactNode): React.ReactNode {
  return (
    <>
      {items.slice(0, ROW_CAP).map(render)}
      {items.length > ROW_CAP && <div className="tend-more">+{items.length - ROW_CAP} more</div>}
    </>
  )
}

/** The gardener: surfaces connections you haven't made and notes that need care. */
export function TendView(): React.JSX.Element {
  const files = useStore((s) => s.files)
  const index = useStore((s) => s.index)
  const openNote = useStore((s) => s.openNote)
  const tendIgnore = useStore((s) => s.tendIgnore)
  const setTendIgnore = useStore((s) => s.setTendIgnore)
  const [compare, setCompare] = useState<{ a: string; b: string } | null>(null)
  const [picking, setPicking] = useState(false)

  // The scan is vault-wide, so recompute only when the index generation changes
  // (the view is unmounted when not shown — nothing runs while typing elsewhere).
  const report = useMemo(() => {
    const { parsed, texts } = useStore.getState()
    return tendReport(
      files,
      parsed,
      texts,
      (raw) => index.resolvePath(raw),
      (p) => index.backlinkCount(p),
      Date.now(),
      tendIgnore
    )
  }, [files, index, tendIgnore])

  const total =
    report.duplicates.length +
    report.suggestions.length +
    report.orphans.length +
    report.stubs.length +
    report.stale.length +
    report.broken.length

  const randomNote = (): void => {
    const pool = files.filter((f) => !f.path.startsWith('Templates/') && !f.path.startsWith('Tags/'))
    if (pool.length) openNote(pool[Math.floor(Math.random() * pool.length)].path)
  }

  const noteRow = (f: NoteFile, extra?: string): React.ReactNode => (
    <div className="tend-row" key={f.path}>
      <NoteRef file={f} />
      {extra && <span className="tend-detail">{extra}</span>}
    </div>
  )

  return (
    <div className="scroll-area">
      {compare && <CompareView a={compare.a} b={compare.b} onClose={() => setCompare(null)} />}
      {picking && (
        <FolderPicker
          path=""
          name=""
          placeholder="Tend should ignore…"
          onPick={(f) => f && !tendIgnore.includes(f) && setTendIgnore([...tendIgnore, f])}
          onClose={() => setPicking(false)}
        />
      )}
      <div className="doc tend">
        <VaultLoadingNote what="Suggestions will change as more notes load." />
        <div className="tend-head">
          <h1>Tend</h1>
          <button className="btn ghost" onClick={randomNote} title="Open a random note — serendipity on demand">
            ⚂ Random note
          </button>
        </div>
        <p className="tend-intro">
          Connections you haven't made yet, and notes that need care. A healthy garden links together.
        </p>
        {/* Reference material — scripture, workout logs, imported archives — is
            full of notes that look alike and link to nothing. Reported forever,
            they bury the real finds and the page stops being worth opening. */}
        <div className="tend-ignore">
          <span className="tend-ignore-label">Not tended:</span>
          {tendIgnore.length === 0 && <span className="tend-detail">nothing yet</span>}
          {tendIgnore.map((f) => (
            <button
              key={f}
              className="tend-chip"
              title={`Tend ${f} again`}
              onClick={() => setTendIgnore(tendIgnore.filter((x) => x !== f))}
            >
              {f} <span className="tend-chip-x">×</span>
            </button>
          ))}
          <button className="btn ghost" onClick={() => setPicking(true)}>
            ＋ Ignore a folder…
          </button>
        </div>
        {total === 0 ? (
          <p className="tend-empty">Nothing to tend — the garden is healthy. 🌿</p>
        ) : (
          <>
            <Section
              label="suggested connection"
              count={report.suggestions.length}
              hint="notes mentioned by name, never linked"
              defaultOpen
            >
              {capped(report.suggestions, (s) => (
                <SuggestionRow key={s.path} s={s} />
              ))}
            </Section>
            <Section label="broken link" count={report.broken.length} hint="wikilinks pointing at nothing" defaultOpen>
              {capped(report.broken, (b) => (
                <BrokenRow key={b.raw} b={b} />
              ))}
            </Section>
            <Section
              label="possible duplicate"
              count={report.duplicates.length}
              hint="notes that say the same thing"
              defaultOpen
            >
              {capped(report.duplicates, (d) => (
                <DuplicateRow key={d.a + '\u0000' + d.b} d={d} onCompare={setCompare} />
              ))}
            </Section>
            <Section label="orphan" count={report.orphans.length} hint="no links in or out">
              {capped(report.orphans, (f) => noteRow(f))}
            </Section>
            <Section label="stub" count={report.stubs.length} hint="barely any content yet">
              {capped(report.stubs, (f) => noteRow(f))}
            </Section>
            <Section label="stale note" count={report.stale.length} hint="untouched for 90+ days">
              {capped(report.stale, (f) => noteRow(f, age(f.mtime, Date.now())))}
            </Section>
          </>
        )}
      </div>
    </div>
  )
}
