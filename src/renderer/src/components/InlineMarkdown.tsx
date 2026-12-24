import React, { useEffect, useRef, useState } from 'react'
import { parseTarget } from '../lib/links'
import { assetUrl } from '../lib/assets'
import { peekAsset, resolveAsset } from '../lib/assetIndex'
import { openLinkTarget } from '../lib/openLink'
import { spellStatus } from '../lib/spell'
import { hoverLink, unhoverLink } from './LinkPreview'
import { MathSpan } from './Math'
import { MATH_INLINE_SRC } from '../lib/math'

interface RenderOpts {
  isResolved: (raw: string) => boolean
  onNavigate: (raw: string, newTab?: boolean) => void
  /** Optional: clicking a #tag opens the tag view. */
  onTag?: (tag: string) => void
  /** Optional: the supertag (display name) a linked entity carries, if any. */
  supertagOf?: (rawPage: string) => string | undefined
  /** Optional: clicking a typed entity expands its fields inline (x/y = click position). */
  onExpandEntity?: (rawPage: string, x: number, y: number) => void
  /** When true, links don't fire the ⌘-hover preview (used inside the preview itself). */
  noPreview?: boolean
  /** When true, underline misspelled words in plain-text runs (rendered blocks only). */
  spellcheck?: boolean
  /** Optional: right-clicking a misspelled word (x/y = click position). */
  onMisspelling?: (word: string, x: number, y: number) => void
  /** Optional: images get a drag handle; called with the raw src + new width on release. */
  onImageResize?: (src: string, width: number) => void
}

/** An inline image with an optional drag-to-resize handle (bottom-right, on hover). */
function ResizableImage({
  src,
  rawSrc,
  alt,
  width,
  onResize
}: {
  src: string
  rawSrc: string
  alt: string
  width?: number
  onResize?: (src: string, width: number) => void
}): React.JSX.Element {
  const imgRef = useRef<HTMLImageElement>(null)
  const [liveWidth, setLiveWidth] = useState<number | null>(null)
  const startResize = (e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const img = imgRef.current
    if (!img) return
    const startX = e.clientX
    const startW = img.getBoundingClientRect().width
    let w = Math.round(startW)
    const onMove = (ev: MouseEvent): void => {
      w = Math.max(60, Math.round(startW + ev.clientX - startX))
      setLiveWidth(w)
    }
    const onUp = (): void => {
      document.removeEventListener('mousemove', onMove)
      document.removeEventListener('mouseup', onUp)
      document.body.style.userSelect = ''
      setLiveWidth(null)
      onResize?.(rawSrc, w)
    }
    document.body.style.userSelect = 'none'
    document.addEventListener('mousemove', onMove)
    document.addEventListener('mouseup', onUp)
  }
  const w = liveWidth ?? width
  return (
    <span className="img-wrap">
      <img
        ref={imgRef}
        className="inline-img"
        src={src}
        alt={alt}
        style={w ? { width: w, maxWidth: '100%', height: 'auto' } : undefined}
        draggable={false}
      />
      {onResize && (
        <span className="img-resize-handle" title="Drag to resize" onMouseDown={startResize} />
      )}
    </span>
  )
}

/** `![[photo.png|300]]` — an Obsidian image embed: a FILENAME, found via the asset index. */
function WikiImage({
  target,
  size,
  onResize
}: {
  target: string
  size?: string
  onResize?: (src: string, width: number) => void
}): React.JSX.Element {
  const [path, setPath] = useState<string | null | undefined>(() => peekAsset(target))
  useEffect(() => {
    const sync = peekAsset(target)
    if (sync !== undefined) {
      setPath(sync)
      return
    }
    let alive = true
    void resolveAsset(target).then((p) => alive && setPath(p))
    return () => {
      alive = false
    }
  }, [target])
  if (path === undefined) return <span className="md-img-pending" />
  if (path === null) return <span className="md-img-missing">{`![[${target}]]`}</span>
  const w = size && /^\d+/.test(size) ? Number(size.match(/^\d+/)![0]) : undefined
  return <ResizableImage src={assetUrl(path)} rawSrc={`wiki:${target}`} alt={target} width={w} onResize={onResize} />
}

