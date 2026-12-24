import { useStore } from '../store'
import { seekPlayer } from './videobus'

function unescapeParens(s: string): string {
  return s.replace(/%28/g, '(').replace(/%29/g, ')')
}

/** Handle a click on a standard Markdown link `[text](target)`. */
export function openLinkTarget(target: string): void {
  // Video timestamp: video-seek:<provider>:<id>:<seconds> → seek the embedded player.
  if (target.startsWith('video-seek:')) {
    const rest = target.slice('video-seek:'.length)
    const at = rest.lastIndexOf(':')
    if (at > 0) seekPlayer(rest.slice(0, at), Number(rest.slice(at + 1)) || 0)
    return
  }
  // PDF highlight ref: hl:<pdfPath>#<id>
  if (target.startsWith('hl:')) {
    const rest = target.slice(3)
    const hash = rest.lastIndexOf('#')
    if (hash > 0) useStore.getState().openPdf(unescapeParens(rest.slice(0, hash)), rest.slice(hash + 1))
    return
  }
  // PDF file
  if (/\.pdf($|[?#])/i.test(target)) {
    useStore.getState().openPdf(unescapeParens(target.replace(/[?#].*$/, '')))
    return
  }
  // External link → OS browser / mail app (main denies in-app windows and opens
  // http(s) and mailto externally).
  if (/^(https?|mailto):/i.test(target)) {
    window.open(target, '_blank')
    return
  }
  // Any OTHER scheme (`obsidian://`, `tel:`, `file:`, `javascript:` …) is not a note
  // name: falling through minted a note called `obsidian:/x.md`. Nothing to open.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) {
    useStore.setState({ saveError: `Verso can't open ${target.split(':')[0]}: links` })
    return
  }
  // Otherwise treat as a note path
  void useStore.getState().navigate(target)
}
