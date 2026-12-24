# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A local-first notebook desktop app (Electron + React 19) that stores everything as plain
Markdown `.md` files on disk — a mesh of Obsidian (document editing, wikilinks, graph) and
Logseq (outliner, backlinks, journal). Features: a block outliner editor, `[[wikilinks]]`
with autocomplete, backlinks + unlinked references, a force-directed graph, Obsidian-style
"Bases" (database tables over frontmatter), tags, todos, a daily journal, templates, and a
PDF annotator.

**Naming note:** everything is **verso** — the preload bridge is `window.verso` (typed
`VersoApi`), the asset protocol is `verso://`, prefs live in `verso-prefs.json`. Two
one-time migrations rename persisted data from the project's pre-release codename (the
prefs-file rename in `main/index.ts`, the localStorage key rename at the top of
`store.ts`) — don't remove them, and don't reintroduce that codename anywhere.

## Commands

```bash
npm install
npm run dev        # launch the app with HMR (electron-vite dev)
npm run lint       # eslint (see eslint.config.js) — zero warnings tolerated
npm run typecheck  # tsc --noEmit on BOTH tsconfig.node.json and tsconfig.web.json
npm run build      # production bundle into out/
npm run build:mac   # build + electron-builder → dist/Verso-<ver>-arm64.dmg (Apple Silicon, ad-hoc signed)
npm run build:linux # build + electron-builder → Linux x64 AppImage
npm test            # vitest run — unit tests for the parsing/indexing libs
```

`npm run lint` runs ESLint (`eslint.config.js`) — deliberately narrow, since `tsc --strict`
already covers types; it exists mainly for `react-hooks/exhaustive-deps`, which matters here
because the store mutates `texts` in place and hands components long-lived refs, so stale
closures are the likeliest bug. CI runs lint → typecheck → test → build, and lint is
`--max-warnings 0`: an `eslint-disable` comment must come with a reason. `npm test` runs
Vitest over the pure parsing/indexing libs (`src/**/*.test.ts`). Run all three after changes.
TypeScript is `strict`. When opening the app, point it at `sample-vault/` (an interlinked set
of demo notes) to exercise the features.

## Architecture

Three Electron contexts, wired by electron-vite (`electron.vite.config.ts`). The renderer
**never touches the filesystem** — all I/O crosses the preload bridge.

```
renderer (React)  ──window.verso──▶  preload (contextBridge)  ──ipcRenderer.invoke──▶  main
   src/renderer/                          src/preload/index.ts                    src/main/{index,workspace}.ts
```

- **`src/shared/types.ts`** — the contract between processes. `VersoApi` is the full IPC
  surface; `NoteFile` / `NoteContent` / `ParsedNote` / `LinkRef` are the core data shapes.
  Edit this first when adding an IPC method, then preload, then a `main` `ipcMain.handle`.
- **`src/shared/media.ts`** — the single list of media extensions, imported by both
  processes (`MEDIA_EXT_SET` for main's watcher/protocol, `FILE_LINK_RE` for the renderer's
  "this link is an asset, not a phantom note" filter). Add a format here and nowhere else.
- **`src/main/index.ts`** — window creation, IPC handlers, CSP (permissive in dev, strict in
  prod), and the `verso://` custom protocol that serves workspace assets (images/PDFs) to
  the renderer. Remembers the last workspace in `userData/verso-prefs.json`.
- **`src/main/workspace.ts`** — all disk access, scoped to the chosen workspace root.
  Also owns the **persistent parse cache** (`userData/parse-cache/<hash>.json`): the renderer
  hands back what it parsed, keyed by (mtime, size) + app version, and `readNotesCached`
  returns it next launch so only CHANGED files are re-parsed. It is only ever an
  optimisation — every miss behaves exactly like `readNotes`. Disabled in dev
  (`ELECTRON_RENDERER_URL` set), because editing `parse.ts` would otherwise leave a stale cache. All
  writes are atomic (`atomicWrite`: temp file + rename) and return a `WriteResult`
  (`{ok} | {ok:false,error}`) so the renderer can surface failures. A chokidar watcher
  forwards `add`/`change`/`unlink`/`rename` (paired unlink+add) as `file-event` IPC pushes —
  for notes, `.canvas` files, assets, `.verso/bases.json`, and `.verso/custom.css`; the app's
  own writes are echo-suppressed for 2.5s. Ignores `.git`, `node_modules`, `.obsidian`,
  `.octarine`, `.trash`, dot-dirs, and `.verso` (except the two watched files). Also hosts
  the bases file I/O (`readBases`/`writeBases` → `<root>/.verso/bases.json`) and
  `readCustomCss` (`<root>/.verso/custom.css`).

