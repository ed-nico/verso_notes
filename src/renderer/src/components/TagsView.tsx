import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import {
  buildSupertagIndex,
  FIELD_TYPES,
  normTag,
  resolveFields,
  supertagsFromParsed,
  templateChain,
  type FieldDef,
  type FieldType,
  type Supertag
} from '../lib/supertags'
import { OPTION_COLORS, seedColors, type OptionColor } from '../lib/propColors'
import { OptionChip } from './SelectChip'
import { VaultLoadingNote } from './VaultLoading'
import { BaseView } from './BaseView'
import { newBase, normalizeBases, patchBase, type Base } from '../lib/bases'

/** Base keys that a tag page derives rather than stores: they come from the tag
 *  itself, while `_view` holds how the instances are SHOWN (including reordered
 *  columns and resized column widths). */
const DERIVED = ['id', 'name', 'folder', 'tag', 'filters'] as const

/** Interactive Select-option chips + colour palette inside SchemaEditor. */
function SchemaSelectOptions({
  options,
  colors,
  onChange
}: {
  options: string[]
  colors?: Record<string, OptionColor>
  onChange: (options: string[], colors: Record<string, OptionColor>) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const [colorFor, setColorFor] = useState<string | null>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const seeded = useMemo(() => seedColors(options, colors ?? {}), [options, colors])

  useEffect(() => {
    if (!colorFor) return
    const onDown = (e: MouseEvent): void => {
      if (!popRef.current?.contains(e.target as Node)) setColorFor(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [colorFor])

  const addOpt = (raw: string): void => {
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (!parts.length) return
    const next = [...options]
    for (const p of parts) if (!next.includes(p)) next.push(p)
    onChange(next, seedColors(next, seeded))
    setDraft('')
  }

  const removeOpt = (opt: string): void => {
    const next = options.filter((o) => o !== opt)
    const nextColors = seedColors(next, seeded)
    onChange(next, nextColors)
    if (colorFor === opt) setColorFor(null)
  }

  return (
    <div className="st-select-opts">
      {options.map((o) => (
        <span className="st-opt-wrap" key={o}>
          <button
            type="button"
            className="st-opt-btn"
            title="Click to change colour"
            onClick={() => setColorFor((cur) => (cur === o ? null : o))}
          >
            <OptionChip value={o} color={seeded[o]} />
          </button>
          <button
            type="button"
            className="prop-tag-x"
            title="Remove option"
            onClick={() => removeOpt(o)}
          >
            ✕
          </button>
          {colorFor === o && (
            <div className="st-opt-palette" ref={popRef}>
              {OPTION_COLORS.map((c) => (
                <button
                  type="button"
                  key={c}
                  className={'opt-sw' + (seeded[o] === c ? ' on' : '')}
                  data-color={c}
                  title={c}
                  onClick={() => {
                    onChange(options, { ...seeded, [o]: c })
                    setColorFor(null)
                  }}
                />
              ))}
            </div>
          )}
        </span>
      ))}
      <input
        className="st-opt-in"
        value={draft}
        placeholder={options.length === 0 ? 'add option…' : '＋ option'}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            if (draft.trim()) {
              e.preventDefault()
              addOpt(draft)
            }
          } else if (e.key === 'Backspace' && draft === '' && options.length > 0) {
            removeOpt(options[options.length - 1])
          }
        }}
        onBlur={() => {
          if (draft.trim()) addOpt(draft)
        }}
      />
    </div>
  )
}

/**
 * A tag's field schema. Shown for EVERY tag, not only ones that already have a
 * definition note: adding the first field is what mints `Tags/<tag>.md`. That's
 * the whole "one concept" bargain — a tag is a cheap gesture, and it only costs
 * a file once you give it structure. `st` is undefined until then.
 */
function SchemaEditor({
  tag,
  st,
  index,
  instances
}: {
  tag: string
  st: Supertag | undefined
  index: Map<string, Supertag>
  /** How many notes carry this tag — decides what removing the schema costs. */
  instances: number
}): React.JSX.Element {
  const setSupertagFields = useStore((s) => s.setSupertagFields)
  const createSupertag = useStore((s) => s.createSupertag)
  const removeSupertag = useStore((s) => s.removeSupertag)
  const setSupertagExtends = useStore((s) => s.setSupertagExtends)
  const openNote = useStore((s) => s.openNote)
  const [name, setName] = useState('')
  const [type, setType] = useState<FieldType>('text')

  const own = st?.fields ?? []
  const resolved = st ? resolveFields(st.tag, index) : []
  const ownNames = new Set(own.map((f) => f.name))
  const inherited = resolved.filter((f) => !ownNames.has(f.name))
  const allSupertags = useMemo(
    () => [...index.values()].sort((a, b) => a.name.localeCompare(b.name)),
    [index]
  )

  const save = (fields: FieldDef[]): void => {
    if (st) void setSupertagFields(st.path, fields)
  }
  const addField = (): void => {
    const n = name.trim()
    if (!n || own.some((f) => f.name === n)) return
    const next: FieldDef[] = [...own, { name: n, type, options: type === 'select' ? [] : undefined }]
    // No definition note yet → create it first, then write the schema to it.
    const write = st
      ? setSupertagFields(st.path, next)
      : createSupertag(tag, { open: false }).then((path) => (path ? setSupertagFields(path, next) : undefined))
    void write
    setName('')
    setType('text')
  }
  const removeSchema = (): void => {
    if (!st) return
    const msg =
      instances === 0
        ? `Remove the tag “${tag}”?\n\nNothing uses it, so it will be gone. ${st.path} goes to the Trash.`
        : `Remove the schema from “${tag}”?\n\n${st.path} goes to the Trash. The tag stays on ${instances} note${
            instances === 1 ? '' : 's'
          } as a plain tag, and any field values already saved in them are kept as ordinary properties.`
    if (window.confirm(msg)) void removeSupertag(tag)
  }
  const updateField = (i: number, patch: Partial<FieldDef>): void =>
    save(own.map((f, k) => (k === i ? { ...f, ...patch } : f)))
  const removeField = (i: number): void => save(own.filter((_, k) => k !== i))

  const parents = st?.extends ?? []
  const parentSet = new Set(parents.map(normTag))
  const candidates = st
    ? allSupertags.filter(
        (c) =>
          c.tag !== st.tag &&
          !parentSet.has(c.tag) &&
          !templateChain(c.tag, index).some((a) => a.tag === st.tag)
      )
    : []

  return (
    <div className="st-editor">
      <div className="st-editor-head">
        Schema
        {!st && <span className="st-extends">add a field to give this tag structure</span>}
        {st && (
          <button
            className="st-template"
            onClick={() => openNote(st.path)}
            title={`Whatever you write in ${st.path} is copied into each new note tagged ${st.name}`}
          >
            Edit template
          </button>
        )}
        {st && (
          <button className="st-remove" onClick={removeSchema} title={`Delete ${st.path}`}>
            {instances === 0 ? 'Remove tag' : 'Remove schema'}
          </button>
        )}
      </div>

      {st && (parents.length > 0 || candidates.length > 0) && (
        <div className="st-extends-row">
          <span className="st-extends-label">Inherits from</span>
          {parents.map((p) => (
            <span className="st-ext-chip" key={p}>
              {index.get(normTag(p))?.name ?? p}
              <button
                title="Stop inheriting"
                onClick={() => void setSupertagExtends(st.path, parents.filter((x) => x !== p))}
              >
                ✕
              </button>
            </span>
          ))}
          {candidates.length > 0 && (
            <select
              className="st-field-type-sel"
              value=""
              onChange={(e) => e.target.value && void setSupertagExtends(st.path, [...parents, e.target.value])}
            >
              <option value="">＋ tag…</option>
              {candidates.map((c) => (
                <option key={c.tag} value={c.name}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {inherited.map((f) => (
        <div className="st-field inherited" key={'inh:' + f.name}>
          <span className="st-field-name">{f.name}</span>
          <span className="st-field-type">{f.type}</span>
          {f.target && <span className="st-field-from">→ #{f.target}</span>}
          <span className="st-field-from">inherited</span>
        </div>
      ))}

      {own.map((f, i) => (
        <div className="st-field" key={f.name}>
          <span className="st-field-name">{f.name}</span>
          <select
            className="st-field-type-sel"
            value={f.type}
            onChange={(e) => {
              const nextType = e.target.value as FieldType
              updateField(i, {
                type: nextType,
                options: nextType === 'select' ? (f.options ?? []) : undefined,
                colors: nextType === 'select' ? f.colors : undefined,
                target: nextType === 'link' || nextType === 'list' ? f.target : undefined
              })
            }}
          >
            {FIELD_TYPES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          {f.type === 'select' && (
            <SchemaSelectOptions
              options={f.options ?? []}
              colors={f.colors}
              onChange={(options, colors) => updateField(i, { options, colors })}
            />
          )}
          {(f.type === 'link' || f.type === 'list') && allSupertags.length > 0 && (
            <select
              className="st-field-type-sel st-target-sel"
              value={f.target ?? ''}
              title="Restrict picker to notes carrying this tag"
              onChange={(e) => updateField(i, { target: e.target.value || undefined })}
            >
              <option value="">Any note</option>
              {allSupertags.map((s) => (
                <option key={s.tag} value={s.name}>
                  → #{s.name}
                </option>
              ))}
            </select>
          )}
          <button className="st-field-del" title="Remove field" onClick={() => removeField(i)}>
            ✕
          </button>
        </div>
      ))}

      <div className="st-field-add">
        <input
          className="st-field-name-in"
          value={name}
          placeholder="field name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && addField()}
        />
        <select className="st-field-type-sel" value={type} onChange={(e) => setType(e.target.value as FieldType)}>
          {FIELD_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <button className="st-field-addbtn" onClick={addField}>
          ＋ Add field
        </button>
      </div>
    </div>
  )
}

export function TagsView(): React.JSX.Element {
  const parsed = useStore((s) => s.parsed)
  const activeTag = useStore((s) => s.activeTag)
  const openTag = useStore((s) => s.openTag)
  const openNote = useStore((s) => s.openNote)
  const openInSidePane = useStore((s) => s.openInSidePane)
  const previewInSidePane = useStore((s) => s.previewInSidePane)
  const createSupertag = useStore((s) => s.createSupertag)
  const setSupertagView = useStore((s) => s.setSupertagView)
  const [creating, setCreating] = useState(false)

  const stIndex = useMemo(() => buildSupertagIndex(supertagsFromParsed(parsed)), [parsed])

  const tags = useMemo(() => {
    const counts = new Map<string, number>()
    for (const n of Object.values(parsed)) {
      for (const t of n.tags) counts.set(t, (counts.get(t) ?? 0) + 1)
    }
    const seen = new Set([...counts.keys()].map(normTag))
    for (const tag of stIndex.keys()) if (!seen.has(tag)) counts.set(tag, 0)
    const rank = (t: string): number => (stIndex.has(normTag(t)) ? 0 : 1)
    return [...counts.entries()].sort(
      (a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0])
    )
  }, [parsed, stIndex])
  const isSupertag = (tag: string): boolean => stIndex.has(normTag(tag))
  const activeSupertag = activeTag ? stIndex.get(normTag(activeTag)) : undefined

  const notes = useMemo(() => {
    if (!activeTag) return []
    const want = normTag(activeTag)
    return Object.values(parsed)
      .filter((n) => n.tags.some((t) => normTag(t) === want))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [parsed, activeTag])

  const fields = useMemo(
    () => (activeSupertag ? resolveFields(activeSupertag.tag, stIndex) : []),
    [activeSupertag, stIndex]
  )
  const savedView = activeSupertag ? parsed[activeSupertag.path]?.frontmatter._view : undefined
  const tagBase = useMemo<Base | null>(() => {
    if (!activeSupertag) return null
    const saved =
      savedView && typeof savedView === 'object' && !Array.isArray(savedView)
        ? (savedView as Partial<Base>)
        : {}
    const computedCols = [
      ...(Array.isArray(saved.rollups) ? saved.rollups.map((r) => r.name).filter(Boolean) : []),
      ...(Array.isArray(saved.formulas) ? saved.formulas.map((f) => f.name).filter(Boolean) : [])
    ]
    const allowedCols = ['name', ...fields.map((f) => f.name), ...computedCols]
    const savedCols = Array.isArray(saved.columns)
      ? saved.columns.filter((c) => allowedCols.includes(c))
      : []
    const mergedCols = [...savedCols, ...allowedCols.filter((c) => !savedCols.includes(c))]
    return normalizeBases([
      {
        ...newBase(activeSupertag.name),
        ...saved,
        id: 'tag:' + activeSupertag.tag,
        name: activeSupertag.name,
        folder: '',
        tag: activeSupertag.tag,
        filters: [],
        columns: mergedCols
      }
    ])[0]
  }, [activeSupertag, savedView, fields])
  const patchTagBase = (p: Partial<Base>): void => {
    if (!tagBase || !activeSupertag) return
    const next: Record<string, unknown> = { ...patchBase(tagBase, p) }
    for (const k of DERIVED) delete next[k]
    void setSupertagView(activeSupertag.path, JSON.parse(JSON.stringify(next)))
  }

  return (
    <div className="scroll-area">
      <div className={'doc tags-doc' + (tagBase ? ' has-base' : '')}>
        <VaultLoadingNote what="Tag counts are still climbing." />
        <h1>Tags</h1>
        {tags.length === 0 && (
          <p className="empty-note">
            No tags yet — add #tags to your notes (or create one below) and they&rsquo;ll gather here.
          </p>
        )}
        <div className="tag-cloud">
          <button className={'tag-chip' + (activeTag === null ? ' active' : '')} onClick={() => openTag(null)}>
            All
          </button>
          {tags.map(([tag, count]) => (
            <button
              key={tag}
              className={
                'tag-chip' +
                (activeTag !== null && normTag(activeTag) === normTag(tag) ? ' active' : '') +
                (isSupertag(tag) ? ' supertag' : '')
              }
              onClick={() => openTag(tag)}
            >
              {isSupertag(tag) ? '▤ ' : '#'}
              {tag} <span className="tag-chip-count">{count}</span>
            </button>
          ))}
          {creating ? (
            <input
              className="tag-new-input"
              autoFocus
              placeholder="tag name"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  const val = e.currentTarget.value.trim()
                  if (val) {
                    void createSupertag(val, { open: false }).then(() => openTag(normTag(val)))
                  }
                  setCreating(false)
                } else if (e.key === 'Escape') setCreating(false)
              }}
              onBlur={() => setCreating(false)}
            />
          ) : (
            <button
              className="tag-chip tag-new"
              onClick={() => setCreating(true)}
              title="Create a tag up front (you can add fields to it)"
            >
              ＋ New tag
            </button>
          )}
        </div>

        {activeTag && (
          <SchemaEditor tag={activeTag} st={activeSupertag} index={stIndex} instances={notes.length} />
        )}

        {activeTag && (
          <div className="tag-notes">
            <h3 className="tag-notes-head">
              {activeSupertag ? '▤ ' : '#'}
              {activeSupertag?.name ?? activeTag} <span className="todo-count">{notes.length}</span>
            </h3>

            {tagBase ? (
              <BaseView
                base={tagBase}
                fieldDefs={fields}
                openNote={openNote}
                openInSide={previewInSidePane}
                addSidePane={openInSidePane}
                onPatch={patchTagBase}
              />
            ) : (
              notes.map((n) => (
                <div key={n.path} className="tag-note" onClick={() => openNote(n.path)} title={n.path}>
                  <div className="tag-note-name">{n.name}</div>
                  {n.excerpt && <div className="tag-note-excerpt">{n.excerpt}</div>}
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}
