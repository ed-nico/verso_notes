/**
 * Filename → vault path for assets, so an Obsidian-style `![[photo.png]]` (which
 * names a file, not a path) can find it. Fetched once per vault via `listAssets`
 * and dropped whenever an asset is added, moved or removed.
 */
interface AssetLookup {
  byName: Map<string, string>
  byPath: Map<string, string>
}

let cache: Promise<AssetLookup> | null = null
let syncCache: AssetLookup | null = null

export function invalidateAssetIndex(): void {
  cache = null
  syncCache = null
}

function lookupIn(idx: AssetLookup, target: string): string | null {
  const t = target.trim()
  if (!t) return null
  if (t.includes('/')) {
    return idx.byPath.get(t.toLowerCase()) ?? t
  }
  return idx.byName.get(t.toLowerCase()) ?? null
}

function load(): Promise<AssetLookup> {
  if (!cache) {
    cache = window.verso.listAssets().then(
      (list) => {
        const byName = new Map<string, string>()
        const byPath = new Map<string, string>()
        // Shortest path wins a name clash: `assets/x.png` over `Archive/old/x.png`.
        for (const a of [...list].sort((x, y) => x.path.length - y.path.length)) {
          byPath.set(a.path.toLowerCase(), a.path)
          const k = a.name.toLowerCase()
          if (!byName.has(k)) byName.set(k, a.path)
        }
        const built = { byName, byPath }
        syncCache = built
        return built
      },
      () => {
        const empty = { byName: new Map(), byPath: new Map() }
        syncCache = empty
        return empty
      }
    )
  }
  return cache
}

/** Synchronous lookup once the vault's asset index has resolved (`undefined` while cold). */
export function peekAsset(target: string): string | null | undefined {
  if (!syncCache) return undefined
  return lookupIn(syncCache, target)
}

/** The vault path for an embed target: a path that already has a `/` is resolved
 *  by full path (never hijacked by a shorter basename collision); a bare filename
 *  is looked up by name. Null when nothing matches. */
export async function resolveAsset(target: string): Promise<string | null> {
  const idx = syncCache ?? (await load())
  return lookupIn(idx, target)
}