### Renderer state — `src/renderer/src/store.ts` (Zustand)

This single store is the heart of the app; read it before changing renderer behavior. It
holds three parallel maps keyed by note path — `texts` (raw markdown), `parsed`
(`ParsedNote`), and `index` (a `VaultIndex`) — plus navigation/view state.

Key invariants and patterns:
- **The vault hydrates in the background.** Opening a workspace reads ONLY the note about
  to be shown, then paints — the file tree comes from `ws.files` (stat'd by the main
  process), so the vault is navigable immediately. `hydrateVault` then streams the rest in
  `HYDRATE_CHUNK`-sized `readNotes` batches, mutating `texts`/`parsed` in place (spreading a
  growing map per batch is quadratic), and builds the index once at the end. Consequences:
  `vaultLoading` is true meanwhile and vault-WIDE derivations (search, backlinks, graph,
  queries) are incomplete until it clears — the sidebar says so; opening a note that hasn't
  streamed in yet must go through `ensureLoaded`, or it renders blank; and a hydration pass
  captures `loadGen` and aborts if the vault is switched under it.
- **Two debounces.** Edits update `texts`/`parsed` synchronously but (a) flush to disk via
  per-path buffered writes after 600ms (`pending` map → `flushAll`), and (b) rebuild the
  `VaultIndex` after 200ms (incrementally via `withContentChanges` when it can). So
  backlinks/queries/graph are *eventually consistent* with the editor; don't assume the
  index reflects the latest keystroke.
- **`texts` is mutated IN PLACE** on the typing hot path (the map identity never changes),
  so `useStore((s) => s.texts)` is a bug — the selector never fires. Subscribe to
  `textsTick` (or a per-path `s.texts[path]`, which does change) and read the map through
  `useStore.getState()`. Likewise `parsedChanges` reports which paths were re-derived, so
  consumers can react to *foreign* edits without diffing the whole `parsed` map.
- **All disk writes go through `queueWrite`** — a per-path promise chain, so a debounced
  flush and an immediate write (properties, task toggle) can never land out of order. A
  failed write sets `saveError`, shown as a toast by App.tsx. Never call
  `window.verso.writeNote` directly from the store.
- **Watcher vs. local edits.** `applyFileEvent` skips `change` events for paths with pending
  unsaved buffers (`isPending`) to avoid clobbering the editor. Async file events read first,
  then merge onto fresh state via functional `set` updates so bursts don't overwrite.
