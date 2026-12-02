/**
 * Store integration tests: the per-path write queue (no lost updates when a
 * debounced flush races an immediate write) and the rename pipeline (link
 * rewriting in referrers and in the renamed note itself).
 *
 * The store touches `window.verso` and `localStorage` at module scope, so both
 * are stubbed BEFORE the store is imported (dynamic import in beforeAll).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import type { NoteFile, WriteResult } from '@shared/types'

type WriteLogEntry = { path: string; text: string; phase: 'start' | 'end' }

const writeLog: WriteLogEntry[] = []
let inFlight = 0
let maxInFlight = 0
let writeDelay = 0

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const verso = {
  writeNote: vi.fn(async (path: string, text: string): Promise<WriteResult> => {
    writeLog.push({ path, text, phase: 'start' })
    inFlight++
    maxInFlight = Math.max(maxInFlight, inFlight)
    if (writeDelay) await sleep(writeDelay)
    inFlight--
    writeLog.push({ path, text, phase: 'end' })
    return { ok: true }
  }),
  renameNote: vi.fn(
    async (_oldPath: string, newPath: string): Promise<NoteFile> => ({
      path: newPath,
      name: newPath.replace(/\.md$/i, '').split('/').pop() ?? newPath,
      mtime: 1
    })
  ),
  readNote: vi.fn(async (path: string) => (diskVault[path] === undefined ? null : { path, text: diskVault[path] })),
  readNotes: vi.fn(async (paths: string[]) => {
    readNotesCalls.push(paths.length)
    return paths.filter((p) => diskVault[p] !== undefined).map((p) => ({ path: p, text: diskVault[p] }))
  }),
  // Hydration reads through the parse cache. `parsed: null` is the cold-cache
  // case — identical to the old readNotes path, which is what these tests pin.
  readNotesCached: vi.fn(async (paths: string[]) => {
    readNotesCalls.push(paths.length)
    return paths
      .filter((p) => diskVault[p] !== undefined)
      .map((p) => ({ path: p, text: diskVault[p], parsed: null }))
  }),
  saveParseCache: vi.fn(async () => undefined),
  loadWorkspace: vi.fn(async (root: string) => ({
    root,
    files: Object.keys(diskVault).map((path) => ({
      path,
      name: path.replace(/\.md$/i, '').split('/').pop() ?? path,
      mtime: 1
    }))
  })),
  readCanvas: vi.fn(async (_path: string): Promise<unknown> => ({ nodes: [], edges: [] })),
  writeCanvas: vi.fn(async (_path: string, _data: unknown): Promise<WriteResult> => ({ ok: true })),
  readCustomCss: vi.fn(async () => null),
  readBases: vi.fn(async () => null),
  listCanvases: vi.fn(async () => [])
}

/** What the fake main process has on disk, for the streaming loader tests. */
let diskVault: Record<string, string> = {}
/** Batch sizes passed to readNotes, to prove hydration really is chunked. */
const readNotesCalls: number[] = []

const storage = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k)
})
vi.stubGlobal('window', { verso })

// Imported dynamically so the stubs above are in place first.
let useStore: (typeof import('./store'))['useStore']
let parseNote: (typeof import('./lib/parse'))['parseNote']
let VaultIndex: (typeof import('./lib/vault'))['VaultIndex']

beforeAll(async () => {
  useStore = (await import('./store')).useStore
  parseNote = (await import('./lib/parse')).parseNote
  VaultIndex = (await import('./lib/vault')).VaultIndex
})

/** Seed the store with an in-memory vault. */
function seed(texts: Record<string, string>): void {
  const files: NoteFile[] = Object.keys(texts).map((path) => ({
    path,
    name: path.replace(/\.md$/i, '').split('/').pop() ?? path,
    mtime: 1
  }))
  const parsed = Object.fromEntries(Object.entries(texts).map(([p, t]) => [p, parseNote(p, t)]))
  useStore.setState({
    files,
    texts: { ...texts },
    parsed,
    index: new VaultIndex(Object.values(parsed), texts),
    canvases: [],
    sidePanes: [],
    activePath: files[0]?.path ?? null,
    history: [],
    histIndex: -1,
    dirty: false,
    saveError: null
  })
}

