import { useEffect, useState } from 'react'
import { renderMath, renderMathSync } from '../lib/math'

function useMathHtml(tex: string, display: boolean): string | null {
  const sync = renderMathSync(tex, display)
  const [asyncHtml, setAsyncHtml] = useState<string | null>(() => sync)
  const html = sync ?? asyncHtml
  useEffect(() => {
    if (renderMathSync(tex, display) !== null) return
    let cancelled = false
    void renderMath(tex, display).then((h) => {
      if (!cancelled) setAsyncHtml(h)
    })
    return () => {
      cancelled = true
    }
  }, [tex, display])
  return html
}

export function MathSpan({ tex }: { tex: string }): React.JSX.Element {
  const html = useMathHtml(tex, false)
  if (html === null) return <code className="bl-math-raw">{tex}</code>
  return <span className="bl-math" dangerouslySetInnerHTML={{ __html: html }} />
}

export function MathBlock({ tex }: { tex: string }): React.JSX.Element {
  const html = useMathHtml(tex, true)
  if (html === null) return <pre className="bl-math-raw block">{tex}</pre>
  return <div className="bl-math display" dangerouslySetInnerHTML={{ __html: html }} />
}
