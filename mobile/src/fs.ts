/**
 * VaultFS — the mobile app's only filesystem surface. On a device it reads a
 * folder on shared storage (kept in sync by Syncthing/FolderSync/Nextcloud);
 * in the browser (dev/e2e) an in-memory sample vault stands in.
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { Filesystem, Encoding } from '@capacitor/filesystem'
import type { NoteFile } from '@shared/types'

/** Native folder picker (see FolderPickerPlugin.java); rejects on cancel. */
export const FolderPicker = registerPlugin<{ pick(): Promise<{ path: string }> }>('FolderPicker')

/** Turn what people type/paste into a real path: the Files app displays
 *  "/Internal storage/…" for what is actually /storage/emulated/0/…. */
export function normalizeRoot(input: string): string {
  let p = input.trim().replace(/\/+$/, '')
  p = p.replace(/^\/?internal storage\//i, '/storage/emulated/0/')
  p = p.replace(/^\/sdcard(\/|$)/i, '/storage/emulated/0$1')
  return p
}

export interface VaultFS {
  /** All .md files under the vault root, recursively. */
  list(): Promise<NoteFile[]>
  read(path: string): Promise<string>
  write(path: string, text: string): Promise<void>
  /** Something an <img> can load for an image named in a note, or null when the
   *  vault has no such file. Complete once `list()` has run. */
  imageUrl(src: string): string | null
}

const IMAGE_RE = /\.(png|jpe?g|gif|webp|svg|avif)$/i

/** decodeURIComponent, but a stray `%` (a real filename like `100%.png`) stays as written. */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/**
 * Which vault file an image reference means. Markdown paths arrive URL-encoded
 * (`Meiji%20Shrine.png`), and `![[photo.png]]` names a file rather than a path, so a
 * bare name is looked up by name — the shortest path winning a clash, as on the desktop.
 */
function findAsset(assets: string[], src: string): string | null {
  const want = safeDecode(src.trim()).replace(/^\.?\//, '').toLowerCase()
  const exact = assets.find((a) => a.toLowerCase() === want)
  if (exact || want.includes('/')) return exact ?? null
  return (
    assets
      .filter((a) => a.toLowerCase().endsWith('/' + want))
      .sort((a, b) => a.length - b.length)[0] ?? null
  )
}

const isRemote = (src: string): boolean => /^(https?:|data:image\/)/i.test(src.trim())

/** Folders never worth scanning on the phone. */
const IGNORED = new Set(['.git', '.obsidian', '.verso', '.trash', '.stfolder', '.stversions', 'node_modules'])

class DeviceFS implements VaultFS {
  private assets: string[] = []
  /** Last write per path. Edits write immediately, so two quick ones to the same note
   *  must land in order, and a read must see the write before it. */
  private writes = new Map<string, Promise<void>>()

  constructor(private root: string) {}

  private abs(rel: string): string {
    return `${this.root}/${rel}`
  }

  async list(): Promise<NoteFile[]> {
    const out: NoteFile[] = []
    const assets: string[] = []
    const walk = async (rel: string): Promise<void> => {
      const dir = rel ? this.abs(rel) : this.root
      const { files } = await Filesystem.readdir({ path: dir })
      for (const f of files) {
        if (f.name.startsWith('.') || IGNORED.has(f.name)) continue
        const childRel = rel ? `${rel}/${f.name}` : f.name
        if (f.type === 'directory') await walk(childRel)
        else if (f.name.toLowerCase().endsWith('.md')) {
          out.push({ path: childRel, name: f.name.replace(/\.md$/i, ''), mtime: f.mtime ?? 0 })
        } else if (IMAGE_RE.test(f.name)) assets.push(childRel)
      }
    }
    await walk('')
    this.assets = assets
    return out.sort((a, b) => b.mtime - a.mtime)
  }

  imageUrl(src: string): string | null {
    if (isRemote(src)) return src.trim()
    const hit = findAsset(this.assets, src)
    return hit && Capacitor.convertFileSrc(this.abs(hit).split('/').map(encodeURIComponent).join('/'))
  }

  async read(path: string): Promise<string> {
    await this.writes.get(path)?.catch(() => undefined)
    const r = await Filesystem.readFile({ path: this.abs(path), encoding: Encoding.UTF8 })
    return typeof r.data === 'string' ? r.data : ''
  }

  async write(path: string, text: string): Promise<void> {
    const before = this.writes.get(path) ?? Promise.resolve()
    const mine = before
      .catch(() => undefined)
      .then(async () => {
        await Filesystem.writeFile({ path: this.abs(path), data: text, encoding: Encoding.UTF8, recursive: true })
      })
    this.writes.set(path, mine)
    try {
      await mine
    } finally {
      if (this.writes.get(path) === mine) this.writes.delete(path)
    }
  }
}

/** Browser dev/e2e stand-in: a small interlinked vault in memory. */
class ShimFS implements VaultFS {
  private notes = new Map<string, string>([
    ['Welcome.md', '- Welcome to **Verso mobile**\n- Open [[Reading List]] or the [[Projects/Alpha]] project\n- tags work: #mobile #demo\n\n![[Reading List]]\n'],
    ['Reading List.md', '- [ ] Dune\n- [x] The Dispossessed\n- see [[Projects/Alpha]]\n'],
    ['Projects/Alpha.md', '---\nstatus: active\npriority: 1\n---\n# Alpha\n\n- links back to [[Welcome]]\n- `inline code` and *italics* and [a url](https://example.com)\n- [ ] ship the beta\n'],
    ['Projects/Beta.md', '---\nstatus: done\npriority: 2\n---\n- finished project\n'],
    ['Books/Dune.md', '---\ntags: [book]\nstatus: active\nauthor: "[[Frank Herbert]]"\nrating: 5\nPages: 412\nRead: 206\nStarted: 2026-07-02\nEnded: 2026-07-11\nGenre: Sci-fi\nCover: Assets/dune%20cover.svg\n---\n# Dune\n\n## Themes\n\n- Ecology\n  - Water\n- [ ] Power\n\nA paragraph the map only hints at.\n\n## Quotes\n\n- see [[Welcome]]\n\n![[dune cover.svg]]\n'],
    ['Books/Emma.md', '---\ntags: [book]\nstatus: done\nauthor: "[[Jane Austen]]"\nPages: 300\nRead: 300\nStarted: 2026-07-09\nEnded: 2026-07-20\nGenre: Classic\n---\n- [x] read\n'],
    ['Books/Solaris.md', '---\ntags: [book]\nstatus: active\nauthor: "[[Frank Herbert]]"\nPages: 200\nRead: 20\nStarted: 2026-07-28\nGenre: Sci-fi\n---\n'],
    ['Frank Herbert.md', '---\ntags: [person]\n---\n- writer\n'],
    ['Table Demo.md', '# Demo\n\n| Col A | Col B |\n| --- | --- |\n| one | **bold** |\n| two | [[Welcome]] |\n'],
    ['Daily/2026/07/2026-07-11.md', '- an existing journal entry\n'],
    ['Daily/2026/07/2026-07-10.md', '- older day one\n'],
    ['Daily/2026/07/2026-07-09.md', '- older day two\n- [ ] journal task\n'],
    ['.verso/bases.json', JSON.stringify([{ id: 'b1', name: 'Active things', folder: '', tag: '', filters: [{ key: 'status', op: 'is', value: 'active' }], columns: ['name', 'status', 'priority'], groupKey: '', aggregates: {}, sortKey: 'name', sortDir: 'asc', layout: 'table' }, {
      id: 'b2', name: 'Books', folder: 'Books', tag: '', filters: [], columns: ['name', 'author', 'Progress', 'Days', 'Genre'], groupKey: '', aggregates: { Days: 'sum' }, sortKey: 'name', sortDir: 'asc', layout: 'table',
      formulas: [{ name: 'Progress', expr: 'percent(Read, Pages)', format: 'percent' }, { name: 'Days', expr: 'readingDays(Started, Ended)', format: 'days' }],
      activeView: 0,
      views: [
        { id: 'v1', name: 'Table', layout: 'table', groupKey: '', sortKey: 'name', sortDir: 'asc' },
        { id: 'v2', name: 'Gallery', layout: 'gallery', groupKey: '', sortKey: 'name', sortDir: 'asc' },
        { id: 'v3', name: 'Board', layout: 'board', groupKey: 'status', sortKey: 'name', sortDir: 'asc' },
        { id: 'v4', name: 'Calendar', layout: 'calendar', groupKey: '', sortKey: 'name', sortDir: 'asc', dateKey: 'Started', endDateKey: 'Ended', calOngoingToday: false },
        { id: 'v5', name: 'Bars', layout: 'chart', groupKey: '', sortKey: 'name', sortDir: 'asc', chartKind: 'bar', chartX: 'Genre' },
        { id: 'v6', name: 'Rows', layout: 'chart', groupKey: '', sortKey: 'name', sortDir: 'asc', chartKind: 'hbar', chartX: 'Genre', chartAgg: 'sum', chartY: 'Pages' },
        { id: 'v7', name: 'Line', layout: 'chart', groupKey: '', sortKey: 'name', sortDir: 'asc', chartKind: 'line', chartX: 'Started', chartDateBucket: 'day' },
        { id: 'v8', name: 'Donut', layout: 'chart', groupKey: '', sortKey: 'name', sortDir: 'asc', chartKind: 'donut', chartX: 'Genre' }
      ]
    }, {
      id: 'b3', name: 'People', folder: '', tag: 'person', filters: [], columns: ['name', 'Books'], groupKey: '', aggregates: {}, sortKey: 'name', sortDir: 'asc', layout: 'table',
      rollups: [{ name: 'Books', direction: 'reverse', relationKey: 'author', targetKey: '', fn: 'count' }]
    }])]
  ])

  async list(): Promise<NoteFile[]> {
    return [...this.notes.keys()]
      .filter((p) => p.toLowerCase().endsWith('.md') && !p.startsWith('.verso/'))
      .map((path, i) => ({
        path,
        name: path.replace(/\.md$/i, '').split('/').pop()!,
        mtime: 1000 - i
      }))
  }

  imageUrl(src: string): string | null {
    if (isRemote(src)) return src.trim()
    return findAsset(['Assets/dune cover.svg'], src)
      ? "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='200' height='300'%3E%3Crect width='200' height='300' fill='%23c9853b'/%3E%3C/svg%3E"
      : null
  }

  async read(path: string): Promise<string> {
    return this.notes.get(path) ?? ''
  }

  async write(path: string, text: string): Promise<void> {
    this.notes.set(path, text)
  }
}

export function makeVaultFS(root: string): VaultFS {
  return Capacitor.isNativePlatform() ? new DeviceFS(root) : new ShimFS()
}

export const isNative = (): boolean => Capacitor.isNativePlatform()