beforeEach(() => {
  diskVault = {}
  readNotesCalls.length = 0
  writeLog.length = 0
  inFlight = 0
  maxInFlight = 0
  writeDelay = 0
  vi.clearAllMocks()
})

describe('per-path write queue', () => {
  it('serializes a debounced flush against an immediate property write', async () => {
    seed({ 'a.md': 'first' })
    writeDelay = 25 // make the buffered write slow enough to overlap
    const st = useStore.getState()

    st.editNote('a.md', 'edited body')
    const flush = st.saveActive() // starts the slow buffered write
    // Immediately race an immediate write to the same path (old code: could finish
    // first and be clobbered when the slow buffered write landed after it).
    const props = st.setNoteProperties('a.md', { pinned: true })
    await Promise.all([flush, props])

    const aWrites = writeLog.filter((w) => w.path === 'a.md')
    // Never two writes to the same path in flight at once…
    expect(maxInFlight).toBe(1)
    // …and the LAST write on disk is the newest content (with the property).
    const last = aWrites[aWrites.length - 1]
    expect(last.text).toContain('pinned: true')
    expect(last.text).toContain('edited body')
  })

  it('flushes different paths concurrently but each path in order', async () => {
    seed({ 'a.md': 'a', 'b.md': 'b' })
    const st = useStore.getState()
    st.editNote('a.md', 'a2')
    st.editNote('b.md', 'b2')
    await st.saveActive()
    const paths = writeLog.filter((w) => w.phase === 'end').map((w) => w.path)
    expect(paths.sort()).toEqual(['a.md', 'b.md'])
  })

  it('surfaces a failed write as saveError instead of swallowing it', async () => {
    seed({ 'a.md': 'a' })
    verso.writeNote.mockResolvedValueOnce({ ok: false, error: 'ENOSPC: disk full' })
    const st = useStore.getState()
    st.editNote('a.md', 'a2')
    await st.saveActive()
    expect(useStore.getState().saveError).toContain('a.md')
    expect(useStore.getState().saveError).toContain('ENOSPC')
    useStore.getState().dismissSaveError()
    expect(useStore.getState().saveError).toBeNull()
  })

  it('re-queues a failed write so the next flush retries it', async () => {
    seed({ 'a.md': 'a' })
    verso.writeNote.mockResolvedValueOnce({ ok: false, error: 'ENOSPC: disk full' })
    const st = useStore.getState()
    st.editNote('a.md', 'a2')
    await st.saveActive() // fails — the edit must go back into the buffer
    expect(useStore.getState().dirty).toBe(true)

    await st.saveActive() // retry succeeds (default mock returns ok)
    expect(verso.writeNote).toHaveBeenCalledTimes(2)
    // The failed attempt was a mockResolvedValueOnce (no log entry); the retry runs
    // the real mock and must carry the same text.
    const attempts = writeLog.filter((w) => w.path === 'a.md' && w.phase === 'end')
    expect(attempts.map((w) => w.text)).toEqual(['a2'])
    expect(useStore.getState().dirty).toBe(false)
  })
})

describe('renameNote', () => {
  it('rewrites referrers, skips code fences, and rewrites self-links', async () => {
    seed({
      'Old.md': 'I link to myself: [[Old]]',
      'Ref.md': 'See [[Old]] for details.\n\n```\nnot a real [[Old]] link\n```',
      'Other.md': 'No links here.'
    })
    await useStore.getState().renameNote('Old.md', 'New')

    const s = useStore.getState()
    expect(s.texts['Old.md']).toBeUndefined()
    // Referrer body rewritten, fenced occurrence untouched.
    expect(s.texts['Ref.md']).toContain('[[New]]')
    expect(s.texts['Ref.md']).toContain('not a real [[Old]] link')
    // The renamed note's own self-link follows the rename.
    expect(s.texts['New.md']).toBe('I link to myself: [[New]]')
    // Untouched notes are not rewritten to disk.
    const written = new Set(writeLog.map((w) => w.path))
    expect(written.has('Other.md')).toBe(false)
    expect(written.has('Ref.md')).toBe(true)
    expect(written.has('New.md')).toBe(true)
  })

  it('retargets canvas file cards pointing at the old path', async () => {
    seed({ 'Old.md': 'x' })
    useStore.setState({ canvases: [{ path: 'Board.canvas', name: 'Board', mtime: 1 }] })
    verso.readCanvas.mockResolvedValueOnce({
      nodes: [
        { id: 'n1', type: 'file', file: 'Old.md', x: 0, y: 0, width: 100, height: 80 },
        { id: 'n2', type: 'text', text: 'hi', x: 0, y: 0, width: 100, height: 80 }
      ],
      edges: []
    })
    await useStore.getState().renameNote('Old.md', 'New')
    expect(verso.writeCanvas).toHaveBeenCalledTimes(1)
    const doc = verso.writeCanvas.mock.calls[0][1] as { nodes: { file?: string }[] }
    expect(doc.nodes[0].file).toBe('New.md')
  })
})

