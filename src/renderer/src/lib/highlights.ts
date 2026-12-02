/**
 * PDF highlight model + persistence. Geometry lives in a JSON sidecar next to the
 * PDF (`<pdf>.hl.json`), mirroring Logseq's `.edn` sidecar. Coordinates are stored
 * as fractions of the page size so they survive zoom/resize.
 */

export interface HlRect {
  /** All fractions (0–1) of the page width/height. */
  left: number
  top: number
  width: number
  height: number
}

export interface Highlight {
  id: string
  page: number // 1-based
  color: string // hex
  text: string
  rects: HlRect[]
  /** 'text' (default) draws a filled marker; 'area' draws an outlined box (a captured region). */
  kind?: 'text' | 'area'
  createdAt: number
}

export const HL_COLORS = ['#f7d44c', '#7ee081', '#6cb6ff', '#ff8fa3', '#c79bff']

/** Highlights live in a `<file>.pdf.hl.json` sidecar beside the PDF (the main process
 *  derives that name; it has its own IPC because the note channels take `.md` only —
 *  routing them through writeNote is how every highlight used to be silently dropped). */
export async function loadHighlights(pdfPath: string): Promise<Highlight[]> {
  const text = await window.verso.readHighlights(pdfPath)
  if (!text) return []
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** Resolves to an error message when the write failed, so the caller can surface it. */
export async function saveHighlights(pdfPath: string, list: Highlight[]): Promise<string | null> {
  const r = await window.verso.writeHighlights(pdfPath, JSON.stringify(list, null, 2))
  return r.ok ? null : r.error
}
