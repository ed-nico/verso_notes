/** Resolve a markdown image/file `src` to something the renderer can load. */
export function assetUrl(src: string): string {
  if (/^(https?:|data:|verso:)/i.test(src)) return src
  // Workspace-relative path -> custom protocol served by the main process.
  // Decode each segment first: Markdown paths are normally written URL-encoded
  // (`Meiji%20Shrine.png` — a bare space ends the link), and encoding that again
  // asked the protocol for a file literally named `Meiji%20Shrine.png`.
  return 'verso://asset/' + src.split('/').map((s) => encodeURIComponent(safeDecode(s))).join('/')
}

/** decodeURIComponent, but a stray `%` (a real filename like `100%.png`) stays as written. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Read a File as base64 (no data: prefix), for saving via the asset IPC. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