describe('history', () => {
  it('records canvas-to-canvas navigation as separate steps', () => {
    seed({ 'a.md': 'a' })
    const st = useStore.getState()
    st.openCanvas('One.canvas')
    st.openCanvas('Two.canvas')
    const s = useStore.getState()
    expect(s.history.length).toBeGreaterThanOrEqual(2)
    st.goBack()
    expect(useStore.getState().activeCanvasPath).toBe('One.canvas')
  })
})

// ---------------------------------------------------------------------------
// Streaming vault hydration: the UI must be usable before the whole vault is read.
// ---------------------------------------------------------------------------

describe('streaming vault hydration', () => {
  /** Put `n` notes on the fake disk and point the store at that workspace. */
  const seedDisk = (n: number): string[] => {
    const paths: string[] = []
    for (let i = 0; i < n; i++) {
      const p = `n${String(i).padStart(4, '0')}.md`
      diskVault[p] = `note ${i} links [[n${String((i + 1) % n).padStart(4, '0')}]]`
      paths.push(p)
    }
    useStore.setState({ workspace: { root: '/vault', files: [] } })
    return paths
  }

  it('hydrates every note and lands with the vault complete', async () => {
    const paths = seedDisk(50)
    await useStore.getState().reloadVault()
    const st = useStore.getState()
    expect(Object.keys(st.texts).sort()).toEqual([...paths].sort())
    expect(Object.keys(st.parsed)).toHaveLength(50)
    expect(st.vaultLoading).toBe(false)
    expect(st.loadedCount).toBe(50)
    expect(st.totalCount).toBe(50)
  })

  it('reads the note being shown on its own, ahead of the batches', async () => {
    seedDisk(30)
    await useStore.getState().reloadVault()
    // The active note comes from a single readNote; the rest arrive via readNotes,
    // which must therefore never be asked for it.
    const active = useStore.getState().activePath!
    const asked = verso.readNotesCached.mock.calls.flatMap((c: unknown[]) => c[0] as string[])
    expect(asked).not.toContain(active)
    expect(asked).toHaveLength(29)
  })

  it('requests notes in bounded batches rather than one giant read', async () => {
    seedDisk(1000)
    await useStore.getState().reloadVault()
    expect(readNotesCalls.length).toBeGreaterThan(1)
    expect(Math.max(...readNotesCalls)).toBeLessThanOrEqual(400)
    expect(readNotesCalls.reduce((a, b) => a + b, 0)).toBe(999)
  })

  it('builds a complete link index once hydration finishes', async () => {
    seedDisk(20)
    await useStore.getState().reloadVault()
    // Every note links to the next, so every note has exactly one backlink.
    const idx = useStore.getState().index
    expect(idx.backlinkCount('n0005.md')).toBe(1)
    expect(idx.backlinkCount('n0000.md')).toBe(1)
  })

  it('never clobbers a note edited while the rest of the vault streams in', async () => {
    seedDisk(600)
    // Edit from INSIDE the first batch, so the write genuinely races hydration:
    // n0500 lives in the second batch and has not been read yet at this point.
    let edited = false
    verso.readNotesCached.mockImplementation(async (paths: string[]) => {
      if (!edited) {
        edited = true
        useStore.getState().editNote('n0500.md', 'typed while loading')
      }
      return paths
        .filter((p) => diskVault[p] !== undefined)
        .map((p) => ({ path: p, text: diskVault[p], parsed: null }))
    })
    await useStore.getState().reloadVault()
    expect(edited).toBe(true)
    expect(useStore.getState().texts['n0500.md']).toBe('typed while loading')
  })

  it('reports progress that ends at the total', async () => {
    seedDisk(120)
    const seen: number[] = []
    const unsub = useStore.subscribe((s) => seen.push(s.loadedCount))
    await useStore.getState().reloadVault()
    unsub()
    expect(seen.some((n) => n > 0 && n < 120)).toBe(true) // partial progress was published
    expect(useStore.getState().loadedCount).toBe(120)
  })
})

