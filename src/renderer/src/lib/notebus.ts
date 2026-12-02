/**
 * Lets the PDF pane insert a block into the currently-open note editor live
 * (the editor owns its block state, so we push through it rather than the store),
 * and lets NoteTitle hand focus smoothly to the first block on Enter.
 */
type Handler = (markdown: string) => void
type FocusHandler = () => void

const handlers = new Map<string, Handler>()
const focusHandlers = new Map<string, FocusHandler>()

export const noteBus = {
  subscribe(path: string, fn: Handler): () => void {
    handlers.set(path, fn)
    return () => {
      if (handlers.get(path) === fn) handlers.delete(path)
    }
  },
  subscribeFocus(path: string, fn: FocusHandler): () => void {
    focusHandlers.set(path, fn)
    return () => {
      if (focusHandlers.get(path) === fn) focusHandlers.delete(path)
    }
  },
  /** Returns true if a live editor for `path` handled the insert. */
  insert(path: string, markdown: string): boolean {
    const h = handlers.get(path)
    if (h) {
      h(markdown)
      return true
    }
    return false
  },
  /** Focus the first block of `path`'s live editor (used when pressing Enter in NoteTitle). */
  focusFirst(path: string): boolean {
    const f = focusHandlers.get(path)
    if (f) {
      f()
      return true
    }
    return false
  }
}
