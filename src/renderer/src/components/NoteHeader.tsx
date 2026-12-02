import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useStore } from '../store'
import { assetUrl } from '../lib/assets'
import { formatShort, todayISO } from '../lib/dates'
import { splitWikiLink } from '../lib/links'
import { NoteTitle } from './NoteTitle'

const COVER_KEYS = new Set(['cover', 'image', 'poster', 'thumbnail', 'artwork', 'jacket'])
const IMG_EXT_RE = /\.(png|jpe?g|gif|webp|svg|avif)(\?.*)?$/i
const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})/

const HERO_PREF_KEY = 'verso-hide-note-hero'
const heroListeners = new Set<() => void>()

function getHeroHiddenSnapshot(): boolean {
  try {
    return localStorage.getItem(HERO_PREF_KEY) === '1'
  } catch {
    return false
  }
}

function subscribeHeroHidden(cb: () => void): () => void {
  heroListeners.add(cb)
  return () => heroListeners.delete(cb)
}

export function setHeroCoverHidden(hidden: boolean): void {
  try {
    if (hidden) localStorage.setItem(HERO_PREF_KEY, '1')
    else localStorage.removeItem(HERO_PREF_KEY)
  } catch {
    /* ignore */
  }
  for (const fn of heroListeners) fn()
}

export function useHeroCoverHidden(): boolean {
  return useSyncExternalStore(subscribeHeroHidden, getHeroHiddenSnapshot, () => false)
}

/** Extract a note's cover image URL/path from frontmatter (if any). */
export function noteCoverOf(fm: Record<string, unknown> | undefined): string | null {
  if (!fm) return null
  for (const [k, v] of Object.entries(fm)) {
    if (k.startsWith('_') || typeof v !== 'string') continue
    const t = v.trim()
    if (!t) continue
    if (COVER_KEYS.has(k.toLowerCase())) {
      if (/^(https?:|data:image\/|verso:)/i.test(t) || IMG_EXT_RE.test(t)) return t
    }
  }
  for (const [k, v] of Object.entries(fm)) {
    if (k.startsWith('_') || typeof v !== 'string') continue
    const t = v.trim()
    if (IMG_EXT_RE.test(t)) return t
  }
  return null
}

function propCI(fm: Record<string, unknown>, names: string[]): unknown {
  for (const want of names) {
    if (want in fm && fm[want] !== undefined && fm[want] !== null && fm[want] !== '') return fm[want]
  }
  const lowerSet = new Set(names.map((n) => n.toLowerCase()))
  for (const [k, v] of Object.entries(fm)) {
    if (lowerSet.has(k.toLowerCase()) && v !== undefined && v !== null && v !== '') return v
  }
  return undefined
}

function isoDay(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  if (typeof v !== 'string') return null
  const m = ISO_DAY_RE.exec(v.trim())
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function inclusiveDays(a: string, b: string): number {
  const ua = Date.UTC(Number(a.slice(0, 4)), Number(a.slice(5, 7)) - 1, Number(a.slice(8, 10)))
  const ub = Date.UTC(Number(b.slice(0, 4)), Number(b.slice(5, 7)) - 1, Number(b.slice(8, 10)))
  return Math.max(1, Math.round(Math.abs(ub - ua) / 86_400_000) + 1)
}

function cleanLinkText(raw: string): { display: string; linkTarget: string | null } {
  const m = raw.trim().match(/^\[\[([^\]\n]+)\]\]$/)
  if (!m) return { display: raw.trim(), linkTarget: null }
  const { linkPart, alias } = splitWikiLink(m[1])
  const base = linkPart.split('#')[0].split('/').pop() ?? linkPart
  return { display: alias ?? base, linkTarget: m[1] }
}

/**
 * Renders `<NoteTitle>` cleanly on ordinary notes, and upgrades notes carrying a
 * `Cover` / image property into a calm editorial book/media jacket header with
 * creator byline, reading dates/duration, page count, and lightbox zoom.
 */
