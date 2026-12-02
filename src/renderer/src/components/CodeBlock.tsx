import { useEffect, useMemo, useState } from 'react'

type Hljs = (typeof import('highlight.js/lib/common'))['default']

let loadedHljs: Hljs | null = null
let hljsPromise: Promise<Hljs> | null = null
const hlCache = new Map<string, string>()
const HL_CACHE_MAX = 256

function loadHljs(): Promise<Hljs> {
  hljsPromise ??= import('highlight.js/lib/common').then((m) => {
    loadedHljs = m.default
    return m.default
  })
  return hljsPromise
}

function highlightSync(hljs: Hljs, text: string, lang?: string): string | null {
  const key = `${lang ?? ''}\0${text}`
  const hit = hlCache.get(key)
  if (hit !== undefined) return hit
  try {
    let value: string
    if (lang && hljs.getLanguage(lang)) {
      value = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value
    } else if (!lang && text.length <= 2000) {
      value = hljs.highlightAuto(text).value
    } else {
      return null
    }
    if (hlCache.size >= HL_CACHE_MAX) {
      const first = hlCache.keys().next().value
      if (first !== undefined) hlCache.delete(first)
    }
    hlCache.set(key, value)
    return value
  } catch {
    return null
  }
}

/** Highlight `text` synchronously once highlight.js is loaded (zero 1-frame lag). */
function useHighlighted(text: string, lang?: string): string | null {
  const [ready, setReady] = useState(() => loadedHljs !== null)
  useEffect(() => {
    if (loadedHljs) return
    let cancelled = false
    void loadHljs().then(() => !cancelled && setReady(true))
    return () => {
      cancelled = true
    }
  }, [])
  return useMemo(() => (ready && loadedHljs ? highlightSync(loadedHljs, text, lang) : null), [ready, text, lang])
}

/**
 * The colour layer behind the code-editing textarea: same text, same metrics,
 * painted underneath while the textarea's own text is transparent — so you get
 * live syntax highlighting while editing. Purely decorative (aria-hidden).
 */
export function CodeHighlightLayer({
  text,
  lang,
  preRef
}: {
  text: string
  lang?: string
  preRef?: React.Ref<HTMLPreElement>
}): React.JSX.Element {
  const html = useHighlighted(text, lang)
  // A trailing newline collapses in a <pre> but not in a textarea — pad it so the
  // layer's height (and every line's position) matches the field exactly.
  const padded = text.endsWith('\n') ? text + ' ' : text
  return (
    <pre ref={preRef} className="code-hl-layer hljs" aria-hidden="true">
      {html !== null ? (
        // hljs escapes the source and only injects <span> tags, so this is safe.
        <code dangerouslySetInnerHTML={{ __html: text.endsWith('\n') ? html + ' ' : html }} />
      ) : (
        <code>{padded || ' '}</code>
      )}
    </pre>
  )
}

/**
 * A syntax-highlighted code block. highlight.js is imported lazily (its common
 * bundle is sizeable) so it never weighs down startup — until then the code
 * shows as plain monospace text, then upgrades to highlighted in place.
 */
export function CodeBlock({ text, lang }: { text: string; lang?: string }): React.JSX.Element {
  const html = useHighlighted(text, lang)
  const [copied, setCopied] = useState(false)

  return (
    <pre className="bl-code hljs" data-lang={lang || undefined}>
      <button
        type="button"
        className="code-copy-btn"
        title="Copy code"
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation()
          void navigator.clipboard?.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1400)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      {html !== null ? (
        // hljs escapes the source and only injects <span> tags, so this is safe.
        <code dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code>{text || ' '}</code>
      )}
    </pre>
  )
}
