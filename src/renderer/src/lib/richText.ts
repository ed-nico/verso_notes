import { stripFrontmatterFast } from './frontmatter'
import { isList, parseBlocks, parseTable, serializeBlocks, type Block } from './blocks'
import { splitWikiLink } from './links'

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Convert inline Markdown to clean semantic HTML for Rich Text clipboard export. */
export function inlineMarkdownToHtml(src: string): string {
  // Strip %%comments%% first
  const clean = src.replace(/%%[\s\S]*?%%/g, '')
  const re =
    /(`[^`\n]+`)|!\[([^\]\n]*)\]\(([^)\n]+)\)|!\[\[([^\]\n]+?)\]\]|\[([^\]\n]+?)\]\(([^)\n]+)\)|\[\[([^\]\n]+?)\]\]|(\*\*[^*\n]+?\*\*)|(~~[^~\n]+?~~)|(==[^=\n]+?==)|(\*[^*\n]+?\*)|(?<![A-Za-z0-9])_([^_\n]+?)_(?![A-Za-z0-9])|(https?:\/\/[^\s<>]+)/gu

  let out = ''
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(clean))) {
    if (m.index > last) out += escHtml(clean.slice(last, m.index))
    if (m[1]) {
      out += `<code>${escHtml(m[1].slice(1, -1))}</code>`
    } else if (m[2] !== undefined && m[3] !== undefined) {
      const alt = m[2].split('|')[0]
      out += alt ? `[Image: ${escHtml(alt)}]` : ''
    } else if (m[4] !== undefined) {
      const { linkPart, alias } = splitWikiLink(m[4])
      out += escHtml(alias ?? linkPart)
    } else if (m[5] !== undefined && m[6] !== undefined) {
      const url = m[6].trim()
      const safe = /^https?:\/\/|^mailto:/i.test(url) ? escHtml(url) : '#'
      out += `<a href="${safe}">${inlineMarkdownToHtml(m[5])}</a>`
    } else if (m[7] !== undefined) {
      const { linkPart, alias } = splitWikiLink(m[7])
      const label = alias ?? linkPart.split('#')[0].split('/').pop() ?? linkPart
      out += escHtml(label)
    } else if (m[8]) {
      out += `<strong>${inlineMarkdownToHtml(m[8].slice(2, -2))}</strong>`
    } else if (m[9]) {
      out += `<del>${inlineMarkdownToHtml(m[9].slice(2, -2))}</del>`
    } else if (m[10]) {
      out += `<mark>${inlineMarkdownToHtml(m[10].slice(2, -2))}</mark>`
    } else if (m[11]) {
      out += `<em>${inlineMarkdownToHtml(m[11].slice(1, -1))}</em>`
    } else if (m[12] !== undefined) {
      out += `<em>${inlineMarkdownToHtml(m[12])}</em>`
    } else if (m[13]) {
      const u = escHtml(m[13])
      out += `<a href="${u}">${u}</a>`
    }
    last = m.index + m[0].length
  }
  if (last < clean.length) out += escHtml(clean.slice(last))
  return out
}

function renderListRun(blocks: Block[], start: number): { html: string; next: number } {
  // Render a contiguous run of bullet/task items into nested <ul>/<ol>.
  type StackEntry = { tag: 'ul' | 'ol'; level: number; openLi: boolean }
  const stack: StackEntry[] = []
  let html = ''
  let i = start

  const closeTo = (targetLevel: number): void => {
    while (stack.length > 0 && stack[stack.length - 1].level > targetLevel) {
      const top = stack.pop()!
      if (top.openLi) html += '</li>'
      html += `</${top.tag}>`
    }
  }

  while (i < blocks.length) {
    const b = blocks[i]
    if (b.type !== 'bullet' && b.type !== 'task') break
    const tag: 'ul' | 'ol' = b.type === 'bullet' && b.ordered ? 'ol' : 'ul'
    const lvl = b.level

    if (stack.length === 0) {
      stack.push({ tag, level: lvl, openLi: false })
      html += `<${tag}>`
    } else {
      const top = stack[stack.length - 1]
      if (lvl > top.level) {
        stack.push({ tag, level: lvl, openLi: false })
        html += `<${tag}>`
      } else {
        closeTo(lvl)
        const cur = stack[stack.length - 1]
        if (!cur || cur.tag !== tag || cur.level !== lvl) {
          if (cur) {
            if (cur.openLi) html += '</li>'
            html += `</${cur.tag}>`
            stack.pop()
          }
          stack.push({ tag, level: lvl, openLi: false })
          html += `<${tag}>`
        } else if (cur.openLi) {
          html += '</li>'
          cur.openLi = false
        }
      }
    }

    const prefix = b.type === 'task' ? (b.checked ? '☑ ' : '☐ ') : ''
    const body = b.text
      .replace(/\s+\^[A-Za-z0-9-]+$/, '')
      .split('\n')
      .map(inlineMarkdownToHtml)
      .join('<br>')
    html += `<li>${prefix}${body}`
    stack[stack.length - 1].openLi = true
    i++
  }

  closeTo(-1)
  return { html, next: i }
}

/** Convert a Markdown document into semantic HTML (frontmatter stripped). */
export function markdownToHtml(md: string): string {
  const body = stripFrontmatterFast(md)
  const { blocks } = parseBlocks(body)
  const parts: string[] = []
  let i = 0
  while (i < blocks.length) {
    const b = blocks[i]
    if (b.type === 'bullet' || b.type === 'task') {
      const { html, next } = renderListRun(blocks, i)
      parts.push(html)
      i = next
      continue
    }
    const cleanText = b.text.replace(/\s+\^[A-Za-z0-9-]+$/, '')
    if (b.type === 'heading') {
      const lvl = Math.min(Math.max(b.level || 1, 1), 6)
      const txt = cleanText.replace(/^#{1,6}\s+/, '')
      parts.push(`<h${lvl}>${inlineMarkdownToHtml(txt)}</h${lvl}>`)
    } else if (b.type === 'code') {
      parts.push(`<pre><code>${escHtml(b.text)}</code></pre>`)
    } else if (b.type === 'quote') {
      const callout = cleanText.match(/^\[!(\w+)\][+-]?\s*(.*)\n?([\s\S]*)$/)
      if (callout) {
        const title = callout[2].trim() || callout[1].charAt(0).toUpperCase() + callout[1].slice(1)
        const rest = callout[3]
          .split('\n')
          .filter(Boolean)
          .map(inlineMarkdownToHtml)
          .join('<br>')
        parts.push(
          `<blockquote><p><strong>${inlineMarkdownToHtml(title)}</strong>${rest ? `<br>${rest}` : ''}</p></blockquote>`
        )
      } else {
        const qHtml = cleanText.split('\n').map(inlineMarkdownToHtml).join('<br>')
        parts.push(`<blockquote><p>${qHtml}</p></blockquote>`)
      }
    } else if (b.type === 'table') {
      const { header, rows, align } = parseTable(b.text)
      const ths = header
        .map((h, ci) => {
          const st = align[ci] ? ` style="text-align:${align[ci]}"` : ''
          return `<th${st}>${inlineMarkdownToHtml(h)}</th>`
        })
        .join('')
      const trs = rows
        .map(
          (r) =>
            `<tr>${r
              .map((c, ci) => {
                const st = align[ci] ? ` style="text-align:${align[ci]}"` : ''
                return `<td${st}>${inlineMarkdownToHtml(c)}</td>`
              })
              .join('')}</tr>`
        )
        .join('')
      parts.push(`<table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>`)
    } else if (/^\s*([-*_])\1{2,}\s*$/.test(cleanText)) {
      parts.push('<hr>')
    } else if (cleanText.trim()) {
      const lines = cleanText.split('\n').map(inlineMarkdownToHtml).join('<br>')
      parts.push(`<p>${lines}</p>`)
    }
    i++
  }
  return parts.join('\n')
}

/** Flatten `[[Note|Alias]]` → `Alias` and strip frontmatter for clean plain-text fallback. */
export function markdownToCleanPlain(md: string): string {
  return stripFrontmatterFast(md)
    .replace(/%%[\s\S]*?%%/g, '')
    .replace(/\s+\^[A-Za-z0-9-]+(?=\n|$)/g, '')
    .replace(/\[\[([^\]\n]+?)\]\]/g, (_m, inner: string) => {
      const { linkPart, alias } = splitWikiLink(inner)
      return alias ?? linkPart.split('#')[0].split('/').pop() ?? linkPart
    })
    .replace(/^\n+|\n+$/g, '')
}

/** Write both `text/html` and `text/plain` to the system clipboard. */
export async function copyRichClipboard(plain: string, html: string): Promise<void> {
  if (html && typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      const item = new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' })
      })
      await navigator.clipboard.write([item])
      return
    } catch {
      // Fall back to plain text if ClipboardItem fails
    }
  }
  await navigator.clipboard?.writeText(plain)
}

/** Write both `text/html` and `text/plain` for a Markdown document to the system clipboard. */
export async function copyRichText(md: string): Promise<void> {
  await copyRichClipboard(markdownToCleanPlain(md), markdownToHtml(md))
}

/**
 * Prepare selected outliner blocks for clipboard export:
 * - Rebases common list indentation so nested bullets paste cleanly at top level
 *   in external apps while keeping relative sub-bullet hierarchy intact.
 * - Produces both semantic `html` (`<ul><li>…</li></ul>`) for rich targets (Docs,
 *   Word, Notes, Slack, Mail) and clean `plain` text (wikilinks unwrapped, anchors
 *   stripped) for plain-text targets, alongside `clipBlocks` for lossless Verso paste.
 */
export function blocksToClipboard(
  selected: Block[],
  keepAnchors = false
): { plain: string; html: string; rawMd: string; clipBlocks: Block[] } {
  const clipBlocks = selected.map((b) => (keepAnchors ? { ...b } : { ...b, anchor: undefined }))
  const allList = selected.length > 0 && selected.every(isList)
  const baseLevel = allList ? Math.min(...selected.map((b) => b.level)) : 0
  const exportBlocks = selected.map((b) => ({
    ...b,
    anchor: undefined,
    level: allList ? Math.max(0, b.level - baseLevel) : b.level
  }))
  const rawMd = serializeBlocks(exportBlocks, '').replace(/\n+$/, '')
  const plain = markdownToCleanPlain(rawMd)
  const html = markdownToHtml(rawMd)
  return { plain, html, rawMd, clipBlocks }
}

// ---- HTML → Markdown (for rich clipboard paste) ----

interface HtmlNode {
  type: 'text' | 'el'
  text?: string
  tag?: string
  attrs?: Record<string, string>
  children?: HtmlNode[]
}

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col', 'source', 'wbr'])

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, h) => String.fromCodePoint(parseInt(h, 16)))
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(raw))) {
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    attrs[m[1].toLowerCase()] = decodeEntities(val)
  }
  return attrs
}

function parseHtmlLite(html: string): HtmlNode[] {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|meta|title)[\s\S]*?<\/\1>/gi, '')
  const root: HtmlNode = { type: 'el', tag: 'root', children: [] }
  const stack: HtmlNode[] = [root]
  const tokenRe = /<\/?([A-Za-z][A-Za-z0-9-]*)(\s[^>]*)?\/?>|([^<]+)/g
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(cleaned))) {
    if (m[3] !== undefined) {
      stack[stack.length - 1].children!.push({ type: 'text', text: decodeEntities(m[3]) })
      continue
    }
    const rawToken = m[0]
    const tag = m[1].toLowerCase()
    const isClose = rawToken.startsWith('</')
    const selfClose = rawToken.endsWith('/>') || VOID_TAGS.has(tag)
    if (isClose) {
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].tag === tag) {
          stack.length = k
          break
        }
      }
    } else {
      const node: HtmlNode = {
        type: 'el',
        tag,
        attrs: m[2] ? parseAttrs(m[2]) : {},
        children: []
      }
      stack[stack.length - 1].children!.push(node)
      if (!selfClose) stack.push(node)
    }
  }
  return root.children!
}

function hasFormattingTags(html: string): boolean {
  return /<(a|strong|b|em|i|code|pre|h[1-6]|ul|ol|li|blockquote|del|s|strike|mark|table)\b/i.test(html)
}

function looksLikeMarkdown(plain: string): boolean {
  return /(?:^|\n)(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|\|.+\|)|\[[^\]]+\]\([^)]+\)|\[\[[^\]]+\]\]|\*\*[^*]+\*\*/.test(
    plain
  )
}

/**
 * Convert HTML clipboard data to clean Markdown when it carries rich formatting
 * (links, bold/italic, headings, lists, code, tables) that `text/plain` lost.
 * Returns `null` when plain text should be used as-is.
 */
export function htmlToMarkdown(html: string, plainFallback = ''): string | null {
  if (!html || !hasFormattingTags(html)) return null
  if (plainFallback && looksLikeMarkdown(plainFallback)) return null

  const ast = parseHtmlLite(html)

  const inline = (nodes: HtmlNode[]): string =>
    nodes
      .map((n) => {
        if (n.type === 'text') return (n.text ?? '').replace(/\s+/g, ' ')
        const t = n.tag!
        const ch = n.children ?? []
        if (t === 'br') return '\n'
        if (t === 'code') {
          const raw = textOf(ch).replace(/\n+/g, ' ').trim()
          return raw ? `\`${raw}\`` : ''
        }
        const inner = inline(ch)
        if (!inner.trim()) {
          if (t === 'img') {
            const src = n.attrs?.src
            const alt = n.attrs?.alt ?? ''
            return src && /^https?:\/\//i.test(src) ? `![${alt}](${src})` : ''
          }
          return inner
        }
        // Google Docs wraps bold/italic in <span style="font-weight:700;font-style:italic">
        if (t === 'span') {
          const style = n.attrs?.style ?? ''
          let res = inner
          if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(style)) res = wrapTrim(res, '**')
          if (/font-style\s*:\s*italic/i.test(style)) res = wrapTrim(res, '*')
          return res
        }
        if (t === 'strong' || t === 'b') return wrapTrim(inner, '**')
        if (t === 'em' || t === 'i') return wrapTrim(inner, '*')
        if (t === 'del' || t === 's' || t === 'strike') return wrapTrim(inner, '~~')
        if (t === 'mark') return wrapTrim(inner, '==')
        if (t === 'a') {
          const href = (n.attrs?.href ?? '').trim()
          if (!href || href.startsWith('javascript:')) return inner
          const trimmed = inner.trim()
          if (trimmed === href) return href
          return `[${trimmed}](${href})`
        }
        return inner
      })
      .join('')

  const textOf = (nodes: HtmlNode[]): string =>
    nodes.map((n) => (n.type === 'text' ? (n.text ?? '') : textOf(n.children ?? []))).join('')

  const wrapTrim = (s: string, marker: string): string => {
    const m = s.match(/^(\s*)([\s\S]*?)(\s*)$/)
    if (!m || !m[2]) return s
    return `${m[1]}${marker}${m[2]}${marker}${m[3]}`
  }

  const renderList = (listNode: HtmlNode, depth: number): string => {
    const ordered = listNode.tag === 'ol'
    const items = (listNode.children ?? []).filter((c) => c.type === 'el' && c.tag === 'li')
    const lines: string[] = []
    items.forEach((li, idx) => {
      const ch = li.children ?? []
      const nestedLists = ch.filter((c) => c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol'))
      const inlineChildren = ch.filter((c) => !(c.type === 'el' && (c.tag === 'ul' || c.tag === 'ol')))
      // Check for <input type="checkbox">
      let taskPrefix: string | null = null
      const checkNode = inlineChildren.find((c) => c.type === 'el' && c.tag === 'input' && c.attrs?.type === 'checkbox')
      if (checkNode) {
        taskPrefix = 'checked' in (checkNode.attrs ?? {}) ? '- [x] ' : '- [ ] '
      }
      const text = inline(inlineChildren).replace(/\n+/g, ' ').trim()
      const indent = '  '.repeat(depth)
      const bullet = taskPrefix ?? (ordered ? `${idx + 1}. ` : '- ')
      if (text || !nestedLists.length) lines.push(`${indent}${bullet}${text}`)
      for (const nl of nestedLists) {
        const sub = renderList(nl, depth + 1)
        if (sub) lines.push(sub)
      }
    })
    return lines.join('\n')
  }

  const renderTable = (tbl: HtmlNode): string => {
    const rows: string[][] = []
    const collectRows = (ns: HtmlNode[]): void => {
      for (const n of ns) {
        if (n.type !== 'el') continue
        if (n.tag === 'tr') {
          const cells = (n.children ?? [])
            .filter((c) => c.type === 'el' && (c.tag === 'th' || c.tag === 'td'))
            .map((c) => inline(c.children ?? []).replace(/\n+/g, ' ').replace(/\|/g, '\\|').trim())
          if (cells.length) rows.push(cells)
        } else {
          collectRows(n.children ?? [])
        }
      }
    }
    collectRows(tbl.children ?? [])
    if (!rows.length) return ''
    const cols = Math.max(...rows.map((r) => r.length))
    const pad = (r: string[]): string[] => [...r, ...Array(Math.max(0, cols - r.length)).fill('')]
    const head = pad(rows[0])
    const sep = head.map(() => '---')
    const body = rows.slice(1).map((r) => `| ${pad(r).join(' | ')} |`)
    return [`| ${head.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...body].join('\n')
  }

  const blocks = (nodes: HtmlNode[]): string[] => {
    const out: string[] = []
    let inlineBuf: HtmlNode[] = []
    const flushInline = (): void => {
      if (!inlineBuf.length) return
      const s = inline(inlineBuf).trim()
      inlineBuf = []
      if (s) out.push(s)
    }
    for (const n of nodes) {
      if (n.type === 'text') {
        if (n.text?.trim() || inlineBuf.length) inlineBuf.push(n)
        continue
      }
      const t = n.tag!
      const ch = n.children ?? []
      if (/^h[1-6]$/.test(t)) {
        flushInline()
        const lvl = Number(t[1])
        const txt = inline(ch).replace(/\n+/g, ' ').trim()
        if (txt) out.push(`${'#'.repeat(lvl)} ${txt}`)
      } else if (t === 'p') {
        flushInline()
        const txt = inline(ch).trim()
        if (txt) out.push(txt)
      } else if (t === 'pre') {
        flushInline()
        const codeEl = ch.find((c) => c.type === 'el' && c.tag === 'code')
        const cls = codeEl?.attrs?.class ?? n.attrs?.class ?? ''
        const lang = cls.match(/language-([A-Za-z0-9_-]+)/)?.[1] ?? ''
        const raw = textOf(codeEl ? (codeEl.children ?? []) : ch).replace(/\n$/, '')
        out.push(`\`\`\`${lang}\n${raw}\n\`\`\``)
      } else if (t === 'ul' || t === 'ol') {
        flushInline()
        const listMd = renderList(n, 0)
        if (listMd) out.push(listMd)
      } else if (t === 'blockquote') {
        flushInline()
        const inner = blocks(ch).join('\n')
        if (inner) {
          out.push(
            inner
              .split('\n')
              .map((l) => `> ${l}`)
              .join('\n')
          )
        }
      } else if (t === 'table') {
        flushInline()
        const tblMd = renderTable(n)
        if (tblMd) out.push(tblMd)
      } else if (t === 'hr') {
        flushInline()
        out.push('---')
      } else if (t === 'div' || t === 'section' || t === 'article' || t === 'main' || t === 'body' || t === 'html') {
        flushInline()
        out.push(...blocks(ch))
      } else {
        inlineBuf.push(n)
      }
    }
    flushInline()
    return out
  }

  const md = blocks(ast).join('\n\n').trim()
  if (!md || md === plainFallback.trim()) return null
  return md
}
