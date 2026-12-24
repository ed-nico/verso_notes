/** Images, and the cover header a note with a `Cover` property gets. */
import { useEffect, useState } from 'react'
import { formatShort, todayISO } from '@vlib/dates'
import { dayDiff, dayOf, linkLabel } from './baserows'
import { noteCoverOf } from './cover'
import { useApp } from './state'

/** An image from the vault (or the web). `fallback` shows when there is no such file. */
export function VaultImage({
  src,
  className,
  alt = '',
  fallback = null
}: {
  src: string
  className?: string
  alt?: string
  fallback?: React.ReactNode
}): React.JSX.Element {
  const fs = useApp((s) => s.fs)
  // Re-resolve when the file list changes: an image can sync in after its note.
  useApp((s) => s.files)
  const url = fs?.imageUrl(src) ?? null
  const [failed, setFailed] = useState<string | null>(null)
  if (!url || failed === url) return <>{fallback}</>
  return <img className={className} src={url} alt={alt} loading="lazy" onError={() => setFailed(url)} />
}

function prop(fm: Record<string, unknown>, names: string[]): unknown {
  for (const n of names)
    for (const [k, v] of Object.entries(fm))
      if (k.toLowerCase() === n && v !== undefined && v !== null && v !== '') return v
  return undefined
}

/** "3 Jul → 11 Jul · 9d", or "Reading · 4d" while there is no end date. */
function dateBadge(fm: Record<string, unknown>): string {
  const from = dayOf(prop(fm, ['started', 'start', 'began']))
  const to = dayOf(prop(fm, ['ended', 'finished', 'completed', 'read']))
  const today = todayISO()
  if (from && to) return `${formatShort(from)} → ${formatShort(to)} · ${Math.abs(dayDiff(from, to)) + 1}d`
  if (from && from <= today) return `Reading · ${dayDiff(from, today) + 1}d`
  return to ? formatShort(to) : ''
}

export function CoverHeader({ path, onLink }: { path: string; onLink: (target: string) => void }): React.JSX.Element | null {
  const fm = useApp((s) => s.parsed[path]?.frontmatter)
  const [zoom, setZoom] = useState(false)
  useEffect(() => setZoom(false), [path])
  const cover = noteCoverOf(fm)
  if (!fm || !cover) return null

  const by = prop(fm, ['author', 'director', 'artist', 'creator'])
  const creators = (Array.isArray(by) ? by : by ? [by] : []).map(String)
  const pages = Number(prop(fm, ['pages']))
  const rating = Number(prop(fm, ['rating', 'stars']))
  const pills = [
    String(prop(fm, ['year', 'published', 'released']) ?? ''),
    pages > 0 ? `${Math.round(pages)} pp.` : '',
    rating > 0 ? (rating <= 5 && Number.isInteger(rating) ? '★'.repeat(rating) : `★ ${rating}`) : '',
    dateBadge(fm)
  ].filter(Boolean)

  return (
    <div className="hero">
      <button className="hero-jacket" aria-label="Enlarge cover" onClick={() => setZoom(true)}>
        <VaultImage src={cover} />
      </button>
      <div className="hero-main">
        <div className="hero-title">{path.replace(/\.md$/i, '').split('/').pop()}</div>
        {creators.length > 0 && (
          <div className="hero-by">
            {creators.map((c, i) => {
              const link = linkLabel(c)
              return (
                <span key={i}>
                  {i > 0 && ', '}
                  {link ? (
                    <a className="wikilink" onClick={() => onLink(link.target)}>
                      {link.label}
                    </a>
                  ) : (
                    c
                  )}
                </span>
              )
            })}
          </div>
        )}
        <div className="hero-pills">
          {pills.map((p) => (
            <span className="pill" key={p}>
              {p}
            </span>
          ))}
        </div>
      </div>
      {zoom && (
        <div className="lightbox" onClick={() => setZoom(false)}>
          <VaultImage src={cover} />
        </div>
      )}
    </div>
  )
}
