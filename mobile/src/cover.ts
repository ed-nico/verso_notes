/** A note's cover image, by the desktop's rules (its NoteHeader pulls in the desktop store). */
const COVER_KEYS = new Set(['cover', 'image', 'poster', 'thumbnail', 'artwork', 'jacket'])
const IMG_RE = /\.(png|jpe?g|gif|webp|svg|avif)(\?.*)?$/i

export function noteCoverOf(fm: Record<string, unknown> | undefined): string | null {
  const texts = Object.entries(fm ?? {})
    .filter((e): e is [string, string] => !e[0].startsWith('_') && typeof e[1] === 'string')
    .map(([k, v]) => [k.toLowerCase(), v.trim()] as const)
  const named = texts.find(([k, v]) => COVER_KEYS.has(k) && (/^(https?:|data:image\/)/i.test(v) || IMG_RE.test(v)))
  return (named ?? texts.find(([, v]) => IMG_RE.test(v)))?.[1] ?? null
}
