/** True while an input method (Japanese, Chinese, Korean, dead-key accents…) is
 *  composing. The Enter/Arrow/Escape that commits or navigates a candidate belongs
 *  to the IME: acting on it split blocks, submitted forms and closed palettes
 *  halfway through a word. (keyCode 229 covers Safari/WebKit's post-commit Enter.) */
export function isComposing(e: { nativeEvent: KeyboardEvent } | KeyboardEvent): boolean {
  const n = 'nativeEvent' in e ? e.nativeEvent : e
  return n.isComposing || n.keyCode === 229
}
