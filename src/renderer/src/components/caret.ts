/**
 * Where the editor should place the caret after the next render.
 *
 * The block outliner mounts a fresh <textarea> whenever the edited block changes,
 * so caret placement can't happen at the call site — the element doesn't exist
 * yet. Callers stash a request here and an effect applies it once the textarea is
 * mounted (clamping to the field's length and focusing it).
 */
export type CaretPos = 'start' | 'end' | number

export interface PendingCaret {
  id: number
  pos: CaretPos
  /** Set to select a range rather than collapse the caret. */
  end?: CaretPos
}

/**
 * Advance `r` past any non-rendered Markdown syntax spans at the current position:
 * - Obsidian `%%...%%` comments
 * - `](url)` after a Markdown link's visible `[label]`
 * - `![...](url)` / `![[...]]` image syntax (which renders as `<img>` with no DOM text)
 * - `[[target|` (or `[[target\|`) before a wikilink's visible alias, and closing `]]`
 */
function skipHiddenSyntax(raw: string, r: number): number {
  let pos = r
  for (;;) {
    // Obsidian comment: `%% ... %%`
    if (raw.startsWith('%%', pos)) {
      const end = raw.indexOf('%%', pos + 2)
      if (end !== -1) {
        pos = end + 2
        continue
      }
    }
    // Closing `](url)` right after a Markdown link's `[label]`
    if (raw.startsWith('](', pos)) {
      const close = raw.indexOf(')', pos + 2)
      if (close !== -1 && !raw.slice(pos + 2, close).includes('\n')) {
        pos = close + 1
        continue
      }
    }
    // Closing `]]` of a wikilink
    if (raw.startsWith(']]', pos)) {
      pos += 2
      continue
    }
    // Image embed `![alt](url)` or `![[photo.png]]` (no text nodes in DOM)
    if (raw.startsWith('![[', pos)) {
      const close = raw.indexOf(']]', pos + 3)
      if (close !== -1 && !raw.slice(pos + 3, close).includes('\n')) {
        pos = close + 2
        continue
      }
    }
    if (raw.startsWith('![', pos)) {
      const mid = raw.indexOf('](', pos + 2)
      if (mid !== -1 && !raw.slice(pos + 2, mid).includes('\n')) {
        const close = raw.indexOf(')', mid + 2)
        if (close !== -1 && !raw.slice(mid + 2, close).includes('\n')) {
          pos = close + 1
          continue
        }
      }
    }
    // Opening `[[` of a wikilink: if it carries an alias (`[[target|alias]]` or
    // `[[target\|alias]]`), skip past the `|` so matching aligns with the alias!
    if (raw.startsWith('[[', pos)) {
      const close = raw.indexOf(']]', pos + 2)
      if (close !== -1 && !raw.slice(pos + 2, close).includes('\n')) {
        const inner = raw.slice(pos + 2, close)
        const pipe = inner.indexOf('|')
        pos = pipe !== -1 ? pos + 2 + pipe + 1 : pos + 2
        continue
      }
    }
    // Opening `[` of a `[label](url)` link
    if (raw[pos] === '[') {
      const mid = raw.indexOf('](', pos + 1)
      if (mid !== -1 && !raw.slice(pos + 1, mid).includes('\n')) {
        const close = raw.indexOf(')', mid + 2)
        if (close !== -1 && !raw.slice(mid + 2, close).includes('\n')) {
          pos += 1
          continue
        }
      }
    }
    break
  }
  return pos
}

/**
 * Map an offset in a block's RENDERED text to its RAW Markdown. Walks both strings
 * while skipping hidden Markdown regions (`](url)`, `[[target|`, `%%comment%%`,
 * images) so characters after a link or comment never match inside the hidden URL
 * or target. Returns null when the texts don't line up (maths, embeds).
 */
export function renderedToRawOffset(raw: string, rendered: string, off: number): number | null {
  let r = 0
  for (let i = 0; i < off && i < rendered.length; i++) {
    r = skipHiddenSyntax(raw, r)
    const ch = rendered[i]
    if (/\s/.test(ch)) {
      while (r < raw.length) {
        const skipped = skipHiddenSyntax(raw, r)
        if (skipped !== r) {
          r = skipped
          continue
        }
        if (/\s/.test(raw[r])) r++
        else break
      }
      continue
    }
    // Advance through inline formatting markers (`*`, `_`, `~`, `=`, `` ` ``, `#`)
    // while stepping carefully so hidden spans (`](url)`, `[[target|`) are never
    // entered by a blind indexOf jump.
    let found = -1
    let scan = r
    while (scan < raw.length) {
      const next = skipHiddenSyntax(raw, scan)
      if (next !== scan) {
        scan = next
        continue
      }
      if (raw[scan] === ch) {
        found = scan
        break
      }
      scan++
    }
    if (found === -1) return null
    r = found + 1
  }
  return r
}
