import { useEffect, useRef } from 'react'
import { useStore } from '../store'
import { isComposing } from '../lib/ime'
import { dirname } from '../lib/links'
import { noteBus } from '../lib/notebus'

/**
 * Editable page title shown at the top of a note. The title IS the note's
 * filename (without `.md`); committing a change renames the file via the store,
 * which rewrites every wikilink/backlink across the vault. Type a "/" to also
 * move the note into a folder.
 */
export function NoteTitle({ path }: { path: string }): React.JSX.Element {
  const name = useStore(
    (s) => s.files.find((f) => f.path === path)?.name ?? path.replace(/\.md$/i, '').split('/').pop() ?? ''
  )
  const renameNote = useStore((s) => s.renameNote)
  const shouldFocus = useStore((s) => s.focusTitleFor === path)
  const clearFocusTitle = useStore((s) => s.clearFocusTitle)
  const inputRef = useRef<HTMLInputElement>(null)
  const enterJumpRef = useRef(false)

  useEffect(() => {
    if (!shouldFocus) return
    clearFocusTitle()
    requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
  }, [shouldFocus, clearFocusTitle])

  const commit = async (value: string): Promise<void> => {
    const jump = enterJumpRef.current
    enterJumpRef.current = false
    const trimmed = value.trim().replace(/\.md$/i, '')
    let targetPath = path
    if (trimmed && trimmed !== name) {
      const dir = dirname(path)
      const candidate = trimmed.includes('/') ? `${trimmed}.md` : dir ? `${dir}/${trimmed}.md` : `${trimmed}.md`
      await renameNote(path, trimmed)
      if (useStore.getState().fileSet.has(candidate)) targetPath = candidate
    }
    if (jump) {
      requestAnimationFrame(() => {
        noteBus.focusFirst(targetPath)
      })
    }
  }

  return (
    <input
      ref={inputRef}
      className="note-title"
      key={path}
      defaultValue={name}
      placeholder="Untitled"
      spellCheck={false}
      onKeyDown={(e) => {
        if (isComposing(e)) return
        if (e.key === 'Enter') {
          e.preventDefault()
          enterJumpRef.current = true
          e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          e.currentTarget.value = name
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => void commit(e.target.value)}
    />
  )
}
