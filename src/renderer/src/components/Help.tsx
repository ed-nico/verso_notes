import { useEffect, useMemo, useRef, useState } from 'react'
import { KEYMAP } from '../lib/keymap'

interface Row {
  /** Key combo or syntax (rendered as a chip). */
  k: string
  /** What it does. */
  d: string
}
interface Section {
  title: string
  /** One line on what this area is FOR — the reference rows assume you know. */
  note?: string
  rows: Row[]
}

/**
 * Help is a reference AND the app's only onboarding, so it opens with "Start
 * here" — the handful of moves that make the rest legible — before the
 * per-area detail. The filter box exists because the full list is ~120 rows:
 * without it, breadth reads as clutter rather than depth.
 */
/** The shortcut reference is GENERATED from lib/keymap, so the sheet can't drift
 *  from what's actually bound (and the keymap test catches a chord bound twice). */
const KEY_SECTIONS: Section[] = (['Navigate', 'Panels', 'Notes', 'Capture', 'Editing'] as const)
  .map((group) => ({
    title: `Keys — ${group.toLowerCase()}`,
    rows: KEYMAP.filter((b) => b.group === group).map((b) => ({ k: b.keys, d: b.label }))
  }))
  .filter((sec) => sec.rows.length > 0)

const SECTIONS: Section[] = [
  {
    title: 'Start here',
    note: 'Six moves that explain the rest of the app.',
    rows: [
      { k: '⌘D', d: 'Today’s page. The daily note is the front door — capture first, file later. Works even mid-sentence.' },
      { k: '⌘K', d: 'Go anywhere: any note by name or full text, plus every command. If you learn one shortcut, learn this.' },
      { k: 'just write', d: 'There’s no Save. Every keystroke lands in a plain .md file on disk within a second.' },
      { k: '[[', d: 'Link to another note as you type — it doesn’t need to exist yet. Links are how the vault holds together.' },
      { k: '#tag', d: 'Tag anything. Later, a tag can grow fields and become a mini-database (Tags page → Schema).' },
      { k: '/', d: 'On an empty line, the slash menu lists everything you can insert: table, quote, callout, math, diagram, query, template.' }
    ]
  },
  {
    title: 'The main screens',
    note: 'Left sidebar. Everything else is a note.',
    rows: [
      { k: '☼ Journal', d: 'One page per day, newest first, scrolling back forever. Todos due that day surface here automatically.' },
      { k: '✓ Todos', d: 'Every - [ ] in the vault, rolled up as Overdue / Today / Upcoming. Tick it anywhere, it updates everywhere.' },
      { k: '# Tags', d: 'Every tag with counts. Give a tag fields and it becomes a typed tag whose notes form a base — table, board, gallery or calendar.' },
      { k: '▤ Bases', d: 'Saved table / board / gallery / calendar views over your notes’ frontmatter — a spreadsheet layer on top of the same Markdown.' },
      { k: '◉ Graph', d: 'The whole vault as a force-directed map. Useful for spotting clusters and orphans, not for daily work.' },
    ]
  },
  {
    title: 'Properties & the outline',
    note: 'Frontmatter is a small database; these are the rules that make it behave like one.',
    rows: [
      { k: 'Select options', d: 'Give a property a set of coloured choices once, in any note, and every note with that property inherits the dropdown.' },
      { k: 'Indent guides', d: 'Settings → Indent guides draws a line down each outline level; Rainbow gives each depth its own colour.' },
      { k: 'Spelling', d: 'Misspellings are underlined as you write — including inside the block you’re editing. Right-click one for corrections or to add it to the dictionary. Note names, aliases and tags count as known words; code, links, URLs and #tags are never checked. Turn it off in Settings.' }
    ]
  },
  {
    title: 'Find & navigate',
    rows: [
      { k: '⌘K  /  ⌘P', d: 'Command palette — jump to any note (filename or full-text), or run a command.' },
      { k: '⌘D', d: 'Open today’s daily note, creating it from your Journal template if it’s the first time today.' },
      { k: 'Search box', d: 'Plain words search note titles and body text. Type query syntax instead — #tag, [[link]], before:/after:, prop:key=value, -not, sort:, limit:, follow: — and the same box filters the vault with the query language.' },
      { k: '⌘-click', d: 'Open a note or link in a split beside the current one. Repeat for several side by side.' },
      { k: '⤢ on a split', d: 'Expand that split into the main pane (or double-click its header). Back returns to what you were on.' },
      { k: '⌘[ / ⌘]', d: 'Back / forward through where you’ve been.' },
      { k: '⌘\\  ·  ⌘⇧\\', d: 'Show / hide the left sidebar · the right panel.' },
      { k: '⌘⌥\\', d: 'Zen mode — hide every panel and the top bar, leaving just the note. Esc leaves it.' },
      { k: 'drag a panel edge', d: 'Resize the sidebar or the right panel; the width is remembered.' },
      { k: '⌘⇧T', d: 'Add a task to today’s note from anywhere, without leaving the page you’re on. ⌘↵ keeps the box open for the next one.' },
      { k: '⌘W', d: 'Close the last split.' },
      { k: 'drag a note', d: 'Reorder within a folder, or drop onto a folder to move it in.' }
    ]
  },
  {
    title: 'Links & backlinks',
    note: 'Links are one-directional to write and bi-directional to read.',
    rows: [
      { k: '[[Page]]', d: 'Link to a page. Type [[ to search and pick one — it needn’t exist yet.' },
      { k: '[[Page|alias]]', d: 'Link with custom display text.' },
      { k: 'backlinks', d: 'Every note lists what links to it at the bottom — plus unlinked mentions, where its name appears without a link.' },
      { k: '⌘-hover', d: 'Peek at a linked note without leaving this one.' },
      { k: 'paste a URL', d: 'Autolinks; on its own line it fetches the page title. YouTube/Vimeo/Loom embed a player.' },
      { k: '⌘;', d: 'While a video plays, stamp the play time into your note. Click it later to jump the video there.' },
      { k: 'rename a note', d: 'Every [[link]] to it is rewritten across the vault. Code blocks are left alone.' }
    ]
  },
  {
    title: 'Writing — type these at the start of a line',
    rows: [
      { k: '# ', d: 'Heading (## , ### for levels).' },
      { k: '- ', d: 'Bullet.  1. starts a numbered list.' },
      { k: '[] ', d: 'Task / checkbox. ⌘Enter cycles a line: text → ☐ → ☑ → text.' },
      { k: '> ', d: 'Blockquote.' },
      { k: '> [!tip] Title', d: 'A callout box. Kinds: note, abstract, info, tip, success, question, warning, failure, danger, bug, example, quote. Add - (> [!tip]- ) to start it collapsed.' },
      { k: '```', d: 'Code block. Tag it ```mermaid for a diagram, or ```ts etc. for syntax highlighting.' },
      { k: '---', d: 'Horizontal rule.' },
      { k: '/', d: 'Slash menu on an empty line: template, headings, todo, bullet, table, quote, callout, math, Mermaid, query, base.' }
    ]
  },
  {
    title: 'Writing — inline',
    rows: [
      { k: '**bold**  _italic_', d: '⌘B / ⌘I wrap the selection. Also `code` (⌘E), ~~strike~~, ==highlight==.' },
      { k: '$E = mc^2$', d: 'Inline LaTeX. Use $$ … $$ on its own line for display math. Prices are safe — “it costs $5 and $10” stays prose.' },
      { k: '![400](url)', d: 'Image — the number is the max width in px. Drag the handle to resize.' },
      { k: 'paste an image', d: 'Saved into assets/ and shown inline. Same for a dropped file.' },
      { k: '#tag', d: 'Tags work anywhere in a line, and nest: #project/alpha.' }
    ]
  },
  {
    title: 'Todos & due dates',
    rows: [
      { k: '- [ ] task', d: 'Any line starting with - [ ] is an open todo (- [x] is done). The Todos page collects them from every note.' },
      { k: '@2026-06-20', d: 'A due date inline. Grouped on the Todos page as Overdue / Today / Upcoming.' },
      { k: 'in a daily note', d: 'A todo with no due date is scheduled for that day — write it in today’s page and it’s today’s task.' },
      { k: '⌘Enter', d: 'Cycle a line: text → ☐ → ☑ → text. Ticking anywhere updates it everywhere.' },
      { k: 'Logbook', d: 'Shelf on the Todos page that lists every completed task.' }
    ]
  },
  {
    title: 'Properties & typed tags',
    note: 'Frontmatter is a database you didn’t have to set up.',
    rows: [
      { k: 'properties', d: 'The right panel edits a note’s YAML frontmatter — text, number, date, checkbox, list, select, link. Plain Markdown on disk.' },
      { k: 'Schema', d: 'Any tag’s page can take fields. Adding the first one makes it a typed tag, stored as a note under Tags/. Tags without fields cost nothing.' },
      { k: '▤ badge', d: 'Marks a tag that has a schema. Typed tags sort first on the Tags page.' },
      { k: 'tag page', d: 'A typed tag’s notes are a base: one column per field, edited in place, shown as a table, board, gallery or calendar. ＋ New makes a note already carrying the tag.' },
      { k: 'Inherits from', d: 'A typed tag can extend others and picks up their fields (Person → Contact).' },
      { k: 'Edit template', d: 'Whatever you write in the tag’s note under Tags/ is copied into every new note of that tag — ＋ New, an entity, or tagging an empty note.' },
      { k: '[[Tilsa]] #person', d: 'Follow a [[link]] (or capitalized name) with a typed #tag + space → it becomes an entity with its own note, and the #tag is consumed.' },
      { k: 'click an entity', d: 'A typed entity shows a badge; click to expand and edit its fields inline. ⌘-click opens its page.' },
      { k: 'extends', d: 'In a tag note’s frontmatter, inherits a parent tag’s fields.' },
      { k: 'Remove', d: 'On a tag’s page — deletes its schema. The tag itself stays on your notes; nothing is rewritten.' }
    ]
  },
  {
    title: 'Queries — building blocks',
    note: 'A live list embedded in a note: lines by default, whole notes on request. Terms AND together.',
    rows: [
      { k: '/query', d: 'Opens the visual builder — pick conditions, see the match count live, and it writes the query for you. The text stays editable.' },
      { k: '⚙ edit', d: 'On any query block, reopens the builder on that query.' },
      { k: 'click a result', d: 'Opens it in a pane beside the list, so the query stays on screen. Clicking another result reuses that pane; ⌘-click stacks a new one. Same on the Bases page.' },
      { k: 'scope:notes', d: 'Rows become whole NOTES instead of lines — matched on the note’s own tags/properties, so a note that is only frontmatter still matches.' },
      { k: 'cols:a,b,c', d: 'Columns for scope:notes — any frontmatter key, plus name, tags, date, status, excerpt, path. No spaces around the commas.' },
      { k: 'OR', d: 'Uppercase OR splits alternatives (hand-written only — the builder does AND).' },
      { k: '#tag', d: 'Carries that tag — inline or via the note’s tags: property. Hierarchical: #project also matches #project/alpha.' },
      { k: '[[Page]]', d: 'Links to that page.' },
      { k: 'todo / done', d: 'Incomplete / complete tasks (checkboxes stay tickable).' },
      { k: 'word', d: 'Contains that text. Multiple words must all appear.' },
      { k: '-#tag  -word', d: 'A leading - excludes.' },
      { k: 'before: / after:', d: 'Filter by note date (YYYY-MM-DD) — a daily note’s day, else its date: property.' },
      { k: 'prop:key=value', d: 'The note has that frontmatter property (prop:key alone checks it exists).' },
      { k: 'follow:field', d: 'Travel along a frontmatter link property instead of searching the whole vault. Starts at the note holding the query; what it reaches is what the rest of the query filters.' },
      { k: 'follow:-field', d: 'Walks BACKWARDS — the notes whose field points here. follow:-parent is “my children”, with no inverse property written anywhere.' },
      { k: 'follow:field*', d: 'Keeps going as far as it goes. follow:parent* is every ancestor; follow:-parent* is the whole subtree. Cycles stop; you never appear in your own results.' }
    ]
  },
  {
    title: 'Queries — shaping & recipes',
    rows: [
      { k: 'sort:key', d: 'Order by date, name, path, text, line or status. Prefix - to reverse. Rows with nothing to sort by go last.' },
      { k: 'limit:N', d: 'Keep at most N. Applied after sorting, so “sort:-date limit:10” really is the ten most recent.' },
      { k: 'group:key', d: 'Bucket by note, tag, date or status.' },
      { k: 'as:table', d: 'Render as a table instead of a list. as:gallery gives cards (notes only).' },
      { k: 'sort by property', d: 'Under scope:notes, sort: takes any property name — sort:-Year is newest first.' },
      { k: '{{query #film scope:notes cols:name,Year sort:-Year}}', d: 'Every film as a table, newest first — the same job a Base does.' },
      { k: '{{query #project todo}}', d: 'Open tasks tagged #project.' },
      { k: '{{query #work OR #home}}', d: 'Blocks tagged either.' },
      { k: '{{query follow:-parent scope:notes}}', d: 'The children of this note — every note naming it as their parent.' },
      { k: '{{query follow:parent follow:-parent scope:notes}}', d: 'Its siblings: up to the parent, then back down (you are dropped from your own results).' },
      { k: '{{query todo -#someday after:2026-01-01}}', d: 'Open tasks from this year, skipping #someday.' },
      { k: '{{query todo sort:-date limit:10 group:note}}', d: 'Your ten most recent open tasks, by note.' },
      { k: 'tip', d: 'Stack query blocks in one note to build a dashboard. For saved views over properties, use a Base.' }
    ]
  },
  {
    title: 'Bases',
    note: 'Obsidian-style database views. Stored in the vault, not in a note.',
    rows: [
      { k: '▤ Bases', d: 'Build a filtered view over your notes’ frontmatter — columns are properties.' },
      { k: '＋ View', d: 'Keep several views of one base as tabs — say a Table, a Board by Status and a Calendar by Due. Filters and columns are shared; layout, grouping and sort are per view. Double-click a tab to rename it.' },
      { k: 'Calendar', d: 'Places each note on the day its date property names. Drag a note to another day to re-date it; ＋ on a day makes a note dated then.' },
      { k: '＋ New', d: 'Under a table, on a board column or a gallery: a new note already in the base’s folder and tag, and in that column’s value.' },
      { k: '{{base Name}}', d: 'Embed a saved base read-only in any note. Add limit:N or layout:gallery|board|calendar.' },
      { k: 'query vs base', d: 'A query with scope:notes now does what a Base does, written inline in a note. Bases remain the click-together builder for views you want to save and reuse across notes.' }
    ]
  },
  {
    title: 'Outline & blocks',
    rows: [
      { k: 'Tab / ⇧Tab', d: 'Indent / outdent — children move with the block.' },
      { k: 'click a bullet', d: 'Zoom into that block. ▸ / ▾ folds a section.' },
      { k: 'drag a bullet', d: 'Move the block and its children.' },
      { k: '⌘↑ / ⌘↓', d: 'Fold / unfold the current block (⌘. toggles).' },
      { k: '⌥⌘↑ / ⌥⌘↓', d: 'Fold / unfold everything.' },
      { k: 'Enter on a parent', d: 'Expanded: new first child. Folded: new sibling below the hidden section.' },
      { k: 'Enter on empty bullet', d: 'Outdents, then exits the list.' },
      { k: 'drag / ⇧-click', d: 'Select multiple whole blocks.' },
      { k: '⌘A ⌘A ⌘A', d: 'Select the block’s text → the block + subtree → the whole view.' },
      { k: '⌥↑ / ⌥↓  ·  ⇧↑ / ⇧↓', d: 'Start a block selection · grow or shrink it.' },
      { k: '⌘⇧↑ / ⌘⇧↓', d: 'Move the block (or selection) up / down.' },
      { k: '⌘C / ⌘X / ⌘V', d: 'Copy / cut / paste whole blocks, across notes too.' },
      { k: '⌘Z / ⌘⇧Z', d: 'Undo / redo edits.' }
    ]
  },
  {
    title: 'Mind map',
    note: 'Any note, drawn as a tree. Headings and bullets are the branches, and the file stays the same Markdown.',
    rows: [
      { k: '⌘⇧M', d: 'Switch the note you’re in between page and map. Also the branching icon in the top bar.' },
      { k: 'Tab · ↵', d: 'Add an idea beneath the selected one · beside it. ⇧Tab moves it up a level.' },
      { k: 'Space / double-click', d: 'Edit a node. ↵ saves, esc cancels, Tab saves and starts the next one beneath. Editing the centre renames the note.' },
      { k: 'drag', d: 'Drop on a node’s middle to put a branch inside it, or on its edge to place it before or after.' },
      { k: '← → ↑ ↓  ·  ⌥↑ / ⌥↓', d: 'Move around · reorder the selected branch.' },
      { k: '⌘↵ · F · ⌫', d: 'Cycle text → ☐ → ☑ · fold the branch · delete it. ⌘Z undoes.' },
      { k: 'scroll · ⌘-scroll', d: 'Pan (or drag the background) · zoom. ⌘0 fits the whole map.' },
      { k: '≡ on a node', d: 'It has paragraphs the map doesn’t show. Click to open the note there.' }
    ]
  },
  {
    title: 'Canvas',
    note: 'An infinite whiteboard, saved as a portable .canvas file.',
    rows: [
      { k: 'double-click', d: 'Drop a text card. Or ＋ Text / ＋ Note / ＋ Link; drag a note in from the sidebar.' },
      { k: 'scroll · ⌘-scroll', d: 'Two-finger scroll (or space-drag) pans; pinch or ⌘-scroll zooms. ⌘0 resets, ⤢ zooms to fit.' },
      { k: 'drag a side dot', d: 'Hover a card for its ports; drag one to another card to draw an arrow.' },
      { k: 'drag · ⇧-click', d: 'Marquee-select; ⇧-click adds. Colour, duplicate (⌘D) or delete (⌫) from the floating toolbar.' },
      { k: '⌘Z / ⌘⇧Z', d: 'Undo / redo on the canvas. Autosaves.' }
    ]
  },
  {
    title: 'Bigger tools',
    rows: [
      { k: 'PDF', d: 'Open a PDF in a split, highlight text, and each highlight flows back into your note as a linkable reference.' },
      { k: 'Compile', d: 'From a note’s ⋯ menu: stitches a hub note and everything it links to into one linear document, headings demoted per depth.' },
      { k: 'Templates', d: 'Any .md in Templates/. /template inserts one into the current note; New ▾ creates from one. {{date}} and {{title}} are filled in.' },
      { k: 'find & replace', d: 'In-note find and replace from the ⋯ menu.' },
      { k: 'spellcheck', d: 'Whole-note spellcheck; right-click a squiggle for suggestions or to add it to the vault’s ignore list.' }
    ]
  },
  {
    title: 'Appearance & vaults',
    rows: [
      { k: 'themes', d: 'Settings → Dark, Paper (warm light, grain, serif) or Light, plus six accents.' },
      { k: 'editor font', d: 'Sans / Serif / Mono and a size, independent of the theme.' },
      { k: '.verso/custom.css', d: 'Drop CSS in your vault to restyle anything. It hot-reloads on save.' },
      { k: 'multiple vaults', d: 'Open several folders and swap between them from the top of the sidebar.' },
      { k: 'on launch', d: 'Settings → open on today’s Journal (the default) or on the last note you had.' }
    ]
  }
]

