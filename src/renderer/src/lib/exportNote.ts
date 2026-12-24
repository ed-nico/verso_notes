import { useStore } from '../store'

/** Flush pending edits, then print a note to PDF. The print stylesheet isolates the
 *  written page, so a note being viewed as a mind map steps back to it meanwhile. */
export async function exportNotePdf(path: string): Promise<void> {
  const s = useStore.getState()
  const asMap = !!s.mapNotes[path]
  if (asMap) {
    s.toggleMap(path)
    await new Promise((r) => setTimeout(r, 250)) // let the outline mount and lay out
  }
  await s.saveActive()
  await window.verso.exportPdf(path.replace(/\.md$/i, '').split('/').pop() ?? 'note')
  if (asMap && !useStore.getState().mapNotes[path]) useStore.getState().toggleMap(path)
}
