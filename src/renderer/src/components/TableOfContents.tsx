import { useMemo } from 'react'
import { ChevronRight } from 'lucide-react'
import { useSectionOpen } from './RightSection'
import { useStore } from '../store'
import { stripFrontmatterFast } from '../lib/frontmatter'
import { codeRanges, commentRanges, inRanges } from '../lib/md'
import { useThrottled } from '../lib/useThrottled'

/** Reduce a heading's raw markdown to readable plain text for the outline. */
function strip(s: string): string {
  return s
    .replace(/\[\[([^\]|]+)(?:\\?\|([^\]]+))?\]\]/g, (_, n: string, a?: string) => a || n)
    .replace(/\s\^[A-Za-z0-9][A-Za-z0-9-]*\s*$/, '')
    .replace(/[*_`~]/g, '')
    .trim()
}

/** Fast fence-aware heading scan — avoids running full `parseBlocks` (YAML, tables,
 *  lists, block allocations) just to list `^#{1,6} ` lines in the right sidebar. */
function scanHeadings(text: string): { level: number; text: string }[] {
  const body = stripFrontmatterFast(text)
  if (!body.includes('#')) return []
  const code = codeRanges(body)
  const skip = [...code, ...commentRanges(body, code)]
  const lines = body.split('\n')
  const out: { level: number; text: string }[] = []
  let offset = 0
  for (const line of lines) {
    const start = offset
    offset += line.length + 1
    if (line[0] !== '#') continue
    const m = /^(#{1,6})\s+(.*)$/.exec(line)
    if (m && !inRanges(start, skip)) {
      out.push({ level: m[1].length, text: m[2] })
    }
  }
  return out
}

/** A click-to-scroll outline of the active note's headings, for the right sidebar. */
export function TableOfContents({ path }: { path: string }): React.JSX.Element | null {
  const text = useThrottled(useStore((s) => s.texts[path] ?? ''), 300, path)
  const [open, toggle] = useSectionOpen('outline', true)

  const headings = useMemo(() => {
    const hs = scanHeadings(text)
    const min = hs.length ? Math.min(...hs.map((h) => h.level)) : 1
    const counts = new Map<string, number>()
    return hs.map((h) => {
      const t = strip(h.text) || 'Untitled'
      const occ = counts.get(t) ?? 0 // disambiguate repeated heading text
      counts.set(t, occ + 1)
      return { text: t, depth: h.level - min, occ }
    })
  }, [text])

  if (headings.length < 2) return null

  const scrollTo = (target: string, occ: number): void => {
    const scope = document.querySelector('.main-body > .scroll-area')
    const els = Array.from(scope?.querySelectorAll('.bl-row.bl-heading .ol-content') ?? [])
    const matches = els.filter((el) => (el.textContent ?? '').trim() === target)
    const hit = (matches[occ] ?? matches[0])?.closest('.bl-row')
    hit?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  return (
    <div className="toc">
      <button className="rightbar-section-head" onClick={toggle}>
        <ChevronRight className={'rightbar-caret' + (open ? ' open' : '')} />
        Outline
        <span className="rightbar-section-count">{headings.length}</span>
      </button>
      {open && (
        <div className="toc-list">
          {headings.map((h, i) => (
            <button
              key={i}
              className="toc-item"
              style={{ paddingLeft: 4 + h.depth * 12 }}
              onClick={() => scrollTo(h.text, h.occ)}
              title={h.text}
            >
              {h.text}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