export function Help({ onClose }: { onClose: () => void }): React.JSX.Element {
  const [q, setQ] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => inputRef.current?.focus(), [])

  // Match the section title too, so "canvas" surfaces the whole Canvas section
  // rather than only the rows that happen to repeat the word.
  const shown = useMemo(() => {
    // The generated key sections sit at the end: the prose sections teach the app,
    // the key table is what you come back for.
    const all = [...SECTIONS, ...KEY_SECTIONS]
    const needle = q.trim().toLowerCase()
    if (!needle) return all
    return all.map((s) => {
      if (s.title.toLowerCase().includes(needle)) return s
      const rows = s.rows.filter(
        (r) => r.k.toLowerCase().includes(needle) || r.d.toLowerCase().includes(needle)
      )
      return rows.length ? { ...s, rows } : null
    }).filter((s): s is Section => s !== null)
  }, [q])

  const hits = shown.reduce((n, s) => n + s.rows.length, 0)

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        className="modal help-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Help and shortcuts"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>Help &amp; shortcuts</span>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>
        <div className="help-filter-wrap">
          <input
            ref={inputRef}
            className="help-filter"
            value={q}
            placeholder="Filter — try “tag”, “query”, “fold”…"
            onChange={(e) => setQ(e.target.value)}
          />
          {q && <span className="help-hits">{hits}</span>}
        </div>
        <div className="help-body">
          {shown.map((s) => (
            <div className="help-section" key={s.title}>
              <div className="help-section-title">{s.title}</div>
              {s.note && !q && <div className="help-section-note">{s.note}</div>}
              {s.rows.map((r) => (
                <div className="help-row" key={r.k + r.d}>
                  {/* Fixed-width cell keeps the descriptions in a column; the chip
                      inside hugs its own text so a short key isn't a wide empty box. */}
                  <span className="help-keycell">
                    <kbd className="help-key">{r.k}</kbd>
                  </span>
                  <span className="help-desc">{r.d}</span>
                </div>
              ))}
            </div>
          ))}
          {shown.length === 0 && <div className="help-empty">Nothing matches “{q}”.</div>}
          <div className="help-foot">
            Everything is plain Markdown on disk — notes, frontmatter properties, tags and links are
            all standard <code>.md</code>, so your vault stays portable.
          </div>
        </div>
      </div>
    </div>
  )
}