export function NoteHeader({ path }: { path: string }): React.JSX.Element {
  const fm = useStore((s) => s.parsed[path]?.frontmatter)
  const index = useStore((s) => s.index)
  const navigate = useStore((s) => s.navigate)
  const heroHidden = useHeroCoverHidden()
  const [imgFailed, setImgFailed] = useState(false)
  const [lightbox, setLightbox] = useState(false)

  const cover = useMemo(() => noteCoverOf(fm), [fm])

  useEffect(() => {
    setImgFailed(false)
    setLightbox(false)
  }, [path, cover])

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setLightbox(false)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [lightbox])

  const meta = useMemo(() => {
    if (!fm) return null
    const creatorRaw = propCI(fm, ['author', 'director', 'artist', 'creator'])
    const creators = (Array.isArray(creatorRaw) ? creatorRaw : creatorRaw ? [creatorRaw] : [])
      .map((x) => cleanLinkText(String(x)))
      .filter((x) => x.display)

    const yearRaw = propCI(fm, ['year', 'published', 'released'])
    const year = yearRaw !== undefined ? String(yearRaw).trim() : ''

    const pagesRaw = propCI(fm, ['pages'])
    const pagesNum = typeof pagesRaw === 'number' ? pagesRaw : Number(pagesRaw)
    const pages = Number.isFinite(pagesNum) && pagesNum > 0 ? `${Math.round(pagesNum)} pp.` : ''

    const ratingRaw = propCI(fm, ['rating', 'stars'])
    const ratingNum = typeof ratingRaw === 'number' ? ratingRaw : Number(ratingRaw)
    const rating =
      Number.isFinite(ratingNum) && ratingNum > 0
        ? ratingNum <= 5 && Number.isInteger(ratingNum)
          ? '★'.repeat(ratingNum)
          : `★ ${ratingNum}`
        : ''

    const started = isoDay(propCI(fm, ['started', 'start', 'began']))
    const ended = isoDay(propCI(fm, ['ended', 'finished', 'completed', 'read']))
    const today = todayISO()
    let dateBadge = ''
    let ongoing = false
    if (started && ended) {
      const d = inclusiveDays(started, ended)
      dateBadge = `${formatShort(started)} → ${formatShort(ended)} · ${d}d`
    } else if (started && started <= today) {
      const d = inclusiveDays(started, today)
      dateBadge = `Reading · ${d}d`
      ongoing = true
    } else if (ended) {
      dateBadge = formatShort(ended)
    }

    const hasAny = creators.length > 0 || !!year || !!pages || !!rating || !!dateBadge
    return hasAny ? { creators, year, pages, rating, dateBadge, ongoing } : null
  }, [fm])

  if (!cover || imgFailed) {
    return <NoteTitle path={path} />
  }

  if (heroHidden) {
    return (
      <div className="note-hero is-collapsed">
        <div className="note-hero-main">
          <NoteTitle path={path} />
        </div>
        <button
          type="button"
          className="note-hero-toggle"
          title="Show cover jacket"
          onClick={() => setHeroCoverHidden(false)}
        >
          ▢ Cover
        </button>
      </div>
    )
  }

  const resolvedCover = assetUrl(cover)

  return (
    <>
      <div className="note-hero">
        <button
          type="button"
          className="note-hero-jacket"
          title="Click to enlarge cover"
          onClick={() => setLightbox(true)}
        >
          <img src={resolvedCover} alt="" onError={() => setImgFailed(true)} />
        </button>
        <div className="note-hero-main">
          <NoteTitle path={path} />
          {meta && (
            <div className="note-hero-meta">
              {meta.creators.length > 0 && (
                <span className="note-hero-byline">
                  {meta.creators.map((c, idx) => {
                    const navTarget = c.linkTarget ?? (index.resolvePath(c.display) ? c.display : null)
                    return (
                      <span key={idx}>
                        {idx > 0 && ', '}
                        {navTarget ? (
                          <button
                            type="button"
                            className="note-hero-author-link"
                            onClick={(e) => void navigate(navTarget, e.metaKey || e.ctrlKey)}
                          >
                            {c.display}
                          </button>
                        ) : (
                          c.display
                        )}
                      </span>
                    )
                  })}
                </span>
              )}
              {meta.year && <span className="note-hero-pill">{meta.year}</span>}
              {meta.pages && <span className="note-hero-pill">{meta.pages}</span>}
              {meta.rating && <span className="note-hero-pill is-rating">{meta.rating}</span>}
              {meta.dateBadge && (
                <span className={'note-hero-pill' + (meta.ongoing ? ' is-ongoing' : '')}>
                  {meta.dateBadge}
                </span>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className="note-hero-toggle"
          title="Hide cover header"
          onClick={() => setHeroCoverHidden(true)}
        >
          ✕
        </button>
      </div>

      {lightbox && (
        <div className="modal-overlay note-cover-lightbox" onMouseDown={() => setLightbox(false)}>
          <img
            className="note-cover-lightbox-img"
            src={resolvedCover}
            alt=""
            onMouseDown={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </>
  )
}
