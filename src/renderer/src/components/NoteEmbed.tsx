import { createContext, useContext } from 'react'
import { useStore } from '../store'
import { renderNote, type InlineOpts } from './NotePreview'

/**
 * `![[Note]]` — a note rendered inside another note.
 *
 * This is note-level transclusion only. Block references were removed from the app
 * on purpose and nothing here brings them back: an embed names a whole note, which
 * is what a hub or map-of-content page is actually made of.
 *
 * The embed is READ-ONLY and derives everything from `texts` on render, exactly as
 * the hover preview does — no copy of the content is stored, so the source note
 * stays the only place it lives.
 */

/** Paths already being rendered further up the tree. `![[A]]` inside A — directly
 *  or through a chain — would otherwise recurse until the stack blew. */
const EmbedChain = createContext<readonly string[]>([])

export function NoteEmbed({ raw, host }: { raw: string; host?: string }): React.JSX.Element {
  useStore((s) => s.fileResolver)
  useStore((s) => s.index)
  const resolveLink = useStore((s) => s.resolveLink)
  const parsed = useStore((s) => s.parsed)
  const openNote = useStore((s) => s.openNote)
  const openInSidePane = useStore((s) => s.openInSidePane)
  const openTag = useStore((s) => s.openTag)

  const outer = useContext(EmbedChain)
  const chain = host && !outer.includes(host) ? [...outer, host] : outer
  const path = resolveLink(raw)
  useStore((s) => (path ? s.texts[path] : undefined))

  if (!path) {
    return (
      <div className="note-embed missing">
        <span className="note-embed-title">{raw}</span>
        <span className="note-embed-note">No note with this name yet.</span>
      </div>
    )
  }
  if (chain.includes(path)) {
    return (
      <div className="note-embed missing">
        <span className="note-embed-title">{raw}</span>
        <span className="note-embed-note">Already shown further up — an embed can’t contain itself.</span>
      </div>
    )
  }

  const name = parsed[path]?.name ?? path.replace(/\.md$/i, '')
  const text = useStore.getState().texts[path]
  const opts: InlineOpts = {
    isResolved: (r) => resolveLink(r) !== null,
    onNavigate: (r, side) => {
      const target = resolveLink(r)
      if (target) (side ? openInSidePane : openNote)(target)
    },
    onTag: openTag,
    noPreview: true
  }

  return (
    <EmbedChain.Provider value={[...chain, path]}>
      <div className="note-embed">
        <button
          className="note-embed-title"
          title="Open this note"
          onClick={(e) => (e.metaKey || e.ctrlKey ? openInSidePane(path) : openNote(path))}
        >
          {name}
        </button>
        <div className="note-embed-body">
          {text === undefined ? (
            <span className="note-embed-note">Loading…</span>
          ) : text.trim() === '' ? (
            <span className="note-embed-note">This note is empty.</span>
          ) : (
            renderNote(text, opts, (r) => <NoteEmbed raw={r} />)
          )}
        </div>
      </div>
    </EmbedChain.Provider>
  )
}
