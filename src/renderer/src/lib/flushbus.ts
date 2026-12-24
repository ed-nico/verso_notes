/** Saves that live OUTSIDE the store's write buffer (the canvas's own debounce, …).
 *  The window-close path awaits every one before acking main, which destroys the
 *  window without a `beforeunload` — a flush hung on that event never ran. */
type Flusher = () => Promise<unknown> | void
const flushers = new Set<Flusher>()

export function registerFlusher(fn: Flusher): () => void {
  flushers.add(fn)
  return () => {
    flushers.delete(fn)
  }
}

export async function flushRegistered(): Promise<void> {
  await Promise.allSettled([...flushers].map((fn) => fn()))
}
