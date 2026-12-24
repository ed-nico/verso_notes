/**
 * LaTeX rendering, kept behind ONE module (`renderMath` / `renderMathSync`) so
 * the engine can be swapped without touching a component — same shape as lib/mermaid.ts.
 */
export const MATH_INLINE_SRC = String.raw`\$(?![\s$])((?:\\.|[^$\n\\])+?)(?<!\s)\$(?!\d)`

type Katex = (typeof import('katex'))['default']

let loadedKatex: Katex | null = null
let loading: Promise<Katex> | null = null
const mathCache = new Map<string, string>()
const MATH_CACHE_MAX = 512

function load(): Promise<Katex> {
  loading ??= Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => {
    loadedKatex = m.default
    return m.default
  })
  return loading
}

function renderWith(katex: Katex, tex: string, displayMode: boolean): string {
  const key = `${displayMode ? 'D' : 'I'}\0${tex}`
  const hit = mathCache.get(key)
  if (hit !== undefined) return hit
  const html = katex.renderToString(tex, {
    displayMode,
    throwOnError: false,
    errorColor: 'var(--danger)',
    output: 'html',
    maxSize: 20,
    strict: false
  })
  if (mathCache.size >= MATH_CACHE_MAX) {
    const first = mathCache.keys().next().value
    if (first !== undefined) mathCache.delete(first)
  }
  mathCache.set(key, html)
  return html
}

/** Synchronous render once KaTeX has loaded (`null` while the lazy chunk is still loading). */
export function renderMathSync(tex: string, displayMode: boolean): string | null {
  return loadedKatex ? renderWith(loadedKatex, tex, displayMode) : null
}

/** Async render — triggers lazy KaTeX load on first call. */
export async function renderMath(tex: string, displayMode: boolean): Promise<string> {
  const katex = loadedKatex ?? (await load())
  return renderWith(katex, tex, displayMode)
}