const WORD_TOKEN_RE = /[A-Za-z][A-Za-z']*/g

/** Skip click-to-navigate when the user just finished highlighting text or block-selecting rows. */
function isSelectingText(el: EventTarget & HTMLElement): boolean {
  const sel = window.getSelection()
  if (sel && !sel.isCollapsed) return true
  return !!el.closest('.bl-row.selected')
}

// ![alt](src) | [text](url) | [[wikilink]] | `code` | **bold** | *italic* | _italic_ | #tag | bare URL | ~~strike~~ | ==highlight== | $math$
//
// $math$ is LAST on purpose: `code` earlier in the alternation wins, so `$x$`
// inside backticks stays literal. The delimiter rules keep prose safe — no space
// just inside either `$`, and no digit just after the closer — so "costs $5 and
// $10" can't be read as math while "$E = mc^2$" can.
const MD_RE = new RegExp(
  /!\[([^\]\n]*)\]\(([^)\n]+)\)|\[([^\]\n]+?)\]\(([^)\n]+)\)|\[\[([^\]\n]+?)\]\]|(`[^`\n]+`)|(\*\*[^*\n]+?\*\*)|(\*[^*\n]+?\*)|(?<![A-Za-z0-9])_([^_\n]+?)_(?![A-Za-z0-9])|(?<=^|\s)#([\p{L}\d_][\p{L}\d_/-]*)|(https?:\/\/[^\s<>]+)|(~~[^~\n]+?~~)|(==[^=\n]+?==)/u
    .source +
    '|' +
    MATH_INLINE_SRC +
    // 15: %%comment%% — never rendered. 16: ![[image.ext]] embed (case-insensitive ext).
    /|(%%[\s\S]*?%%)|!\[\[([^\]\n]+?\.(?:[Pp][Nn][Gg]|[Jj][Pp][Ee]?[Gg]|[Gg][Ii][Ff]|[Ww][Ee][Bb][Pp]|[Ss][Vv][Gg]|[Bb][Mm][Pp]|[Aa][Vv][Ii][Ff])(?:\|[^\]\n]*)?)\]\]/u
      .source,
  'gu'
)

/** Render inline Markdown of a single block to React nodes (recurses for nesting). */
export function renderInline(text: string, opts: RenderOpts): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  let last = 0
  let key = 0
  let m: RegExpExecArray | null
  // A fresh regex per call so recursion doesn't clobber a shared lastIndex.
  const re = new RegExp(MD_RE.source, MD_RE.flags)

  // Push a plain-text run, underlining misspelled words when spellcheck is on.
  const pushText = (s: string): void => {
    if (!s) return
    if (!opts.spellcheck) {
      nodes.push(s)
      return
    }
    let lo = 0
    let wm: RegExpExecArray | null
    WORD_TOKEN_RE.lastIndex = 0
    while ((wm = WORD_TOKEN_RE.exec(s))) {
      const word = wm[0]
      if (spellStatus(word) !== true) continue
      if (wm.index > lo) nodes.push(s.slice(lo, wm.index))
      nodes.push(
        <span
          key={key++}
          className="cm-misspelled"
          // Stop a right-click from bubbling to the row (which would swap the block into
          // edit mode on mousedown and unmount this span before `contextmenu` fires).
          onMouseDown={opts.onMisspelling ? (e) => e.button === 2 && e.stopPropagation() : undefined}
          onContextMenu={
            opts.onMisspelling
              ? (e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  opts.onMisspelling!(word, e.clientX, e.clientY)
                }
              : undefined
          }
        >
          {word}
        </span>
      )
      lo = wm.index + word.length
    }
    if (lo < s.length) nodes.push(s.slice(lo))
  }

  while ((m = re.exec(text))) {
    if (m.index > last) pushText(text.slice(last, m.index))

    if (m[2] !== undefined) {
      // image: ![width](src) or ![alt|width](src). A numeric alt = max width in px.
      const [first, second] = m[1].split('|')
      const numeric = (s?: string): number | undefined =>
        s && /^\d+$/.test(s.trim()) ? Number(s.trim()) : undefined
      const width = numeric(first) ?? numeric(second)
      const alt = numeric(first) !== undefined ? (second ?? '') : first
      nodes.push(
        <ResizableImage
          key={key++}
          src={assetUrl(m[2])}
          rawSrc={m[2]}
          alt={alt}
          width={width}
          onResize={opts.onImageResize}
        />
      )
    } else if (m[4] !== undefined) {
      // [text](url) markdown link
      const label = m[3]
      const url = m[4]
      nodes.push(
        <span
          key={key++}
          className="md-link"
          role="link"
          tabIndex={0}
          onClick={(e) => {
            if (isSelectingText(e.currentTarget)) return
            e.preventDefault()
            e.stopPropagation()
            openLinkTarget(url)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              openLinkTarget(url)
            }
          }}
        >
          {label}
        </span>
      )
    } else if (m[5] !== undefined) {
      // wikilink
      const body = m[5].replace('\\|', '|') // `[[Note\|Alias]]`, the in-table spelling
      const pipe = body.indexOf('|')
      const linkPart = pipe === -1 ? body : body.slice(0, pipe)
      const alias = pipe === -1 ? null : body.slice(pipe + 1).trim() || null
      const rawPage = parseTarget(linkPart).page
      const resolved = opts.isResolved(rawPage)
      const entityType = resolved ? opts.supertagOf?.(rawPage) : undefined
      if (entityType && opts.onExpandEntity) {
        // A linked note that carries a supertag → typed entity chip. Click expands its
        // fields inline; ⌘/Ctrl-click navigates to the entity's page.
        nodes.push(
          <span
            key={key++}
            className="cm-entity"
            role="button"
            tabIndex={0}
            title={`${rawPage} · ${entityType} — click to expand`}
            onClick={(e) => {
              if (isSelectingText(e.currentTarget)) return
              e.preventDefault()
              e.stopPropagation()
              if (e.metaKey || e.ctrlKey) opts.onNavigate(linkPart, true)
              else opts.onExpandEntity!(rawPage, e.clientX, e.clientY)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                const r = (e.target as HTMLElement).getBoundingClientRect()
                if (e.metaKey || e.ctrlKey) opts.onNavigate(linkPart, true)
                else opts.onExpandEntity!(rawPage, r.left, r.bottom)
              }
            }}
          >
            {alias ?? linkPart}
            <span className="entity-badge" data-caret-skip="1">{entityType}</span>
          </span>
        )
      } else {
        nodes.push(
          <span
            key={key++}
            className={'cm-wikilink' + (resolved ? '' : ' unresolved')}
            role="link"
            tabIndex={0}
            onClick={(e) => {
              if (isSelectingText(e.currentTarget)) return
              e.preventDefault()
              e.stopPropagation()
              opts.onNavigate(linkPart, e.metaKey || e.ctrlKey)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                opts.onNavigate(linkPart, e.metaKey || e.ctrlKey)
              }
            }}
            onMouseEnter={opts.noPreview ? undefined : (e) => resolved && hoverLink(rawPage, e.clientX, e.clientY)}
            onMouseLeave={opts.noPreview ? undefined : () => unhoverLink()}
          >
            {alias ?? body}
          </span>
        )
      }
    } else if (m[6] !== undefined) {
      nodes.push(
        <code key={key++} className="tok-code">
          {m[6].slice(1, -1)}
        </code>
      )
    } else if (m[7] !== undefined) {
      nodes.push(<strong key={key++}>{renderInline(m[7].slice(2, -2), opts)}</strong>)
    } else if (m[8] !== undefined) {
      nodes.push(<em key={key++}>{renderInline(m[8].slice(1, -1), opts)}</em>)
    } else if (m[9] !== undefined) {
      nodes.push(<em key={key++}>{renderInline(m[9], opts)}</em>)
    } else if (m[10] !== undefined) {
      const tag = m[10]
      nodes.push(
        <span
          key={key++}
          className={'cm-tag' + (opts.onTag ? ' clickable' : '')}
          role={opts.onTag ? 'button' : undefined}
          tabIndex={opts.onTag ? 0 : undefined}
          onClick={
            opts.onTag
              ? (e) => {
                  if (isSelectingText(e.currentTarget)) return
                  e.preventDefault()
                  e.stopPropagation()
                  opts.onTag!(tag)
                }
              : undefined
          }
          onKeyDown={
            opts.onTag
              ? (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    opts.onTag!(tag)
                  }
                }
              : undefined
          }
        >
          #{tag}
        </span>
      )
    } else if (m[11] !== undefined) {
      // Bare URL → autolink. Trailing sentence punctuation is kept out of the link.
      let url = m[11]
      let trail = ''
      const tm = url.match(/[.,;:!?)\]'"]+$/)
      if (tm) {
        trail = tm[0]
        url = url.slice(0, -trail.length)
      }
      const href = url
      nodes.push(
        <span
          key={key++}
          className="md-link"
          role="link"
          tabIndex={0}
          title={href}
          onClick={(e) => {
            if (isSelectingText(e.currentTarget)) return
            e.preventDefault()
            e.stopPropagation()
            openLinkTarget(href)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              openLinkTarget(href)
            }
          }}
        >
          {url}
        </span>
      )
      if (trail) nodes.push(trail)
    } else if (m[12] !== undefined) {
      nodes.push(<del key={key++}>{renderInline(m[12].slice(2, -2), opts)}</del>)
    } else if (m[13] !== undefined) {
      nodes.push(
        <mark key={key++} className="tok-mark">
          {renderInline(m[13].slice(2, -2), opts)}
        </mark>
      )
    } else if (m[14] !== undefined) {
      // Inline math — the group is the TeX itself, without the `$` delimiters.
      nodes.push(<MathSpan key={key++} tex={m[14]} />)
    } else if (m[15] !== undefined) {
      // %%comment%%: the author's aside — hidden when rendered, kept on disk.
    } else if (m[16] !== undefined) {
      const [target, size] = m[16].split('|')
      nodes.push(<WikiImage key={key++} target={target} size={size} onResize={opts.onImageResize} />)
    }
    last = m.index + m[0].length
  }
  if (last < text.length) pushText(text.slice(last))
  return nodes
}