describe('task checkmark toggling', () => {
  it('updates texts and query index synchronously across rapid consecutive toggles without unticking prior items', async () => {
    const path = 'Weekly Review — 2026-11-29.md'
    const initial = [
      '---',
      'type: Review',
      'date: 2026-11-29',
      '---',
      '',
      '# Weekly Review — 2026-11-29',
      '',
      '- [ ] Clear inbox',
      '* [ ] Review calendar',
      '1. [ ] Plan priorities',
      '- [ ] Archive completed projects'
    ].join('\n')
    diskVault[path] = initial
    seed({ [path]: initial })
    writeDelay = 25

    // Fire three rapid toggles back-to-back without awaiting disk I/O between clicks,
    // checking that `index.runQuery` reflects each toggle on the exact same tick.
    const p1 = useStore.getState().toggleTask(path, 7)
    expect(
      useStore
        .getState()
        .index.runQuery('todo OR done')
        .blocks.map((b) => b.checked)
    ).toEqual([true, false, false, false])

    const p2 = useStore.getState().toggleTask(path, 8)
    expect(
      useStore
        .getState()
        .index.runQuery('todo OR done')
        .blocks.map((b) => b.checked)
    ).toEqual([true, true, false, false])

    const p3 = useStore.getState().toggleTask(path, 9)
    expect(
      useStore
        .getState()
        .index.runQuery('todo OR done')
        .blocks.map((b) => b.checked)
    ).toEqual([true, true, true, false])

    await Promise.all([p1, p2, p3])
    expect(useStore.getState().texts[path]).toContain('- [x] Clear inbox')
    expect(useStore.getState().texts[path]).toContain('* [x] Review calendar')
    expect(useStore.getState().texts[path]).toContain('1. [x] Plan priorities')
    expect(useStore.getState().texts[path]).toContain('- [ ] Archive completed projects')
  })

  it('never lets a stale watcher change event clobber checkboxes ticked while write/read is in flight', async () => {
    const path = 'Weekly Review — 2026-11-29.md'
    const t0 = '- [ ] One\n- [ ] Two\n- [ ] Three\n'
    diskVault[path] = t0
    seed({ [path]: t0 })
    writeDelay = 30

    // Tick item 1, and simulate a delayed watcher echo from write #1 reading stale
    // disk bytes right as the user ticks items 2 and 3.
    const w1 = useStore.getState().toggleTask(path, 0)
    diskVault[path] = '- [x] One\n- [ ] Two\n- [ ] Three\n'

    let resolveStaleRead!: (v: { path: string; text: string } | null) => void
    verso.readNote.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolveStaleRead = r
        })
    )

    // Suppose a watcher event fires between writes, then user ticks items 2 & 3
    // before `readNote` resolves with the old 1-item-ticked disk snapshot.
    await w1
    const echoPromise = useStore.getState().applyFileEvent({
      type: 'change',
      file: { path, name: 'Weekly Review — 2026-11-29', mtime: 2 }
    })
    const w2 = useStore.getState().toggleTask(path, 1)
    const w3 = useStore.getState().toggleTask(path, 2)
    resolveStaleRead({ path, text: '- [x] One\n- [ ] Two\n- [ ] Three\n' })

    await Promise.all([echoPromise, w2, w3])
    expect(useStore.getState().texts[path]).toBe('- [x] One\n- [x] Two\n- [x] Three\n')
  })
})