- **Frontmatter is preserved separately from the body.** `setNoteBody` keeps frontmatter,
  `editNote` replaces full text. Use `setNoteProperties` (writes immediately, bypassing the
  buffer) for frontmatter; `_order`, `pinned`, `_types` (per-property type overrides), and
  `_tableWidths` (per-table column widths, keyed by the table block's ordinal) are app-managed
  `_`-prefixed frontmatter keys. `toggleTask` also writes through immediately so a
  checkbox toggle survives an instant quit (and App.tsx flushes pending writes on window hide/close).
- **Per-vault data lives in the vault, not localStorage.** Bases are stored in
  `<root>/.verso/bases.json` (loaded in `bootstrap`/`openWorkspace`, saved by `setBases`), with
  a one-time migration from the old `verso-bases` localStorage key. Don't reintroduce
  localStorage for vault data — it splits between the dev (`localhost`) and packaged (`file://`) origins.
- **Daily notes are created on first EDIT, not first view.** `ensureDailyNote` writes the file
  and is for DELIBERATE acts (clicking a date, ⌘D, quick capture); the journal feed calls
  `primeDailyNote`, which puts the template text in `texts` only — no `parsed` entry, so an
  unwritten day never reaches the index, search or the graph, and the first keystroke is
  what hits disk. Creating on view is how a second device minted a blank template over a day
  the first device had already filled in, which whole-file sync then surfaced as a conflict.
  Relatedly, `queueWrite` registers a written path in `files` if it wasn't there: `writeNote`
  echo-suppresses its own watcher event, so a write to an unseen path would otherwise create a
  note that never appears in the tree.
- Navigation is panes, not tabs: a main pane (with back/forward `history`, capped at 200
  steps) plus any number of right-hand splits (`sidePanes: SidePane[]` — cmd-clicked notes /
  open PDFs; `closeSidePane(i?)` closes one, `promoteSidePane(i)` moves a note split into
  the main pane — via `openNote`, so whatever the main pane was showing is one Back away
  rather than being swapped into the split, which a base/journal/graph view couldn't be).
  `view` switches the main pane between the
  editor and the graph/bases/journal/todos/assets/tags screens. A note split
  renders its OWN Properties section (`App.tsx`'s `SideNote`): the right panel is
  hidden whenever a split is open, so a note opened beside a base — where its
  frontmatter matters most — otherwise had nowhere to show or edit it.
- Moving a note is `renameNote` with a new directory (`moveToFolder`), reachable by dragging
  onto a sidebar folder OR via `components/FolderPicker.tsx` (sidebar right-click "Move to
  folder…" / the palette) — dragging alone doesn't scale past a treeful of folders. The
  rename rewrites every referrer, so it sweeps the whole vault: keep that sweep cheap (see
  `links.ts`'s `makeResolver`, and `rewriteLinks`' no-`[[` early exit) and keep the writes
  parallel — `queueWrite` already chains per path, so awaiting them one at a time only adds
  round trips.
- `components/Backlinks.tsx` groups references by source note, each group collapsible, with a
  **Collapse all / Expand all** button and an auto-collapse above `AUTO_COLLAPSE_GROUPS` (10) —
  a note with no body of its own can still carry hundreds (one real note has 300), and
  expanded-with-context they bury the note they belong to. The threshold was measured against
  the real vault (median 2 groups, p90 3, p95 5, p98 11), so it catches ~1% of notes.
  A group's open state is DERIVED from that count, not stored, with an `overrides` map for
  what the reader actually clicked: seeding a collapsed set instead would paint the note at
  full height for one frame before folding it up. Each section decides independently, so
  opening the unlinked list can't fold up the linked groups you were reading.
- Right panel: every block is a `RightSection` (`components/RightSection.tsx`) whose
  open/closed state persists in localStorage. It has to persist — the panels are keyed by
  note path and remount on every navigation, so component state alone forgot the choice
  the moment you opened another note.
- Spellcheck: `lib/spell.ts` caches per word and batches over IPC to the main-process
  nspell. `setVaultWords` feeds it every note name, alias and tag on each index rebuild —
  a personal vault is full of proper nouns no dictionary carries, and the user already
  declared them words by naming notes after them. `spellable` also drops acronyms and
  camelCase identifiers. A right-click on a misspelled word always beats the row-colour
  palette, in both the rendered and editing paths.
- **`lib/keymap.ts`** is the one table of app shortcuts; Help renders its key sections from
  it and `keymap.test.ts` fails the build if a chord is bound to two different actions in a
  scope. Add a binding there as well as in the handler.
- Chrome: `sidebarWidth` / `rightbarWidth` (drag a panel's inner edge —
  `components/ResizeHandle.tsx`; clamped on READ as well as write, so a stale width can't
  strand a handle off-screen) persist in localStorage and reach the layout as the
  `--sidebar-w` / `--rightbar-w` CSS variables, so a drag repaints one custom property instead
  of re-rendering the tree. `zen` (⌘⌥\, the third of ⌘\ / ⌘⇧\ / ⌘⌥\) hides every panel, the
  top bar and the format bar; it is session-only ON PURPOSE — booting into a chromeless
  window just looks broken. `addTaskToToday` is ⌘⇧T quick capture
  (`components/QuickTask.tsx`), writing through to disk immediately rather than via the 600ms
  debounce, since capture is used mid-thought and abandoned.
- Appearance: `theme` (`ThemeName`: dark / paper / light) + `accent` (see `ACCENTS`) live in
  localStorage; so do `editorFont` (`EDITOR_FONTS` — named SYSTEM faces, each with a real
  fallback chain, since Verso never fetches a font; the `serif` KEY is load-bearing, it's what
  `applyTheme` picks for paper and what existing prefs persist under) and `readingWidth`
  (`READING_WIDTHS` → the `--doc-width` variable). One variable feeds every centred writing
  column — `.doc`, `.journal-doc`, `.backlinks` — which used to disagree at 836/800/760px;
  keep them on it so a note and its backlinks stay flush.
   `customCss` mirrors the vault's `.verso/custom.css` and is injected/hot-reloaded
  by App.tsx. **Paper is a LIGHT theme** (warm cream, `html[data-theme='paper']` in
  `styles/panels.css`) — anything that branches on lightness must test `theme === 'dark'`, not
  `theme === 'light'`, or paper silently gets the dark treatment (see App.tsx's accent effect
  and the `:is([data-theme='light'], [data-theme='paper'])` hljs overrides).

### Editor — custom, NOT CodeMirror

The README mentions CodeMirror, but the editor is now a bespoke block outliner. (There is no
`codemirror` dependency.)
- **`components/BlockEditor.tsx`** — the outliner: `<textarea>`-per-block editing, indent/outdent,
  folding, drag-reorder, block multi-select, word-level undo, `[[`-autocomplete, a floating
  formatting toolbar (`.fmt-bar` in a zero-height sticky `.fmt-dock`, shown only while a block
  is being edited, so it never shifts the text; `applyInline` toggles
  inline markers — also ⌘B/⌘I/⌘E — and `setBlockKind` toggles heading/bullet/todo), and a `/`
  command menu (`SLASH_COMMANDS`: Insert template, headings, todo, bullet, table, query, base).
  Renders `{{query …}}`/`{{base …}}` blocks as embeds, `---` as `<hr>`, and a trailing
  click-to-write tail. `/template` (and the sidebar right-click "Apply template") merge a
  template's frontmatter + body into the CURRENT note via `applyTemplateToNote`/`insertTemplate`.
- **`components/MindMapView.tsx`** + **`lib/mindmap.ts`** — any note as an EDITABLE mind map
  (⌘⇧M, `mapNotes` in the store, session-only). A view, never a format: `buildMap` derives a
  tree from the same flat `Block[]`, each edit returns new blocks, and they go out through
  `setNoteBody`. Exactly one of outline/map is mounted per note, and `toggleMap` runs the
  flushers BEFORE switching, because the incoming view reads the note while it mounts. Under a
  heading, list items must precede sub-headings, so `moveNode` picks the nearest position that
  re-parents nobody else; `mindmap.test.ts` tries every possible drag to hold it to that.
  Paragraphs/tables/code are a node's `body` (the ≡ marker), never branches. A just-added node
  is a draft and isn't written until it has text. Sizes are measured from the DOM, so layout is
  two-pass; `assignSides` remembers each branch's side so typing never makes one jump across.
- **`components/BlockRow.tsx`** — one memoized outliner row; indent guides are one
  background-IMAGE gradient per row (never the `background` shorthand — the selected fill is a
  background-COLOUR from CSS and the shorthand would clear the guides), so a deep outline costs
  no extra DOM; a keystroke re-renders only the edited block. Rows read the latest editor closures through a `RowApi` ref and re-render on
  scalar prop changes plus a `dataTick` that bumps when parsed/files/index/spellcheck change.
  If you add a field to `Block`, the row's shallow compare picks it up automatically.
  Non-editing rows carry `.bl-cv` (`content-visibility: auto`) so the browser skips layout
  and paint for offscreen rows while keeping them in the DOM — which drag-reorder, the
  find-scroll, and PDF export all depend on. Never put it on the editing row: the paint
  containment it brings would clip the `[[`/`/` autocomplete popup.
- **`components/SpellLayer.tsx`** — the spelling underlines behind the block being
  EDITED. The rendered row gets its squiggles from `renderInline`, but a focused block is
  a plain `<textarea>` with no spans to mark, which is exactly when you're fixing a typo.
  The layer mirrors the field's text with identical metrics and paints it fully
  TRANSPARENT — only `text-decoration` shows (decoration colour is independent of text
  colour), so drift misplaces a squiggle instead of ghosting the text. That's also the
  hit-test surface: right-click in a textarea has no element to target, so
  `spellSpanAt` measures the layer's `.spell-hit` rects to find the word under the
  pointer. Keep `.spell-layer`'s font/padding/line-height identical to `.ol-input`.
- **`components/useBlockDrag.ts`** / **`useFindReplace.ts`** — drag-reorder and in-note
  find & replace, extracted from the editor. `useBlockDrag` reads only refs, which is why
  its document listeners subscribe once instead of re-binding per keystroke; keep it that way.
- **`components/caret.ts`** — `CaretPos` / `PendingCaret`: where to put the caret once the
  next textarea mounts (it can't be placed at the call site — the element doesn't exist yet).
- **`lib/blocks.ts`** — block model: parse/serialize markdown ↔ `Block[]`, indentation,
  shortcut detection, visible/foldable logic. The editor's data layer. Round-trips preserve
  `^block-anchor` markers (`Block.anchor`) and ordered-list numbering (`Block.ordinal`).
  Consecutive `>` lines fold into ONE `quote` block with the markers stripped (a bare `>` is a
  blank line inside it), so a callout's whole body is a single block.
  Row highlights were REMOVED (Eds: the right-click palette was in the way of spellcheck).
  `COLOR_RE` survives as a one-line strip so a `%%color:green%%` written by an older build
  never shows as literal text; it is not written back, so the residue clears as notes are
  edited. Right-clicking a row is now only ever a request to fix the typo under the pointer.
- **`components/MermaidBlock.tsx`** + **`lib/mermaid.ts`** — a ```` ```mermaid ```` fence
  renders as a diagram instead of code (dispatched from `renderRich`'s `code` branch on
  `Block.lang`). `renderMermaid` is the ONE seam to the engine: it lazy-imports `mermaid`,
  maps the app's CSS variables onto mermaid's `base` theme, and returns an SVG string — swap
  the renderer there and nothing else moves. Parse errors surface as the source plus the
  message; the row's own `.bl-code` frame supplies the chrome, so the block adds none.
- **`components/Callout.tsx`** + **`lib/callouts.ts`** — a `quote` block whose first line is
  `[!kind] Title` renders as an Obsidian-style callout. **Nothing about a callout is stored on
  the `Block`** — `parseCallout` derives it from the quote's text on every render, which is why
  it round-trips to disk as the plain Markdown blockquote it already is. Add a kind to
  `CALLOUTS` plus one `--callout` line in `styles/editor.css` and it works everywhere quotes
  render. Fold state is component-local: the `-` marker sets only the STARTING state, so
  collapsing a callout never rewrites the note.
- **`components/Math.tsx`** + **`lib/math.ts`** — `$…$` inline and `$$…$$` display LaTeX via
  KaTeX, lazy-imported behind `renderMath` (same one-seam shape as `mermaid.ts`); the
  stylesheet is imported *inside* the lazy module so the CSS and its ~60 web-font files land
  in that chunk rather than at app start. **KaTeX is a direct dependency on purpose** even
  though mermaid also pulls it in — a mermaid minor could drop or bump it and break math for
  reasons nothing in `math.ts` would explain. `MATH_INLINE_SRC` is the `$…$` delimiter rule as
  a regex *source fragment*, spliced into `InlineMarkdown`'s alternation and unit-tested in
  `math.test.ts`; its guards are what keep "it costs $5 and $10" from rendering as math.
  Display math is matched in `renderRich` off paragraph text (like `---` → `<hr>`) rather than
  being a `BlockType`, so it stays plain text on disk.
- **`components/NoteEmbed.tsx`** + **`NotePreview.tsx`** — `![[Note]]` alone on a line
  renders that note inline, read-only, via the same `renderNote` the ⌘-hover preview uses.
  Note-level only: block references stay removed. Recursion is guarded by an `EmbedChain`
  context seeded with the HOST note (`host` prop), which is what stops `![[Self]]`; nesting
  works because `renderNote` takes a `renderEmbed` callback (the hover preview doesn't pass one).
- **`components/InlineMarkdown.tsx`** (`renderInline`) — renders inline markdown (bold,
  links, tags) for non-focused blocks, backlinks, todos, and previews. Pass `noPreview` to
  suppress the ⌘-hover link preview (used inside the preview popup to avoid recursion).
  `MD_RE` is one big alternation and **group numbers are positional** — append new syntax at
  the END so existing `m[n]` branches don't shift. Order is also precedence: `` `code` ``
  sits before math, so `` `$x$` `` stays literal.

### Parsing & indexing — `src/renderer/src/lib/`

- **`parse.ts`** (`parseNote`) — turns raw text into a `ParsedNote` (frontmatter, links,
  tags, excerpt), code-aware so `[[ ]]`/`#` inside code blocks are ignored.
- **`vault.ts`** (`VaultIndex`) — built from all parsed notes; computes backlinks, unlinked
  references, and graph data (`GraphNode`/`GraphLink`, including phantom/unresolved notes).
  Unlinked references are found with a WORD INDEX (names bucketed by their leading
  `\w+` run, longest first), not one alternation of every note name — that regex grew
  with the vault and cost 10.5s at 41k notes. The line is lowercased ONCE per line, not
  per word: folding per word, and a (initial, length) bitmask prefilter, were both tried
  and measured slower. Names not starting with a word char keep a small fallback regex.
  **`withContentChanges` is not a snapshot API**: the handle it returns aliases the
  receiver's derived maps (that's what makes the patch O(edited notes)), so the old handle is
  *superseded*, not preserved. Never hold an index across a rebuild expecting frozen data;
  compare `version` if you need to tell generations apart. Unlinked references are scanned
  per SOURCE note with one combined name-alternation regex and cached by source, so an edit
  re-scans only the note you typed in. `{{query}}` blocks are scanned **lazily** (`blocksFor`)
  — they're needed only by queries, so scanning every note up front made every user pay a
  second full pass over the vault at startup.
- **`links.ts`** — wikilink resolution (`resolveTarget`, `pathForNewNote`), path helpers
  (`basename`/`dirname`/`stripMd`), and `rewriteLinks` used when renaming notes (code-aware:
  skips fenced/inline code via `md.ts`'s shared `codeRanges`). `resolvePage` scans `allPaths`
  per call, which suits the UI's one-off "is this link resolved?" checks; a rename is the
  opposite shape (every note, every link, one unchanging path set) so it passes a prebuilt
  **`makeResolver`** instead — the linear scan there cost 2.4s to move one note in a 4k-note
  vault, now ~20ms. The two MUST resolve identically; `links.test.ts` asserts it, and
  `VaultIndex.resolve` is a third implementation of the same rules plus aliases.
- **`frontmatter.ts`** — YAML frontmatter get/parse/replace, built on the `yaml` package's
  Document API so edits preserve comments, key order, and formatting of untouched keys.
- **`query.ts`** — the `{{query ...}}` query language, rendered by `QueryView`. Grammar
  v4 (documented in the file header): AND within a group, uppercase `OR` between groups,
  `-` negation, hierarchical `#tag` (matches `#tag/sub`), `before:`/`after:` dates,
  `prop:key[=value]`, todo/done, `[[Page]]`, words — plus **directives** that shape rather
  than filter: `sort:key` (`-` prefix reverses; missing values always sink), `limit:N`
  (after sorting), `group:key` (after limiting, first-appearance order),
  `as:list|table|gallery`, `scope:blocks|notes` and `cols:a,b,c`.
  **`scope:notes` makes each row a NOTE**, matched by `matchNote` against the note's own
  tags/links/props rather than by any of its blocks matching — a note whose content is
  entirely frontmatter has no blocks at all, and those are exactly the notes such a query is
  looking for. `sort:` is the one directive where an unknown key is NOT degraded to a word
  term: it's read as a property name, so `sort:-Year` orders by frontmatter (degrading it
  made the query silently search for the literal text "sort:-year").
  `runQuery` returns the shaped `QueryResult` — `blocks` XOR `notes`.
  **`follow:field`** is the one directive that SELECTS rather than shapes: it replaces the
  vault-wide candidate set with the notes reached by walking a frontmatter LINK property out
  from the note holding the query (`runQuery(raw, host)`). `-` reverses the walk, `*` takes the
  transitive closure, and several chain left to right. Reverse hops read `backlinks`, which is
  already keyed by target and carries each link's `prop` — which is why `follow:-parent`
  ("my children") costs a map lookup and needs no inverse property written to disk. That is
  the whole point: it is the read-time replacement for the bidirectional fields Eds had
  removed. The host is never in its own results and each note is visited once, so cycles
  terminate. Because it selects, it alone makes `spec.empty` false, and `matchBlock`/
  `matchNote` treat "no atom groups" as "everything in the set passes".
- **`isStructuredQuery`** is the switch behind ONE search box: plain words go to
  `search.ts` (fuzzy name + full text), anything using query syntax goes to the query
  engine (the sidebar appends `scope:notes` unless the text names a scope). Bare
  `todo`/`done` deliberately don't count as syntax — they're ordinary words people search for.
- **`components/QueryBuilder.tsx`** — the visual builder behind `/query` and the `⚙ edit`
  button on a rendered query. It COMPOSES the query string and re-seeds itself from one
  (`condsFrom`); the text stays the source of truth and remains hand-editable, so nothing the
  builder can't model is lost — an `OR` query simply opens in text mode rather than being
  silently flattened on save.
- **`md.ts`'s `embedRanges`** — the spans of `{{query}}`/`{{base}}` blocks, skipped by
  `parseNote` alongside code. Their `#tags` and `[[links]]` are search *criteria*, not
  content: counting them made every query match the very note that contained it.
- **`compile.ts`** — Compile mode: DFS-stitches a hub note + its wikilinked notes (reading
  order, cycle-safe, depth/count caps) into one linear document — headings demoted per depth,
  `^anchors` stripped, links optionally flattened. Rendered by `CompileView` (the `compile`
  modal, opened from the page ⋯ menu / palette on the active note).

- **`bases.ts`** — Base type + filtering helpers (no storage; persistence is the vault file
  above). Layouts: table / gallery / board / calendar (`dateKey`, else the first date-valued
  property). **Views:** `views[]` + `activeView` exist only once a second view is added; the
  base's top-level `layout`/`groupKey`/`sortKey`/`sortDir`/`dateKey` always MIRROR the active
  view, so every reader (embeds included) just reads the top level. Writes must go through
  `patchBase` (routes view keys into the active view too) — a plain `{...b, ...p}` merge
  would let the two drift. Filters and columns are base-wide on purpose: a Board and a
  Calendar of one base must agree on what's in it.
  **`components/BaseView.tsx`** is the shared renderer used by the Bases page (`BasesView`),
  a typed tag's page (`TagsView`) — both interactive (`onPatch`), which adds the `ViewBar`
  (tabs, layout, group/date field) and ＋ New (`createNoteWith`: an Untitled note in the
  base's folder + tag, plus the clicked column/day's value) — and inline
  `{{base <name> [limit:N] [layout:…]}}` embeds (`BaseEmbed`, read-only). Templates are derived live from the `Templates/` folder
  (`templatesFromFiles`) — there is no `listTemplates` IPC.
- **`propColors.ts` + `propSchema.ts`** — coloured Select properties. A Select's options live
  in the hidden `_options` frontmatter map and their colours in the parallel `_colors` one;
  the nine colour names are TOKENS, mapped to `--oc-*` variables per theme in
  `styles/panels.css`, never CSS colours. **A property defined ANYWHERE in the vault is
  defined EVERYWHERE** (`vaultPropSchemas`): one note carries the option list and every note
  with that property inherits the dropdown, so a `Sleep` on a thousand daily notes isn't a
  thousand copies of its vocabulary. Keyed off `_options` alone, never `_types` — propagating
  a bare type would let one note calling its `Status` a Date retype every other note's.
  Editing options from an inheriting note writes back to the DEFINING note (`optionsHome`),
  which is what stops copies drifting. `components/SelectChip.tsx` is the one dropdown widget
  (not a native `<select>`: macOS ignores per-`<option>` colours).

### Typed tags ("supertags") — `src/renderer/src/lib/supertags.ts`

Tana-style typed tags. **There is ONE user-facing concept: a tag.** A tag with a schema is
backed by a note under `Tags/` whose frontmatter declares `fields:` (types:
text/number/date/checkbox/list/link/select) and optional `extends:` parents; a tag with no
schema is backed by nothing at all. The code still calls the backed kind a *supertag* (the
type, the store actions, this file) — that's an implementation word, deliberately **not** in
the UI, which says "tag" and "Schema" throughout.

- **The definition note is created lazily**, on the first field added from a tag's page
  (`TagsView`'s `SchemaEditor` → `createSupertag` → `setSupertagFields`; `createSupertag`
  returns the def path for exactly this). This is load-bearing: minting a file per `#tag`
  would put a stub in the file tree, the graph and search for every casual `#idea`.
  `SchemaEditor` therefore renders for EVERY active tag, with `st` undefined until promotion.
- **The Tags page lists tags from two sources** — tags used by notes, and definition notes
  (which do *not* tag themselves). Merging both is what makes a schema'd-but-unused tag
  visible; forgetting it is a bug that has bitten once already. Typed tags sort first and
  carry the `▤` badge.
- `fields:`/`extends:` are schema, not user data: `isSupertagSchemaKey` hides them from the
  Properties panel on `Tags/` notes only (an ordinary note may have a `fields` property, and
  a nested map rendered as a generic row shows up as `[object Object]`).

Any note carrying the tag (frontmatter `tags:`) is an **entity** exposing those fields.
Authoring: typing `[[name]] #<tag> ` in the editor auto-creates/links an entity note, applies
the tag, and rewrites the line to `[[name]]` (the `#tag` is consumed) — handled in
`BlockEditor`'s `onChange`. A linked entity renders as a chip with a type badge
(`InlineMarkdown` `cm-entity`); clicking expands `EntityCard` (edits write to the entity's
frontmatter via the shared, exported `ValueEditor` in `PropertiesPanel`). A typed tag's page
renders its instances as a full interactive **`BaseView`** (columns = resolved fields, typed by
the schema via `fieldDefs` rather than inferred from values); its layout/grouping/views
persist in the definition note's hidden `_view` frontmatter (`setSupertagView`) — `id`,
`tag`, `columns` and `filters` are derived, never stored. The schema editor's **Inherits
from** picker writes `extends:` (`setSupertagExtends`), refusing parents that would make a
cycle. **Instance templates:** the definition note's BODY (minus a leading `# TagName`) is
copied into new instances — ＋ New, `ensureEntity`, and `applySupertag` on an EMPTY note only
(tagging must never rewrite text). Own body first, else the nearest ancestor's
(`templateChain`). Store surface: `applySupertag` / `ensureEntity` / `createSupertag` /
`setSupertagFields` / `setSupertagExtends` / `setSupertagView`.

### Cross-component buses

`lib/notebus.ts`, `lib/pdfbus.ts` and `lib/formatbus.ts` are small pub/sub channels used where
the store isn't the right owner — e.g. the PDF pane pushing a block into the live note editor, or scrolling a
PDF to a highlight. The block editor owns its own block state, so inserts go through the bus
rather than the store. `formatbus` carries the same idea to the toolbar: the journal stacks a
`BlockEditor` per day, so `components/FormatBar` is lifted to the top of that page and the
focused editor publishes its `applyInline`/`setBlockKind` closures for it to drive. The slot is
released on blur only by the editor that still owns it (`owner` symbol) — clicking straight
from one day into another publishes the new editor before the old one's cleanup runs. A normal
note passes `toolbar="always"` and renders its own bound bar instead.

## Gotchas

- **pdfjs-dist is pinned to v4** (`^4.10.38`); v5 dropped APIs this code relies on. The PDF
  worker and the lib are lazy-loaded (`App.tsx`) because they're large.
- Adding an IPC call means touching four files in order: `shared/types.ts` (`VersoApi`) →
  `preload/index.ts` → `main/index.ts` (`registerIpc`) → `main/workspace.ts`.
- Icons are `lucide-react`, sized and stroked globally by `svg.lucide` in `styles/base.css` —
  don't pass size props per call site, and don't put an icon component in `BlockRow` (one SVG
  per row of a long outline; the fold chevron is CSS for that reason).
- Import aliases: `@/*` → `src/renderer/src/*`, `@shared/*` → `src/shared/*`.
- Design tokens (`styles/base.css`): the dark ground is WARM (hue ~35°) — a cool grey
  anywhere in the set gives the whole palette away. `--border`/`--border-strong` are a
  `color-mix` TINT OF `--text`, not their own greys, so a hairline belongs to whatever
  surface it's on, and `--fill`/`--fill-strong` are the same idea for backgrounds — controls
  get a soft tint instead of an outline; `--sel-bg` is a low-opacity accent tint (a selected row gets a tint plus
  a 2px spine, never a solid accent block). Radii come from `--radius-sm/--radius/--radius-lg`.
  Note that `getComputedStyle` returns `--border` as the literal `color-mix(…)` string —
  the graph canvases pass it straight to canvas, which parses it fine.
- `styles.css` is just an ordered list of `@import`s from `styles/` (Vite inlines them).
  **The order is load-bearing** — later files, notably the light-theme overrides, depend on
  following earlier ones. Move a rule between files only if it keeps its relative position.
- Assets referenced in notes must be served through `verso://` (handled in `main/index.ts`);
  the renderer can't read files by path. New images are saved into the workspace `assets/` folder.
