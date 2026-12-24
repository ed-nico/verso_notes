import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import { assetUrl } from '../lib/assets'
import { splitWikiLink } from '../lib/links'
import {
  addView,
  LAYOUTS,
  layoutName,
  passesFilter,
  removeView,
  renameView,
  selectView,
  type AggKind,
  type Base,
  type ChartAgg,
  type ChartKind,
  type DateBucket,
  type FormulaDef,
  type FormulaFormat,
  type Layout,
  type RollupDef,
  type RollupFn
} from '../lib/bases'
import {
  compileFormula,
  computeBaseColumns,
  evalCompiledFormula,
  formatFormulaNumber
} from '../lib/formulas'
import {
  addDays,
  monthGrid,
  monthLabel,
  monthOf,
  parseLooseDate,
  todayISO,
  WEEKDAY_INITIALS
} from '../lib/dates'
import { normTag, type FieldDef } from '../lib/supertags'
import { propOptions, storedPropType, typeOf, type PropType } from './PropertiesPanel'
import { OPTION_COLORS, optionColors, seedColors, type OptionColor } from '../lib/propColors'
import { propSchemasFor, type PropSchema } from '../lib/propSchema'
import { OptionChip, SelectChip } from './SelectChip'
import { LinkPicker } from './LinkPicker'
import { noteCoverOf } from './NoteHeader'
import type { ParsedNote } from '@shared/types'
import type { VaultIndex } from '../lib/vault'

const AGGS: { kind: AggKind; label: string }[] = [
  { kind: 'none', label: '—' },
  { kind: 'sum', label: 'Sum' },
  { kind: 'avg', label: 'Average' },
  { kind: 'min', label: 'Min' },
  { kind: 'max', label: 'Max' },
  { kind: 'count', label: 'Count' }
]

const CHART_KINDS: { kind: ChartKind; label: string }[] = [
  { kind: 'bar', label: 'Bar' },
  { kind: 'hbar', label: 'Horizontal' },
  { kind: 'line', label: 'Line' },
  { kind: 'donut', label: 'Donut' }
]

const CHART_AGGS: { kind: ChartAgg; label: string }[] = [
  { kind: 'count', label: 'Count' },
  { kind: 'sum', label: 'Sum' },
  { kind: 'avg', label: 'Average' },
  { kind: 'min', label: 'Min' },
  { kind: 'max', label: 'Max' }
]

const DATE_BUCKETS: { kind: DateBucket; label: string }[] = [
  { kind: 'year', label: 'Year' },
  { kind: 'quarter', label: 'Quarter' },
  { kind: 'month', label: 'Month' },
  { kind: 'day', label: 'Day' }
]

const FORMULA_FORMATS: { kind: FormulaFormat; label: string }[] = [
  { kind: 'auto', label: 'Auto' },
  { kind: 'number', label: 'Number' },
  { kind: 'percent', label: 'Percent (%)' },
  { kind: 'days', label: 'Days (d)' },
  { kind: 'currency', label: 'Currency ($)' }
]

const ROLLUP_FNS: { kind: RollupFn; label: string }[] = [
  { kind: 'count', label: 'Count' },
  { kind: 'values', label: 'Unique links / values' },
  { kind: 'sum', label: 'Sum' },
  { kind: 'avg', label: 'Average' },
  { kind: 'min', label: 'Min' },
  { kind: 'max', label: 'Max' },
  { kind: 'earliest', label: 'Earliest date' },
  { kind: 'latest', label: 'Latest date' },
  { kind: 'checked', label: 'Checked count' },
  { kind: 'unchecked', label: 'Unchecked count' },
  { kind: 'percent_checked', label: 'Percent checked (%)' }
]

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export interface Row {
  path: string
  name: string
  tags: string[]
  backlinks: number
  fm: Record<string, unknown>
  computed?: Record<string, unknown>
}

function imageValue(v: unknown): string | null {
  return typeof v === 'string' && /\.(png|jpe?g|gif|webp|svg)(\?.*)?$/i.test(v.trim()) ? v.trim() : null
}

function formatLinkLabel(s: string): { raw: string; label: string } | null {
  const m = s.trim().match(/^\[\[([^\]\n]+)\]\]$/)
  if (!m) return null
  const { linkPart, alias } = splitWikiLink(m[1])
  const base = linkPart.split('#')[0].split('/').pop() ?? linkPart
  return { raw: m[1], label: alias ?? base }
}

export function cellValue(row: Row, key: string): unknown {
  if (key === 'name') return row.name
  if (key === 'backlinks') return row.backlinks
  if (key === 'tags') return row.tags.join(', ')
  if (key === 'cover') return noteCoverOf(row.fm) ?? undefined
  if (row.computed && key in row.computed) return row.computed[key]
  return row.fm[key]
}

interface ComputedColSpec {
  formula?: FormulaDef
  rollup?: RollupDef
  error?: string
}

function renderPercentBar(n: number): React.JSX.Element {
  const clamped = Math.max(0, Math.min(100, n))
  return (
    <span className="db-pct-cell">
      <span className="db-pct-bar" aria-hidden="true">
        <span className="db-pct-fill" style={{ width: `${clamped}%` }} />
      </span>
      <span className="db-pct-num">{formatFormulaNumber(n, 'percent')}</span>
    </span>
  )
}

function renderCell(
  row: Row,
  key: string,
  colors?: Record<string, OptionColor>,
  onNavigate?: (raw: string, side?: boolean) => void,
  computedSpec?: ComputedColSpec
): React.ReactNode {
  if (computedSpec?.error) {
    return (
      <span className="db-formula-err" title={computedSpec.error}>
        #ERR
      </span>
    )
  }
  if (key === 'tags') return row.tags.map((t) => <span className="pill" key={t}>#{t}</span>)
  const v = cellValue(row, key)
  const img = imageValue(v)
  if (img) return <img className="base-thumb" src={assetUrl(img)} alt="" loading="lazy" />
  if (Array.isArray(v)) {
    if (v.length === 0) return <span className="db-empty">—</span>
    return v.map((x, i) => {
      const s = String(x)
      const wl = formatLinkLabel(s)
      if (wl && onNavigate) {
        return (
          <button
            type="button"
            className="pill pill-link"
            key={i}
            onClick={(e) => {
              e.stopPropagation()
              onNavigate(wl.raw, e.metaKey || e.ctrlKey)
            }}
          >
            {wl.label}
          </button>
        )
      }
      return (
        <span className="pill" key={i}>
          {wl ? wl.label : s}
        </span>
      )
    })
  }
  if (v === undefined || v === null || v === '') return <span className="db-empty">—</span>
  if (typeof v === 'boolean') {
    return <input type="checkbox" className="ui-check" checked={v} readOnly tabIndex={-1} />
  }
  if (typeof v === 'number') {
    if (computedSpec?.formula?.format === 'percent' || computedSpec?.rollup?.fn === 'percent_checked') {
      return renderPercentBar(v)
    }
    if (computedSpec?.formula) {
      return formatFormulaNumber(v, computedSpec.formula.format)
    }
    return fmtNum(v)
  }
  if (typeof v === 'string') {
    if (colors && colors[v]) return <OptionChip value={v} color={colors[v]} />
    const wl = formatLinkLabel(v)
    if (wl) {
      return onNavigate ? (
        <button
          type="button"
          className="pill pill-link"
          onClick={(e) => {
            e.stopPropagation()
            onNavigate(wl.raw, e.metaKey || e.ctrlKey)
          }}
        >
          {wl.label}
        </button>
      ) : (
        <span className="pill">{wl.label}</span>
      )
    }
  }
  return String(v)
}

/** A whole column's editor type — resolved once from all rows so editing is consistent
 *  even for empty cells. */
function columnType(rows: Row[], key: string, schemas: Record<string, PropSchema>): PropType {
  for (const r of rows) {
    const t = storedPropType(r.fm, key)
    if (t) return t
  }
  if (schemas[key]) return 'select'
  for (const r of rows) {
    const v = r.fm[key]
    if (v !== undefined && v !== null && v !== '') {
      if (typeof v === 'string' && /^\[\[[^\]\n]+\]\]$/.test(v.trim())) return 'link'
      return typeOf(v)
    }
  }
  return 'text'
}

function columnOptions(rows: Row[], key: string, schemas: Record<string, PropSchema>): string[] {
  for (const r of rows) {
    const o = propOptions(r.fm, key)
    if (o.length) return o
  }
  return schemas[key]?.options ?? []
}

function columnColors(
  rows: Row[],
  key: string,
  schemas: Record<string, PropSchema>
): Record<string, OptionColor> {
  for (const r of rows) {
    if (propOptions(r.fm, key).length) return optionColors(r.fm, key)
  }
  return schemas[key]?.colors ?? {}
}

function fieldPropType(t: FieldDef['type']): PropType {
  return t === 'url' ? 'text' : t
}

const ISO_PREFIX = /^\d{4}-\d{2}-\d{2}/
function dayOf(v: unknown): string | null {
  const s = v instanceof Date ? v.toISOString() : typeof v === 'string' ? v.trim() : ''
  return ISO_PREFIX.test(s) ? s.slice(0, 10) : null
}

function dayDiff(fromIso: string, toIso: string): number {
  const a = Date.UTC(Number(fromIso.slice(0, 4)), Number(fromIso.slice(5, 7)) - 1, Number(fromIso.slice(8, 10)))
  const b = Date.UTC(Number(toIso.slice(0, 4)), Number(toIso.slice(5, 7)) - 1, Number(toIso.slice(8, 10)))
  return Math.round((b - a) / 86_400_000)
}

function hashColor(s: string): OptionColor {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return OPTION_COLORS[(h >>> 0) % OPTION_COLORS.length]
}

function EditableDataCell({
  row,
  col,
  type,
  options,
  colors,
  target,
  onNavigate
}: {
  row: Row
  col: string
  type: PropType
  options: string[]
  colors: Record<string, OptionColor>
  target?: string
  onNavigate: (raw: string, side?: boolean) => void
}): React.JSX.Element {
  const setNoteProperties = useStore((s) => s.setNoteProperties)
  const [editing, setEditing] = useState(false)
  const cancel = useRef(false)
  const v = row.fm[col]
  const commit = (value: unknown): void => {
    const fm = { ...row.fm, [col]: value }
    if (value === undefined || value === '') delete fm[col]
    void setNoteProperties(row.path, fm)
  }
  const done = (): void => setEditing(false)

  if (type === 'checkbox') {
    return (
      <input
        type="checkbox"
        className="ui-check"
        title="Toggle"
        checked={v === true}
        onChange={() => commit(!(v === true))}
        onClick={(e) => e.stopPropagation()}
      />
    )
  }
  if (type === 'select') {
    return (
      <SelectChip
        value={typeof v === 'string' ? v : ''}
        options={options}
        colors={colors}
        onCommit={commit}
      />
    )
  }
  if (type === 'link') {
    return <LinkPicker value={v} targetTag={target} onCommit={commit} onOpenNote={onNavigate} />
  }
  if (!editing) {
    return (
      <div className="db-cell-edit" title="Click to edit" onClick={() => setEditing(true)}>
        {renderCell(row, col, colors, onNavigate)}
      </div>
    )
  }
  if (type === 'date') {
    const cur = typeof v === 'string' ? v : ''
    return (
      <input
        className="db-cell-input"
        type="text"
        autoFocus
        defaultValue={cur}
        placeholder="YYYY-MM-DD"
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur()
          else if (e.key === 'Escape') {
            cancel.current = true
            e.currentTarget.blur()
          }
        }}
        onBlur={(e) => {
          if (cancel.current) cancel.current = false
          else commit(parseLooseDate(e.currentTarget.value))
          done()
        }}
      />
    )
  }
  const display = Array.isArray(v) ? v.join(', ') : v === undefined || v === null ? '' : String(v)
  const coerce = (s: string): unknown => {
    if (type === 'number') {
      if (s.trim() === '') return undefined
      const n = Number(s.replace(',', '.'))
      return Number.isFinite(n) ? n : undefined
    }
    if (type === 'list') return s.split(',').map((x) => x.trim()).filter(Boolean)
    return s
  }
  return (
    <input
      className="db-cell-input"
      type={type === 'number' ? 'number' : 'text'}
      step={type === 'number' ? 'any' : undefined}
      autoFocus
      defaultValue={display}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        else if (e.key === 'Escape') {
          cancel.current = true
          e.currentTarget.blur()
        }
      }}
      onBlur={(e) => {
        if (cancel.current) cancel.current = false
        else commit(coerce(e.currentTarget.value))
        done()
      }}
    />
  )
}

function numericValues(rows: Row[], key: string): number[] {
  const out: number[] = []
  for (const r of rows) {
    const v = cellValue(r, key)
    if (v === '' || v === undefined || v === null) continue
    const n = Number(v)
    if (!Number.isNaN(n)) out.push(n)
  }
  return out
}

const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US')
const fmtNum = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 })

function aggValue(rows: Row[], key: string, kind: AggKind): string {
  if (kind === 'none') return ''
  if (kind === 'count') {
    return fmtInt(
      rows.filter((r) => {
        const v = cellValue(r, key)
        return v !== '' && v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)
      }).length
    )
  }
  const nums = numericValues(rows, key)
  if (!nums.length) return '—'
  let r: number
  if (kind === 'sum') r = nums.reduce((a, b) => a + b, 0)
  else if (kind === 'avg') r = nums.reduce((a, b) => a + b, 0) / nums.length
  else if (kind === 'min') r = Math.min(...nums)
  else r = Math.max(...nums)
  return fmtNum(r)
}

export const label = (k: string): string => (k === 'backlinks' ? 'Backlinks' : k.charAt(0).toUpperCase() + k.slice(1))

function baseRowsDetailed(
  base: Base,
  parsed: Record<string, ParsedNote>,
  index: VaultIndex
): { rows: Row[]; errorsByCol: Record<string, string> } {
  const candidates = Object.values(parsed)
    .filter((n) => !base.folder || n.path === base.folder || n.path.startsWith(base.folder + '/'))
    .filter((n) => !base.tag || n.tags.some((t) => normTag(t) === normTag(base.tag)))
  const { valuesByPath, errorsByCol } = computeBaseColumns(
    candidates,
    base.formulas,
    base.rollups,
    parsed,
    index
  )
  const rows: Row[] = candidates
    .map((n) => {
      const computed = valuesByPath.get(n.path)
      return {
        path: n.path,
        name: n.name,
        tags: n.tags,
        backlinks: index.backlinkCount(n.path),
        fm: n.frontmatter,
        ...(computed ? { computed } : {})
      }
    })
    .filter((r) => base.filters.every((f) => passesFilter(cellValue(r, f.key), f)))
  rows.sort((a, b) => {
    const av = cellValue(a, base.sortKey)
    const bv = cellValue(b, base.sortKey)
    const aNull = av === null || av === undefined
    const bNull = bv === null || bv === undefined
    if ((typeof av === 'number' || typeof bv === 'number') && aNull !== bNull) {
      return aNull ? 1 : -1
    }
    const cmp =
      typeof av === 'number' && typeof bv === 'number'
        ? av - bv
        : String(av ?? '').localeCompare(String(bv ?? ''))
    return base.sortDir === 'asc' ? cmp : -cmp
  })
  return { rows, errorsByCol }
}

export function baseRows(base: Base, parsed: Record<string, ParsedNote>, index: VaultIndex): Row[] {
  return baseRowsDetailed(base, parsed, index).rows
}

function groupRows(rows: Row[], base: Base): { key: string; rows: Row[] }[] {
  if (!base.groupKey) return [{ key: '', rows }]
  const map = new Map<string, Row[]>()
  for (const r of rows) {
    const raw = cellValue(r, base.groupKey)
    const k = Array.isArray(raw) ? raw.join(', ') || '—' : String(raw ?? '—') || '—'
    map.set(k, [...(map.get(k) ?? []), r])
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, rows]) => ({ key, rows }))
}

export function BaseView({
  base,
  openNote,
  openInSide,
  addSidePane,
  limit,
  onPatch,
  fieldDefs
}: {
  base: Base
  openNote: (path: string) => void
  openInSide?: (path: string) => void
  addSidePane?: (path: string) => void
  limit?: number
  onPatch?: (p: Partial<Base>) => void
  fieldDefs?: FieldDef[]
}): React.JSX.Element {
  const parsed = useStore((s) => s.parsed)
  const index = useStore((s) => s.index)
  const navigate = useStore((s) => s.navigate)
  const setNoteProperties = useStore((s) => s.setNoteProperties)
  const createNoteWith = useStore((s) => s.createNoteWith)
  const interactive = !!onPatch
  const cols = base.columns
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [quickFilter, setQuickFilter] = useState('')
  const [dragCol, setDragCol] = useState<string | null>(null)
  const [dropCol, setDropCol] = useState<string | null>(null)
  const [liveColWidths, setLiveColWidths] = useState<Record<string, number> | null>(null)
  const [computedOpen, setComputedOpen] = useState(false)
  const [focusComputedCol, setFocusComputedCol] = useState<string | null>(null)
  const suppressSortClickRef = useRef(false)

  const open = (e: { metaKey: boolean; ctrlKey: boolean }, path: string): void => {
    if ((e.metaKey || e.ctrlKey) && addSidePane) return addSidePane(path)
    if (openInSide) return openInSide(path)
    openNote(path)
  }

  const onNavigateLink = (raw: string, side?: boolean): void => {
    void navigate(raw, side)
  }

  const { rows: all, errorsByCol } = useMemo(
    () => baseRowsDetailed(base, parsed, index),
    [base, parsed, index]
  )

  const computedMap = useMemo(() => {
    const m: Record<string, ComputedColSpec> = {}
    for (const r of base.rollups ?? []) {
      if (r.name) m[r.name] = { rollup: r }
    }
    for (const f of base.formulas ?? []) {
      if (f.name) m[f.name] = { formula: f, error: errorsByCol[f.name] }
    }
    return m
  }, [base.rollups, base.formulas, errorsByCol])

  const filtered = useMemo(() => {
    const q = quickFilter.trim().toLowerCase()
    if (!q) return all
    return all.filter((r) => {
      if (r.name.toLowerCase().includes(q)) return true
      if (r.tags.some((t) => t.toLowerCase().includes(q))) return true
      for (const c of cols) {
        const v = cellValue(r, c)
        if (v !== undefined && v !== null && String(v).toLowerCase().includes(q)) return true
      }
      return false
    })
  }, [all, quickFilter, cols])
  const visible = limit && limit > 0 ? filtered.slice(0, limit) : filtered
  const groups = useMemo(() => groupRows(visible, base), [visible, base])

  const BUILTIN_KEYS = ['name', 'backlinks', 'tags', 'cover']
  const schemas = propSchemasFor(parsed)
  const defOf = (k: string): FieldDef | undefined => fieldDefs?.find((f) => f.name === k)
  const optionsOf = (k: string): string[] => {
    const d = defOf(k)
    return d?.type === 'select' && d.options?.length ? d.options : columnOptions(all, k, schemas)
  }
  const colorsOf = (k: string): Record<string, OptionColor> => {
    const d = defOf(k)
    if (d?.type === 'select' && d.options?.length) {
      return seedColors(d.options, d.colors ?? {})
    }
    return columnColors(all, k, schemas)
  }
  const colMeta = useMemo(() => {
    const meta: Record<
      string,
      { type: PropType; options: string[]; colors: Record<string, OptionColor>; target?: string }
    > = {}
    if (interactive)
      for (const c of cols)
        if (!BUILTIN_KEYS.includes(c) && !computedMap[c]) {
          const d = defOf(c)
          meta[c] = {
            type: d ? fieldPropType(d.type) : columnType(all, c, schemas),
            options: optionsOf(c),
            colors: colorsOf(c),
            target: d?.target
          }
        }
    return meta
    // eslint-disable-next-line react-hooks/exhaustive-deps -- defOf/optionsOf/colorsOf read fieldDefs + all + schemas
  }, [all, cols, interactive, schemas, fieldDefs, computedMap])

  const boardGroups = useMemo(() => {
    if (base.layout !== 'board' || !base.groupKey) return groups
    const opts = optionsOf(base.groupKey)
    if (!opts.length) return groups
    const have = new Map(groups.map((g) => [g.key, g]))
    const ordered = opts.map((o) => have.get(o) ?? { key: o, rows: [] as Row[] })
    return [...ordered, ...groups.filter((g) => !opts.includes(g.key))]
    // eslint-disable-next-line react-hooks/exhaustive-deps -- optionsOf inputs covered by all + fieldDefs
  }, [groups, base.layout, base.groupKey, all, fieldDefs])

  const colColors = useMemo(() => {
    const m: Record<string, Record<string, OptionColor>> = {}
    for (const c of cols) if (!BUILTIN_KEYS.includes(c)) m[c] = colorsOf(c)
    return m
    // eslint-disable-next-line react-hooks/exhaustive-deps -- colorsOf inputs covered by all + schemas + fieldDefs
  }, [all, cols, schemas, fieldDefs])

  const canDragBoard =
    interactive && !!base.groupKey && !BUILTIN_KEYS.includes(base.groupKey) && !computedMap[base.groupKey]
  const moveCardToColumn = (row: Row, columnKey: string): void => {
    if (!canDragBoard) return
    const next = { ...row.fm }
    if (columnKey === '—' || columnKey === '') delete next[base.groupKey]
    else next[base.groupKey] = columnKey
    void setNoteProperties(row.path, next)
  }

  const newRow = (props: Record<string, unknown> = {}): void => {
    void createNoteWith({ folder: base.folder, tag: base.tag, props })
  }
  const groupProps = (key: string): Record<string, unknown> =>
    base.groupKey && !BUILTIN_KEYS.includes(base.groupKey) && !computedMap[base.groupKey] && key && key !== '—'
      ? { [base.groupKey]: key }
      : {}

  const dateKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const f of fieldDefs ?? []) if (f.type === 'date') keys.add(f.name)
    for (const r of all) {
      for (const [k, v] of Object.entries(r.fm)) {
        if (!k.startsWith('_') && (storedPropType(r.fm, k) === 'date' || dayOf(v))) keys.add(k)
      }
      for (const [k, v] of Object.entries(r.computed ?? {})) {
        if (dayOf(v)) keys.add(k)
      }
    }
    return [...keys].sort()
  }, [all, fieldDefs])
  const dateKey = base.dateKey && dateKeys.includes(base.dateKey) ? base.dateKey : (dateKeys[0] ?? '')
  const endDateKey = base.endDateKey && dateKeys.includes(base.endDateKey) ? base.endDateKey : ''
  const calOngoingToday = base.calOngoingToday !== false

  const allRowKeys = useMemo(() => {
    const keys = new Set<string>()
    for (const f of fieldDefs ?? []) keys.add(f.name)
    for (const r of all) {
      for (const k of Object.keys(r.fm)) if (!k.startsWith('_')) keys.add(k)
    }
    for (const r of base.rollups ?? []) if (r.name) keys.add(r.name)
    for (const f of base.formulas ?? []) if (f.name) keys.add(f.name)
    return [...keys].sort()
  }, [all, fieldDefs, base.rollups, base.formulas])

  const chartCategoryKeys = useMemo(() => {
    const candidates = [...new Set([...cols, ...allRowKeys, 'tags'])].filter(
      (k) => k && k !== 'cover' && k !== 'name'
    )
    return candidates
  }, [cols, allRowKeys])

  const chartMetricKeys = useMemo(() => {
    const candidates = [...new Set([...cols, ...allRowKeys, 'backlinks'])].filter((k) => {
      if (!k || k === 'name' || k === 'cover' || k === 'tags') return false
      if (k === 'backlinks') return true
      const d = defOf(k)
      if (d?.type === 'number') return true
      if (computedMap[k]) return true
      return all.some((r) => {
        const v = cellValue(r, k)
        return typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !dayOf(v) && !Number.isNaN(Number(v)))
      })
    })
    return candidates
    // eslint-disable-next-line react-hooks/exhaustive-deps -- defOf covered by fieldDefs
  }, [cols, allRowKeys, computedMap, all, fieldDefs])

  const effectiveChartX = useMemo(() => {
    if (base.chartX && chartCategoryKeys.includes(base.chartX)) return base.chartX
    if (base.groupKey && chartCategoryKeys.includes(base.groupKey)) return base.groupKey
    const nonDate = chartCategoryKeys.find((k) => !dateKeys.includes(k) && k !== 'backlinks')
    return nonDate ?? dateKeys[0] ?? chartCategoryKeys[0] ?? 'tags'
  }, [base.chartX, base.groupKey, chartCategoryKeys, dateKeys])

  const isChartXDate = useMemo(() => {
    if (dateKeys.includes(effectiveChartX)) return true
    return all.some((r) => !!dayOf(cellValue(r, effectiveChartX)))
  }, [dateKeys, effectiveChartX, all])

  const effectiveChartAgg: ChartAgg = base.chartAgg ?? 'count'
  const effectiveChartY =
    effectiveChartAgg === 'count'
      ? ''
      : base.chartY && chartMetricKeys.includes(base.chartY)
        ? base.chartY
        : (chartMetricKeys[0] ?? '')

  const toggleSort = (key: string): void => {
    if (!onPatch) return
    if (suppressSortClickRef.current) {
      suppressSortClickRef.current = false
      return
    }
    if (key === base.sortKey) onPatch({ sortDir: base.sortDir === 'asc' ? 'desc' : 'asc' })
    else onPatch({ sortKey: key, sortDir: 'asc' })
  }
  const setAgg = (key: string, kind: AggKind): void => onPatch?.({ aggregates: { ...base.aggregates, [key]: kind } })

  const startResizeCol = (col: string, e: React.MouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const th = (e.currentTarget as HTMLElement).parentElement
    if (!th) return
    const startX = e.clientX
    const startW = th.getBoundingClientRect().width
    const baseWidths = { ...(base.colWidths ?? {}) }
    let latestW = Math.round(startW)
    suppressSortClickRef.current = true
    document.body.classList.add('resizing-col')

    const onMove = (ev: MouseEvent): void => {
      latestW = Math.max(72, Math.min(640, Math.round(startW + (ev.clientX - startX))))
      setLiveColWidths({ ...baseWidths, [col]: latestW })
    }
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      document.body.classList.remove('resizing-col')
      setLiveColWidths(null)
      onPatch?.({ colWidths: { ...baseWidths, [col]: latestW } })
      setTimeout(() => {
        suppressSortClickRef.current = false
      }, 0)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const effectiveWidths = liveColWidths ?? base.colWidths
  const hasColWidths = !!(effectiveWidths && Object.keys(effectiveWidths).length > 0)

  const hasAgg = Object.values(base.aggregates).some((a) => a && a !== 'none')
  const showFooter = visible.length > 0 && (interactive || hasAgg)

  const renderGallery = (rs: Row[]): React.JSX.Element => (
    <div className="base-gallery">
      {rs.map((row) => {
        const cover = cellValue(row, 'cover')
        const fields = cols.filter((c) => c !== 'name' && c !== 'cover')
        return (
          <div
            className="gallery-card"
            key={row.path}
            role="link"
            tabIndex={0}
            onClick={(e) => open(e, row.path)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                open(e, row.path)
              }
            }}
          >
            <div className="gallery-cover">
              {typeof cover === 'string' ? (
                <img src={assetUrl(cover)} alt="" loading="lazy" />
              ) : (
                <div className="gallery-noimg">{row.name[0] ?? '?'}</div>
              )}
            </div>
            <div className="gallery-title">{row.name}</div>
            {fields.map((c) => (
              <div className="gallery-meta" key={c}>
                {renderCell(row, c, colColors[c], onNavigateLink, computedMap[c])}
              </div>
            ))}
          </div>
        )
      })}
      {interactive && (
        <button className="gallery-card gallery-new" onClick={() => newRow()}>
          ＋ New
        </button>
      )}
    </div>
  )

  const renderBoard = (): React.JSX.Element => {
    const fields = cols.filter((c) => c !== 'name' && c !== 'cover' && c !== base.groupKey)
    return (
      <div className="base-board">
        {boardGroups.map((g) => (
          <div
            className={'board-col' + (dragOver === g.key ? ' drop-target' : '')}
            key={g.key}
            onDragOver={(e) => {
              if (canDragBoard) {
                e.preventDefault()
                setDragOver(g.key)
              }
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setDragOver((k) => (k === g.key ? null : k))
              }
            }}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(null)
              const p = e.dataTransfer.getData('text/path')
              const r = all.find((x) => x.path === p)
              if (r) moveCardToColumn(r, g.key)
            }}
          >
            <div className="board-col-head">
              {colColors[base.groupKey]?.[g.key] ? (
                <OptionChip value={g.key} color={colColors[base.groupKey][g.key]} />
              ) : (
                g.key
              )}{' '}
              <span className="todo-count">{g.rows.length}</span>
              {interactive && canDragBoard && (
                <button className="board-col-add" title={`New note in “${g.key}”`} onClick={() => newRow(groupProps(g.key))}>
                  ＋
                </button>
              )}
            </div>
            <div className="board-col-body">
              {g.rows.map((row) => {
                const cover = cellValue(row, 'cover')
                return (
                  <div
                    className="board-card"
                    key={row.path}
                    draggable={canDragBoard}
                    onDragStart={(e) => e.dataTransfer.setData('text/path', row.path)}
                    onClick={(e) => open(e, row.path)}
                  >
                    {typeof cover === 'string' && (
                      <img className="board-card-cover" src={assetUrl(cover)} alt="" loading="lazy" />
                    )}
                    <div className="board-card-title">{row.name}</div>
                    {fields.map((c) => (
                      <div className="board-card-meta" key={c}>
                        {renderCell(row, c, colColors[c], onNavigateLink, computedMap[c])}
                      </div>
                    ))}
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    )
  }

  const computedCount = (base.formulas?.length ?? 0) + (base.rollups?.length ?? 0)
  const bar =
    interactive && onPatch ? (
      <>
        <ViewBar
          base={base}
          onPatch={onPatch}
          groupKeys={cols.filter((c) => c !== 'cover' && c !== 'name')}
          dateKeys={dateKeys}
          dateKey={dateKey}
          endDateKey={endDateKey}
          calOngoingToday={calOngoingToday}
          chartCategoryKeys={chartCategoryKeys}
          chartMetricKeys={chartMetricKeys}
          effectiveChartX={effectiveChartX}
          isChartXDate={isChartXDate}
          effectiveChartAgg={effectiveChartAgg}
          effectiveChartY={effectiveChartY}
          quickFilter={quickFilter}
          onQuickFilter={setQuickFilter}
          computedOpen={computedOpen}
          computedCount={computedCount}
          onToggleComputed={() => {
            setFocusComputedCol(null)
            setComputedOpen((o) => !o)
          }}
        />
        {computedOpen && (
          <ComputedColumnsDrawer
            base={base}
            onPatch={onPatch}
            rows={all}
            parsed={parsed}
            dateKeys={dateKeys}
            rowKeys={allRowKeys}
            focusCol={focusComputedCol}
            onClose={() => {
              setComputedOpen(false)
              setFocusComputedCol(null)
            }}
          />
        )}
      </>
    ) : null
  const body = renderLayout()
  return bar ? (
    <>
      {bar}
      {body}
    </>
  ) : (
    body
  )

  function renderLayout(): React.JSX.Element {
    if (base.layout === 'chart') {
      if (visible.length === 0) return <div className="db-empty">No matching notes to chart</div>
      return (
        <ChartLayout
          rows={visible}
          kind={base.chartKind ?? 'bar'}
          xKey={effectiveChartX}
          isXDate={isChartXDate}
          dateBucket={base.chartDateBucket ?? 'month'}
          agg={effectiveChartAgg}
          yKey={effectiveChartY}
          xColors={colorsOf(effectiveChartX)}
          xOptions={optionsOf(effectiveChartX)}
          yFormulaFormat={computedMap[effectiveChartY]?.formula?.format}
          open={open}
        />
      )
    }

    if (base.layout === 'calendar') {
      if (!dateKey)
        return (
          <div className="db-empty">
            No date property in these notes yet — give one a date (YYYY-MM-DD) to place it on the calendar.
          </div>
        )
      const canEditStart = interactive && !computedMap[dateKey]
      const canEditEnd = interactive && !!endDateKey && !computedMap[endDateKey]
      return (
        <CalendarLayout
          rows={visible}
          dateKey={dateKey}
          endDateKey={endDateKey}
          ongoingToday={calOngoingToday}
          title={(r) => r.name}
          open={open}
          onMove={
            canEditStart
              ? (row, iso) => {
                  const next = { ...row.fm, [dateKey]: iso }
                  if (canEditEnd && endDateKey) {
                    const prevStart = dayOf(row.fm[dateKey])
                    const prevEnd = dayOf(row.fm[endDateKey])
                    if (prevStart && prevEnd) {
                      next[endDateKey] = addDays(prevEnd, dayDiff(prevStart, iso))
                    }
                  }
                  void setNoteProperties(row.path, next)
                }
              : undefined
          }
          onCreate={canEditStart ? (iso) => newRow({ [dateKey]: iso }) : undefined}
        />
      )
    }

    if (base.layout === 'board') {
      if (!base.groupKey)
        return <div className="db-empty">Pick a &ldquo;Group by&rdquo; field above — its values become the board&rsquo;s columns.</div>
      if (boardGroups.length === 0) return <div className="db-empty">No matching notes</div>
      return renderBoard()
    }

    if (base.layout === 'gallery') {
      if (visible.length === 0 && !interactive) return <div className="db-empty">No matching notes</div>
      if (base.groupKey)
        return (
          <>
            {groups.map((g) => (
              <div key={g.key} className="base-group">
                <div className="base-group-head">
                  {g.key} <span className="todo-count">{g.rows.length}</span>
                </div>
                {renderGallery(g.rows)}
              </div>
            ))}
          </>
        )
      return renderGallery(visible)
    }

    return (
      <div className="db-view">
        <table className={hasColWidths ? 'db-fixed' : undefined}>
          {hasColWidths && (
            <colgroup>
              {cols.map((c) => (
                <col key={c} style={effectiveWidths?.[c] ? { width: effectiveWidths[c] + 'px' } : undefined} />
              ))}
            </colgroup>
          )}
          <thead>
            <tr>
              {cols.map((c) => {
                const comp = computedMap[c]
                return (
                  <th
                    key={c}
                    draggable={interactive && cols.length > 1}
                    onClick={interactive ? () => toggleSort(c) : undefined}
                    onDragStart={
                      interactive
                        ? (e) => {
                            if ((e.target as HTMLElement).classList.contains('col-resize-handle')) {
                              e.preventDefault()
                              return
                            }
                            setDragCol(c)
                            e.dataTransfer.effectAllowed = 'move'
                            e.dataTransfer.setData('text/col', c)
                          }
                        : undefined
                    }
                    onDragOver={
                      interactive
                        ? (e) => {
                            if (!dragCol || dragCol === c) return
                            e.preventDefault()
                            setDropCol(c)
                          }
                        : undefined
                    }
                    onDragLeave={
                      interactive
                        ? (e) => {
                            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                              setDropCol((cur) => (cur === c ? null : cur))
                            }
                          }
                        : undefined
                    }
                    onDrop={
                      interactive
                        ? (e) => {
                            e.preventDefault()
                            const from = dragCol ?? e.dataTransfer.getData('text/col')
                            setDragCol(null)
                            setDropCol(null)
                            if (!from || from === c) return
                            const fromIdx = cols.indexOf(from)
                            const toIdx = cols.indexOf(c)
                            if (fromIdx < 0 || toIdx < 0) return
                            const reordered = [...cols]
                            reordered.splice(fromIdx, 1)
                            reordered.splice(toIdx, 0, from)
                            onPatch?.({ columns: reordered })
                          }
                        : undefined
                    }
                    onDragEnd={
                      interactive
                        ? () => {
                            setDragCol(null)
                            setDropCol(null)
                          }
                        : undefined
                    }
                    className={
                      (interactive ? 'sortable' : '') +
                      (dragCol === c ? ' col-dragging' : '') +
                      (dropCol === c ? ' col-drop-target' : '')
                    }
                    title={
                      comp?.formula
                        ? `Formula: ${comp.formula.expr}${comp.error ? ` (${comp.error})` : ''}`
                        : comp?.rollup
                          ? `Rollup (${comp.rollup.fn} over ${comp.rollup.direction === 'reverse' ? '← ' : '→ '}${comp.rollup.relationKey || 'backlinks'})`
                          : interactive
                            ? 'Click to sort · drag to reorder'
                            : undefined
                    }
                  >
                    <span className="db-th-label">
                      {comp && (
                        <button
                          type="button"
                          className={'db-col-badge' + (comp.error ? ' err' : '')}
                          title={interactive ? 'Edit computed column' : undefined}
                          onClick={(e) => {
                            if (!interactive) return
                            e.stopPropagation()
                            setFocusComputedCol(c)
                            setComputedOpen(true)
                          }}
                        >
                          {comp.formula ? 'ƒ' : '⇄'}
                        </button>
                      )}
                      {label(c)}
                      {base.sortKey === c ? (base.sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                    </span>
                    {interactive && (
                      <span
                        className="col-resize-handle"
                        title="Drag to resize column"
                        onMouseDown={(e) => startResizeCol(c, e)}
                        onClick={(e) => e.stopPropagation()}
                      />
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={'grp:' + g.key}>
                {base.groupKey && (
                  <tr className="db-group">
                    <td colSpan={Math.max(1, cols.length)}>
                      {g.key} <span className="todo-count">{g.rows.length}</span>
                    </td>
                  </tr>
                )}
                {g.rows.map((row) => (
                  <tr key={row.path}>
                    {cols.map((c) => {
                      const meta = colMeta[c]
                      return (
                        <td
                          key={c}
                          className={
                            (c === 'name' ? 'title' : '') + (computedMap[c] ? ' db-cell-computed' : '') ||
                            undefined
                          }
                          role={c === 'name' ? 'link' : undefined}
                          tabIndex={c === 'name' ? 0 : undefined}
                          onClick={c === 'name' ? (e) => open(e, row.path) : undefined}
                          onKeyDown={
                            c === 'name'
                              ? (e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    open(e, row.path)
                                  }
                                }
                              : undefined
                          }
                        >
                          {meta ? (
                            <EditableDataCell
                              row={row}
                              col={c}
                              type={meta.type}
                              options={meta.options}
                              colors={meta.colors}
                              target={meta.target}
                              onNavigate={onNavigateLink}
                            />
                          ) : (
                            renderCell(row, c, colColors[c], onNavigateLink, computedMap[c])
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </Fragment>
            ))}
            {visible.length === 0 && (
              <tr>
                <td className="db-empty" colSpan={Math.max(1, cols.length)}>
                  No matching notes
                </td>
              </tr>
            )}
          </tbody>
          {showFooter && (
            <tfoot>
              <tr className="db-agg">
                {cols.map((c, i) => {
                  const kind = base.aggregates[c] ?? 'none'
                  const val = aggValue(visible, c, kind)
                  return (
                    <td key={c} className="db-agg-cell">
                      {val && <span className="db-agg-val">{val}</span>}
                      {interactive && (
                        <select
                          className="db-agg-select"
                          value={kind}
                          title={i === 0 ? 'Column total' : undefined}
                          onChange={(e) => setAgg(c, e.target.value as AggKind)}
                        >
                          {AGGS.map((a) => (
                            <option key={a.kind} value={a.kind}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                      )}
                    </td>
                  )
                })}
              </tr>
            </tfoot>
          )}
        </table>
        {interactive && (
          <button className="db-new" onClick={() => newRow()}>
            ＋ New
          </button>
        )}
      </div>
    )
  }
}

function ViewBar({
  base,
  onPatch,
  groupKeys,
  dateKeys,
  dateKey,
  endDateKey,
  calOngoingToday,
  chartCategoryKeys,
  chartMetricKeys,
  effectiveChartX,
  isChartXDate,
  effectiveChartAgg,
  effectiveChartY,
  quickFilter,
  onQuickFilter,
  computedOpen,
  computedCount,
  onToggleComputed
}: {
  base: Base
  onPatch: (p: Partial<Base>) => void
  groupKeys: string[]
  dateKeys: string[]
  dateKey: string
  endDateKey: string
  calOngoingToday: boolean
  chartCategoryKeys: string[]
  chartMetricKeys: string[]
  effectiveChartX: string
  isChartXDate: boolean
  effectiveChartAgg: ChartAgg
  effectiveChartY: string
  quickFilter: string
  onQuickFilter: (q: string) => void
  computedOpen: boolean
  computedCount: number
  onToggleComputed: () => void
}): React.JSX.Element {
  const [renaming, setRenaming] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const addWrapRef = useRef<HTMLSpanElement>(null)
  const views = base.views ?? []
  const active = Math.min(base.activeView ?? 0, Math.max(0, views.length - 1))
  const replace = (b: Base): void => onPatch({ views: undefined, activeView: undefined, ...b })

  useEffect(() => {
    if (!adding) return
    const onDown = (e: MouseEvent): void => {
      if (!addWrapRef.current?.contains(e.target as Node)) setAdding(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setAdding(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [adding])

  return (
    <div className="base-viewbar">
      <div className="base-vtabs">
        {views.length > 1 &&
          views.map((v, i) =>
            renaming === i ? (
              <input
                key={v.id}
                className="base-vtab-rename"
                autoFocus
                defaultValue={v.name}
                onBlur={(e) => {
                  replace(renameView(base, i, e.currentTarget.value))
                  setRenaming(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  else if (e.key === 'Escape') setRenaming(null)
                }}
              />
            ) : (
              <span key={v.id} className={'base-vtab-wrap' + (i === active ? ' active' : '')}>
                <button
                  type="button"
                  className={'base-vtab' + (i === active ? ' active' : '')}
                  onClick={() => i !== active && replace(selectView(base, i))}
                  onDoubleClick={() => setRenaming(i)}
                  title="Double-click to rename"
                >
                  {v.name}
                </button>
                {i === active && (
                  <button
                    type="button"
                    className="base-vtab-x"
                    title="Remove this view"
                    onClick={() => replace(removeView(base, i))}
                  >
                    ✕
                  </button>
                )}
              </span>
            )
          )}
        {adding ? (
          <span className="base-vtab-menu" ref={addWrapRef}>
            {LAYOUTS.map((l) => (
              <button
                type="button"
                key={l}
                className="base-vtab"
                onClick={() => {
                  replace(addView(base, l))
                  setAdding(false)
                }}
              >
                {layoutName(l)}
              </button>
            ))}
          </span>
        ) : (
          <button
            type="button"
            className="base-vtab base-vtab-add"
            title="Add a view — the same notes, shown another way"
            onClick={() => setAdding(true)}
          >
            ＋ View
          </button>
        )}
      </div>
      <div className="base-vopts">
        <input
          className="prop-input base-quick-filter"
          type="search"
          placeholder="Filter…"
          value={quickFilter}
          onChange={(e) => onQuickFilter(e.target.value)}
        />
        <button
          type="button"
          className={'btn-sm base-fx-btn' + (computedOpen ? ' active' : '')}
          title="Manage pure Formula & Relational Rollup columns"
          onClick={onToggleComputed}
        >
          ƒ Computed{computedCount > 0 ? ` · ${computedCount}` : ''}
        </button>
        <div className="seg">
          {LAYOUTS.map((l) => (
            <button
              type="button"
              key={l}
              className={'seg-btn' + (base.layout === l ? ' active' : '')}
              onClick={() => onPatch({ layout: l as Layout })}
            >
              {layoutName(l)}
            </button>
          ))}
        </div>
        {base.layout === 'calendar' ? (
          <>
            <label className="base-vopt">
              Start
              <select className="prop-input" value={dateKey} onChange={(e) => onPatch({ dateKey: e.target.value })}>
                {dateKeys.length === 0 && <option value="">—</option>}
                {dateKeys.map((k) => (
                  <option key={k} value={k}>
                    {label(k)}
                  </option>
                ))}
              </select>
            </label>
            <label className="base-vopt">
              End
              <select
                className="prop-input"
                value={endDateKey}
                onChange={(e) => {
                  const val = e.target.value
                  onPatch({
                    endDateKey: val,
                    ...(val && base.calOngoingToday === undefined ? { calOngoingToday: true } : {})
                  })
                }}
              >
                <option value="">None (single day)</option>
                {dateKeys.map((k) => (
                  <option key={k} value={k}>
                    {label(k)}
                  </option>
                ))}
              </select>
            </label>
            {endDateKey && (
              <label
                className="base-vopt base-vopt-check"
                title="When a note has a Start date on or before today and no End date yet (e.g. a book you are still reading), span it through today"
              >
                <input
                  type="checkbox"
                  checked={calOngoingToday}
                  onChange={(e) => onPatch({ calOngoingToday: e.target.checked })}
                />
                Ongoing → Today
              </label>
            )}
          </>
        ) : base.layout === 'chart' ? (
          <>
            <label className="base-vopt">
              Chart
              <select
                className="prop-input"
                value={base.chartKind ?? 'bar'}
                onChange={(e) => onPatch({ chartKind: e.target.value as ChartKind })}
              >
                {CHART_KINDS.map((k) => (
                  <option key={k.kind} value={k.kind}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="base-vopt">
              X-axis
              <select
                className="prop-input"
                value={effectiveChartX}
                onChange={(e) => onPatch({ chartX: e.target.value })}
              >
                {chartCategoryKeys.map((k) => (
                  <option key={k} value={k}>
                    {label(k)}
                  </option>
                ))}
              </select>
            </label>
            {isChartXDate && (
              <label className="base-vopt">
                By
                <select
                  className="prop-input"
                  value={base.chartDateBucket ?? 'month'}
                  onChange={(e) => onPatch({ chartDateBucket: e.target.value as DateBucket })}
                >
                  {DATE_BUCKETS.map((b) => (
                    <option key={b.kind} value={b.kind}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="base-vopt">
              Value
              <select
                className="prop-input"
                value={effectiveChartAgg}
                onChange={(e) => {
                  const nextAgg = e.target.value as ChartAgg
                  onPatch({
                    chartAgg: nextAgg,
                    ...(nextAgg !== 'count' && !effectiveChartY && chartMetricKeys[0]
                      ? { chartY: chartMetricKeys[0] }
                      : {})
                  })
                }}
              >
                {CHART_AGGS.map((a) => (
                  <option key={a.kind} value={a.kind} disabled={a.kind !== 'count' && chartMetricKeys.length === 0}>
                    {a.label}
                  </option>
                ))}
              </select>
            </label>
            {effectiveChartAgg !== 'count' && chartMetricKeys.length > 0 && (
              <label className="base-vopt">
                of
                <select
                  className="prop-input"
                  value={effectiveChartY}
                  onChange={(e) => onPatch({ chartY: e.target.value })}
                >
                  {chartMetricKeys.map((k) => (
                    <option key={k} value={k}>
                      {label(k)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        ) : (
          <label className="base-vopt">
            Group
            <select className="prop-input" value={base.groupKey} onChange={(e) => onPatch({ groupKey: e.target.value })}>
              <option value="">{base.layout === 'board' ? 'Pick a field…' : 'None'}</option>
              {groupKeys.map((k) => (
                <option key={k} value={k}>
                  {label(k)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Computed Columns Builder (Formulas + Relational Rollups)
// ---------------------------------------------------------------------------

function renameColumnRefs(base: Base, oldName: string, newName: string): Partial<Base> {
  if (!oldName || oldName === newName) return {}
  const patch: Partial<Base> = {}
  if (base.columns.includes(oldName)) {
    patch.columns = base.columns.map((c) => (c === oldName ? newName : c))
  }
  if (base.colWidths && oldName in base.colWidths) {
    const nextW = { ...base.colWidths, [newName]: base.colWidths[oldName] }
    delete nextW[oldName]
    patch.colWidths = nextW
  }
  if (oldName in base.aggregates) {
    const nextA = { ...base.aggregates, [newName]: base.aggregates[oldName] }
    delete nextA[oldName]
    patch.aggregates = nextA
  }
  if (base.groupKey === oldName) patch.groupKey = newName
  if (base.sortKey === oldName) patch.sortKey = newName
  if (base.chartX === oldName) patch.chartX = newName
  if (base.chartY === oldName) patch.chartY = newName
  return patch
}

function formatIdentToken(key: string): string {
  return /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(key) ? key : `{${key}}`
}

function ComputedColumnsDrawer({
  base,
  onPatch,
  rows,
  parsed,
  dateKeys,
  rowKeys,
  focusCol,
  onClose
}: {
  base: Base
  onPatch: (p: Partial<Base>) => void
  rows: Row[]
  parsed: Record<string, ParsedNote>
  dateKeys: string[]
  rowKeys: string[]
  focusCol: string | null
  onClose: () => void
}): React.JSX.Element {
  const formulas = base.formulas ?? []
  const rollups = base.rollups ?? []

  const [tab, setTab] = useState<'formula' | 'rollup'>(() =>
    focusCol && rollups.some((r) => r.name === focusCol) ? 'rollup' : 'formula'
  )
  const [editFormulaIdx, setEditFormulaIdx] = useState<number | null>(() => {
    if (!focusCol) return null
    const i = formulas.findIndex((f) => f.name === focusCol)
    return i >= 0 ? i : null
  })
  const [fName, setFName] = useState('')
  const [fExpr, setFExpr] = useState('')
  const [fFormat, setFFormat] = useState<FormulaFormat>('auto')

  const [editRollupIdx, setEditRollupIdx] = useState<number | null>(() => {
    if (!focusCol) return null
    const i = rollups.findIndex((r) => r.name === focusCol)
    return i >= 0 ? i : null
  })
  const [rName, setRName] = useState('')
  const [rDir, setRDir] = useState<'forward' | 'reverse'>('reverse')
  const [rRel, setRRel] = useState('')
  const [rTarget, setRTarget] = useState('')
  const [rFn, setRFn] = useState<RollupFn>('count')

  useEffect(() => {
    if (!focusCol) return
    const fi = formulas.findIndex((f) => f.name === focusCol)
    if (fi >= 0) {
      setTab('formula')
      setEditFormulaIdx(fi)
      setFName(formulas[fi].name)
      setFExpr(formulas[fi].expr)
      setFFormat(formulas[fi].format ?? 'auto')
      return
    }
    const ri = rollups.findIndex((r) => r.name === focusCol)
    if (ri >= 0) {
      setTab('rollup')
      setEditRollupIdx(ri)
      setRName(rollups[ri].name)
      setRDir(rollups[ri].direction)
      setRRel(rollups[ri].relationKey)
      setRTarget(rollups[ri].targetKey)
      setRFn(rollups[ri].fn)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sync only when focusCol changes
  }, [focusCol])

  const vaultPropKeys = useMemo(() => {
    const s = new Set<string>()
    for (const n of Object.values(parsed)) {
      for (const k of Object.keys(n.frontmatter)) if (!k.startsWith('_')) s.add(k)
    }
    return [...s].sort()
  }, [parsed])

  // Smart starter presets tailored to the fields actually present in this base.
  const startField = useMemo(() => {
    const match = dateKeys.find((k) => /start|began|from/i.test(k)) ?? dateKeys[0] ?? 'Started'
    return formatIdentToken(match)
  }, [dateKeys])
  const endField = useMemo(() => {
    const match = dateKeys.find((k) => /end|finish|done|read|to/i.test(k)) ?? dateKeys[1] ?? 'Ended'
    return formatIdentToken(match)
  }, [dateKeys])
  const totalPagesField = useMemo(() => {
    const match = rowKeys.find((k) => /pages|total|target|goal/i.test(k)) ?? 'Pages'
    return formatIdentToken(match)
  }, [rowKeys])
  const progressPartField = useMemo(() => {
    const match = rowKeys.find((k) => /current|read|done|completed|progress/i.test(k)) ?? 'Current'
    return formatIdentToken(match)
  }, [rowKeys])

  const presets: { label: string; name: string; expr: string; format: FormulaFormat }[] = [
    {
      label: 'Reading Days',
      name: 'Reading Days',
      expr: `readingDays(${startField}, ${endField})`,
      format: 'days'
    },
    {
      label: 'Progress %',
      name: 'Progress',
      expr: `percent(${progressPartField}, ${totalPagesField}, 0)`,
      format: 'percent'
    },
    {
      label: 'Pages / Day',
      name: 'Pages / Day',
      expr: `round(${totalPagesField} / readingDays(${startField}, ${endField}), 1)`,
      format: 'number'
    },
    {
      label: 'Reading Status',
      name: 'Reading Status',
      expr: `ifs(${endField}, "Finished", ${startField}, "Reading", "To Read")`,
      format: 'auto'
    }
  ]

  const compiledPreview = useMemo(() => (fExpr.trim() ? compileFormula(fExpr) : null), [fExpr])
  const sampleRow = rows[0]
  const previewVal = useMemo(() => {
    if (!compiledPreview?.ast || !sampleRow) return undefined
    const ctx: Record<string, unknown> = {
      ...sampleRow.fm,
      ...(sampleRow.computed ?? {}),
      name: sampleRow.name,
      tags: sampleRow.tags,
      backlinks: sampleRow.backlinks
    }
    return evalCompiledFormula(compiledPreview, ctx)
  }, [compiledPreview, sampleRow])

  const resetFormulaForm = (): void => {
    setEditFormulaIdx(null)
    setFName('')
    setFExpr('')
    setFFormat('auto')
  }

  const saveFormula = (): void => {
    const name = fName.trim()
    const expr = fExpr.trim()
    if (!name || !expr) return
    const entry: FormulaDef = { name, expr, ...(fFormat !== 'auto' ? { format: fFormat } : {}) }
    if (editFormulaIdx !== null && formulas[editFormulaIdx]) {
      const oldName = formulas[editFormulaIdx].name
      const nextFormulas = formulas.map((x, i) => (i === editFormulaIdx ? entry : x))
      const renamed = renameColumnRefs(base, oldName, name)
      const cols = renamed.columns ?? base.columns
      onPatch({
        ...renamed,
        formulas: nextFormulas,
        columns: cols.includes(name) ? cols : [...cols, name]
      })
    } else {
      if (formulas.some((x) => x.name.toLowerCase() === name.toLowerCase())) return
      onPatch({
        formulas: [...formulas, entry],
        columns: base.columns.includes(name) ? base.columns : [...base.columns, name]
      })
    }
    resetFormulaForm()
  }

  const removeFormula = (idx: number): void => {
    const target = formulas[idx]
    if (!target) return
    const nextFormulas = formulas.filter((_, i) => i !== idx)
    onPatch({
      formulas: nextFormulas.length ? nextFormulas : undefined,
      columns: base.columns.filter((c) => c !== target.name)
    })
    if (editFormulaIdx === idx) resetFormulaForm()
  }

  const resetRollupForm = (): void => {
    setEditRollupIdx(null)
    setRName('')
    setRDir('reverse')
    setRRel('')
    setRTarget('')
    setRFn('count')
  }

  const saveRollup = (): void => {
    const name = rName.trim()
    if (!name) return
    if (rDir === 'forward' && !rRel.trim()) return
    const entry: RollupDef = {
      name,
      direction: rDir,
      relationKey: rRel.trim(),
      targetKey: rTarget.trim(),
      fn: rFn
    }
    if (editRollupIdx !== null && rollups[editRollupIdx]) {
      const oldName = rollups[editRollupIdx].name
      const nextRollups = rollups.map((x, i) => (i === editRollupIdx ? entry : x))
      const renamed = renameColumnRefs(base, oldName, name)
      const cols = renamed.columns ?? base.columns
      onPatch({
        ...renamed,
        rollups: nextRollups,
        columns: cols.includes(name) ? cols : [...cols, name]
      })
    } else {
      if (rollups.some((x) => x.name.toLowerCase() === name.toLowerCase())) return
      onPatch({
        rollups: [...rollups, entry],
        columns: base.columns.includes(name) ? base.columns : [...base.columns, name]
      })
    }
    resetRollupForm()
  }

  const removeRollup = (idx: number): void => {
    const target = rollups[idx]
    if (!target) return
    const nextRollups = rollups.filter((_, i) => i !== idx)
    onPatch({
      rollups: nextRollups.length ? nextRollups : undefined,
      columns: base.columns.filter((c) => c !== target.name)
    })
    if (editRollupIdx === idx) resetRollupForm()
  }

  return (
    <div className="base-computed-drawer">
      <div className="base-computed-head">
        <div className="seg">
          <button
            type="button"
            className={'seg-btn' + (tab === 'formula' ? ' active' : '')}
            onClick={() => setTab('formula')}
          >
            ƒ Formulas {formulas.length > 0 ? `(${formulas.length})` : ''}
          </button>
          <button
            type="button"
            className={'seg-btn' + (tab === 'rollup' ? ' active' : '')}
            onClick={() => setTab('rollup')}
          >
            ⇄ Rollups {rollups.length > 0 ? `(${rollups.length})` : ''}
          </button>
        </div>
        <span className="base-computed-sub">
          Pure derived columns — calculated live in this view, never written to your Markdown files.
        </span>
        <button type="button" className="btn-sm" onClick={onClose}>
          Done
        </button>
      </div>

      {tab === 'formula' ? (
        <div className="base-computed-body">
          {formulas.length > 0 && (
            <div className="base-computed-list">
              {formulas.map((f, i) => (
                <div
                  key={f.name}
                  className={'base-computed-chip' + (editFormulaIdx === i ? ' editing' : '')}
                >
                  <button
                    type="button"
                    className="base-computed-chip-main"
                    onClick={() => {
                      setEditFormulaIdx(i)
                      setFName(f.name)
                      setFExpr(f.expr)
                      setFFormat(f.format ?? 'auto')
                    }}
                  >
                    <span className="db-col-badge">ƒ</span>
                    <strong>{f.name}</strong>
                    <code>{f.expr}</code>
                  </button>
                  <button
                    type="button"
                    className="prop-del"
                    title="Delete formula column"
                    onClick={() => removeFormula(i)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="base-computed-presets">
            <span className="base-computed-label">Starter presets:</span>
            {presets.map((p) => (
              <button
                type="button"
                key={p.label}
                className="pill pill-link"
                onClick={() => {
                  if (!fName.trim() || presets.some((x) => x.name === fName)) setFName(p.name)
                  setFExpr(p.expr)
                  setFFormat(p.format)
                }}
              >
                ＋ {p.label}
              </button>
            ))}
          </div>

          <div className="base-computed-form">
            <input
              className="prop-input base-comp-name"
              placeholder="Column name (e.g. Reading Days)"
              value={fName}
              onChange={(e) => setFName(e.target.value)}
            />
            <input
              className="prop-input base-comp-expr"
              placeholder="Expression, e.g. readingDays(Started, Ended) or percent(Read, Pages)"
              value={fExpr}
              onChange={(e) => setFExpr(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && fName.trim() && fExpr.trim() && !compiledPreview?.error) {
                  e.preventDefault()
                  saveFormula()
                }
              }}
            />
            <select
              className="prop-input base-comp-fmt"
              value={fFormat}
              onChange={(e) => setFFormat(e.target.value as FormulaFormat)}
            >
              {FORMULA_FORMATS.map((fmt) => (
                <option key={fmt.kind} value={fmt.kind}>
                  {fmt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn-sm primary"
              disabled={!fName.trim() || !fExpr.trim() || !!compiledPreview?.error}
              onClick={saveFormula}
            >
              {editFormulaIdx !== null ? 'Update' : '＋ Add formula'}
            </button>
            {editFormulaIdx !== null && (
              <button type="button" className="btn-sm" onClick={resetFormulaForm}>
                Cancel
              </button>
            )}
          </div>

          {rowKeys.length > 0 && (
            <div className="base-computed-fields">
              <span className="base-computed-label">Insert field:</span>
              {['name', 'backlinks', ...rowKeys.filter((k) => k !== fName)].map((k) => (
                <button
                  type="button"
                  key={k}
                  className="base-field-pill"
                  onClick={() =>
                    setFExpr((cur) => (cur && !/[\s(,+\-*/%]$/.test(cur) ? `${cur} ${formatIdentToken(k)}` : `${cur}${formatIdentToken(k)}`))
                  }
                >
                  {k}
                </button>
              ))}
            </div>
          )}

          <div className="base-computed-foot">
            {compiledPreview?.error ? (
              <span className="base-comp-err">Syntax error: {compiledPreview.error}</span>
            ) : fExpr.trim() && sampleRow ? (
              <span className="base-comp-preview">
                Preview on <strong>{sampleRow.name}</strong>:{' '}
                <code>
                  {typeof previewVal === 'number'
                    ? formatFormulaNumber(previewVal, fFormat)
                    : previewVal === null || previewVal === undefined || previewVal === ''
                      ? '—'
                      : String(previewVal)}
                </code>
              </span>
            ) : (
              <span className="base-comp-help">
                Functions: <code>readingDays(start, end)</code>, <code>daysBetween(a, b)</code>,{' '}
                <code>percent(part, total)</code>, <code>if(cond, a, b)</code>, <code>ifs(...)</code>,{' '}
                <code>coalesce(a, b)</code>, <code>round(n, d)</code>, <code>today()</code>, <code>year(d)</code>.
                Wrap multi-word fields in <code>{'{Curly Braces}'}</code>.
              </span>
            )}
          </div>
        </div>
      ) : (
        <div className="base-computed-body">
          {rollups.length > 0 && (
            <div className="base-computed-list">
              {rollups.map((r, i) => (
                <div
                  key={r.name}
                  className={'base-computed-chip' + (editRollupIdx === i ? ' editing' : '')}
                >
                  <button
                    type="button"
                    className="base-computed-chip-main"
                    onClick={() => {
                      setEditRollupIdx(i)
                      setRName(r.name)
                      setRDir(r.direction)
                      setRRel(r.relationKey)
                      setRTarget(r.targetKey)
                      setRFn(r.fn)
                    }}
                  >
                    <span className="db-col-badge">⇄</span>
                    <strong>{r.name}</strong>
                    <code>
                      {r.direction === 'reverse' ? `← ${r.relationKey || 'any link'}` : `→ ${r.relationKey}`} ·{' '}
                      {r.fn}
                      {r.targetKey ? `(${r.targetKey})` : ''}
                    </code>
                  </button>
                  <button
                    type="button"
                    className="prop-del"
                    title="Delete rollup column"
                    onClick={() => removeRollup(i)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="base-computed-form base-rollup-form">
            <input
              className="prop-input base-comp-name"
              placeholder="Column name (e.g. Books Read)"
              value={rName}
              onChange={(e) => setRName(e.target.value)}
            />
            <select
              className="prop-input"
              value={rDir}
              onChange={(e) => setRDir(e.target.value as 'forward' | 'reverse')}
            >
              <option value="reverse">↙ Incoming links (notes pointing here)</option>
              <option value="forward">↗ Outgoing property (links on this note)</option>
            </select>
            <input
              className="prop-input"
              list="verso-rollup-rel-keys"
              placeholder={
                rDir === 'reverse' ? 'Source property (blank = any backlink)' : 'Link property (e.g. Author)'
              }
              value={rRel}
              onChange={(e) => setRRel(e.target.value)}
            />
            <datalist id="verso-rollup-rel-keys">
              {vaultPropKeys.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
            <select className="prop-input" value={rFn} onChange={(e) => setRFn(e.target.value as RollupFn)}>
              {ROLLUP_FNS.map((fn) => (
                <option key={fn.kind} value={fn.kind}>
                  {fn.label}
                </option>
              ))}
            </select>
            <input
              className="prop-input"
              list="verso-rollup-target-keys"
              placeholder={
                rFn === 'checked' || rFn === 'unchecked' || rFn === 'percent_checked'
                  ? 'Target field (blank = Markdown tasks)'
                  : 'Target field (e.g. Pages, Rating)'
              }
              value={rTarget}
              onChange={(e) => setRTarget(e.target.value)}
            />
            <datalist id="verso-rollup-target-keys">
              <option value="_tasks">Markdown tasks (- [ ])</option>
              {vaultPropKeys.map((k) => (
                <option key={k} value={k} />
              ))}
            </datalist>
            <button
              type="button"
              className="btn-sm primary"
              disabled={!rName.trim() || (rDir === 'forward' && !rRel.trim())}
              onClick={saveRollup}
            >
              {editRollupIdx !== null ? 'Update' : '＋ Add rollup'}
            </button>
            {editRollupIdx !== null && (
              <button type="button" className="btn-sm" onClick={resetRollupForm}>
                Cancel
              </button>
            )}
          </div>
          <div className="base-computed-foot">
            <span className="base-comp-help">
              Rollups aggregate across linked notes (either outgoing <code>[[Links]]</code> in a property on this note,
              or incoming notes across your vault whose property names or links to this note). Formulas can reference
              rollup columns too!
            </span>
          </div>
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Chart View Layout
// ---------------------------------------------------------------------------

interface ChartBucket {
  id: string
  label: string
  value: number
  rows: Row[]
  color: OptionColor
}

function dateBucketOf(iso: string, bucket: DateBucket): { id: string; label: string } {
  const y = iso.slice(0, 4)
  const m = Number(iso.slice(5, 7))
  if (bucket === 'year') return { id: y, label: y }
  if (bucket === 'quarter') {
    const q = Math.floor((m - 1) / 3) + 1
    return { id: `${y}-Q${q}`, label: `${y} Q${q}` }
  }
  if (bucket === 'month') {
    return { id: iso.slice(0, 7), label: `${SHORT_MONTHS[m - 1] ?? iso.slice(5, 7)} ${y}` }
  }
  return { id: iso, label: iso }
}

function ChartLayout({
  rows,
  kind,
  xKey,
  isXDate,
  dateBucket,
  agg,
  yKey,
  xColors,
  xOptions,
  yFormulaFormat,
  open
}: {
  rows: Row[]
  kind: ChartKind
  xKey: string
  isXDate: boolean
  dateBucket: DateBucket
  agg: ChartAgg
  yKey: string
  xColors: Record<string, OptionColor>
  xOptions: string[]
  yFormulaFormat?: FormulaFormat
  open: (e: { metaKey: boolean; ctrlKey: boolean }, path: string) => void
}): React.JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const buckets = useMemo<ChartBucket[]>(() => {
    const grouped = new Map<string, { label: string; rows: Row[] }>()
    const addRowToBucket = (id: string, lbl: string, r: Row): void => {
      const hit = grouped.get(id)
      if (hit) hit.rows.push(r)
      else grouped.set(id, { label: lbl, rows: [r] })
    }

    for (const r of rows) {
      if (xKey === 'tags') {
        if (r.tags.length === 0) addRowToBucket('—', 'Untagged', r)
        else for (const t of r.tags) addRowToBucket('#' + t, '#' + t, r)
        continue
      }
      const raw = cellValue(r, xKey)
      if (isXDate) {
        const d = dayOf(raw)
        if (!d) continue // exclude undated rows on date timeline charts
        const b = dateBucketOf(d, dateBucket)
        addRowToBucket(b.id, b.label, r)
        continue
      }
      const items = Array.isArray(raw) ? raw : [raw]
      let added = false
      for (const item of items) {
        if (item === undefined || item === null || item === '') continue
        const s = String(item).trim()
        if (!s) continue
        const wl = formatLinkLabel(s)
        const clean = wl ? wl.label : s
        addRowToBucket(clean, clean, r)
        added = true
      }
      if (!added) addRowToBucket('—', '—', r)
    }

    const computeMetric = (rs: Row[]): number => {
      if (agg === 'count' || !yKey) return rs.length
      const nums = numericValues(rs, yKey)
      if (nums.length === 0) return 0
      if (agg === 'sum') return nums.reduce((a, b) => a + b, 0)
      if (agg === 'avg') return nums.reduce((a, b) => a + b, 0) / nums.length
      if (agg === 'min') return Math.min(...nums)
      return Math.max(...nums)
    }

    const entries: ChartBucket[] = [...grouped.entries()].map(([id, g], idx) => ({
      id,
      label: g.label,
      value: computeMetric(g.rows),
      rows: g.rows,
      color: xColors[id] ?? OPTION_COLORS[idx % OPTION_COLORS.length]
    }))

    if (isXDate) {
      entries.sort((a, b) => a.id.localeCompare(b.id))
    } else if (xOptions.length > 0) {
      const order = new Map(xOptions.map((o, i) => [o, i]))
      entries.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999) || b.value - a.value)
    } else if (kind === 'line') {
      entries.sort((a, b) => a.id.localeCompare(b.id))
    } else {
      entries.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
    }

    // Re-seed palette order after sorting when no explicit Select colors exist.
    return entries.map((e, idx) => ({
      ...e,
      color: xColors[e.id] ?? OPTION_COLORS[idx % OPTION_COLORS.length]
    }))
  }, [rows, xKey, isXDate, dateBucket, agg, yKey, xColors, xOptions, kind])

  const formatMetric = (n: number): string => {
    if (agg === 'count') return fmtInt(n)
    if (yFormulaFormat) return formatFormulaNumber(n, yFormulaFormat)
    return fmtNum(n)
  }

  const metricTitle =
    agg === 'count' || !yKey
      ? 'Notes'
      : `${CHART_AGGS.find((a) => a.kind === agg)?.label ?? agg} of ${label(yKey)}`

  if (buckets.length === 0) {
    return (
      <div className="db-empty">
        No notes have a value for <strong>{label(xKey)}</strong> yet.
      </div>
    )
  }

  const maxVal = Math.max(1e-9, ...buckets.map((b) => Math.max(0, b.value)))
  const totalVal = buckets.reduce((s, b) => s + b.value, 0)
  const peak = buckets.reduce((best, b) => (b.value > best.value ? b : best), buckets[0])
  const activeBucket = selectedId ? buckets.find((b) => b.id === selectedId) ?? null : null

  return (
    <div className="base-chart">
      <div className="base-chart-kpis">
        <div className="base-chart-kpi">
          <span className="base-chart-kpi-lbl">
            {agg === 'avg' ? `Avg ${label(yKey)}` : `Total ${metricTitle}`}
          </span>
          <span className="base-chart-kpi-val">
            {agg === 'avg'
              ? formatMetric(buckets.reduce((s, b) => s + b.value, 0) / buckets.length)
              : formatMetric(totalVal)}
          </span>
        </div>
        <div className="base-chart-kpi">
          <span className="base-chart-kpi-lbl">Groups ({label(xKey)})</span>
          <span className="base-chart-kpi-val">{buckets.length}</span>
        </div>
        <div className="base-chart-kpi">
          <span className="base-chart-kpi-lbl">Peak</span>
          <span className="base-chart-kpi-val">
            {peak.label} <small>({formatMetric(peak.value)})</small>
          </span>
        </div>
      </div>

      {kind === 'bar' && (
        <div className="base-chart-vbar-wrap">
          <div className="base-chart-vbar">
            {buckets.slice(0, 36).map((b) => {
              const pct = Math.max(2, (Math.max(0, b.value) / maxVal) * 100)
              const isSel = activeBucket?.id === b.id
              return (
                <button
                  type="button"
                  key={b.id}
                  className={'base-vbar-col' + (isSel ? ' selected' : '')}
                  title={`${b.label}: ${formatMetric(b.value)} (${b.rows.length} note${b.rows.length === 1 ? '' : 's'}) — click to inspect`}
                  onClick={() => setSelectedId((cur) => (cur === b.id ? null : b.id))}
                >
                  <span className="base-vbar-val">{formatMetric(b.value)}</span>
                  <span className="base-vbar-track">
                    <span
                      className="base-vbar-fill"
                      style={{ height: `${pct}%`, background: `var(--oc-${b.color})` }}
                    />
                  </span>
                  <span className="base-vbar-lbl">{b.label}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {kind === 'hbar' && (
        <div className="base-chart-hbar">
          {buckets.slice(0, 40).map((b) => {
            const pct = Math.max(1.5, (Math.max(0, b.value) / maxVal) * 100)
            const isSel = activeBucket?.id === b.id
            return (
              <button
                type="button"
                key={b.id}
                className={'base-hbar-row' + (isSel ? ' selected' : '')}
                onClick={() => setSelectedId((cur) => (cur === b.id ? null : b.id))}
              >
                <span className="base-hbar-lbl" title={b.label}>
                  {b.label}
                </span>
                <span className="base-hbar-track">
                  <span
                    className="base-hbar-fill"
                    style={{ width: `${pct}%`, background: `var(--oc-${b.color})` }}
                  />
                </span>
                <span className="base-hbar-val">{formatMetric(b.value)}</span>
              </button>
            )
          })}
        </div>
      )}

      {kind === 'line' && (
        <LineChartSvg
          buckets={buckets}
          maxVal={maxVal}
          selectedId={activeBucket?.id ?? null}
          onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
          formatMetric={formatMetric}
        />
      )}

      {kind === 'donut' && (
        <DonutChartSvg
          buckets={buckets}
          total={totalVal}
          metricTitle={metricTitle}
          selectedId={activeBucket?.id ?? null}
          onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
          formatMetric={formatMetric}
        />
      )}

      {activeBucket && (
        <div className="base-chart-drill">
          <div className="base-chart-drill-head">
            <OptionChip value={activeBucket.label} color={activeBucket.color} />
            <span>
              {formatMetric(activeBucket.value)} · {activeBucket.rows.length} note
              {activeBucket.rows.length === 1 ? '' : 's'}
            </span>
            <button type="button" className="btn-sm" onClick={() => setSelectedId(null)}>
              Clear
            </button>
          </div>
          <div className="base-chart-drill-list">
            {activeBucket.rows.map((r) => {
              const cover = cellValue(r, 'cover')
              return (
                <button
                  type="button"
                  key={r.path}
                  className="base-chart-drill-item"
                  onClick={(e) => open(e, r.path)}
                >
                  {typeof cover === 'string' && (
                    <img className="base-cal-span-thumb" src={assetUrl(cover)} alt="" loading="lazy" />
                  )}
                  <span className="base-chart-drill-name">{r.name}</span>
                  {yKey && (
                    <span className="base-chart-drill-meta">
                      {formatMetric(Number(cellValue(r, yKey) ?? 0))}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

function LineChartSvg({
  buckets,
  maxVal,
  selectedId,
  onSelect,
  formatMetric
}: {
  buckets: ChartBucket[]
  maxVal: number
  selectedId: string | null
  onSelect: (id: string) => void
  formatMetric: (n: number) => string
}): React.JSX.Element {
  const W = 760
  const H = 240
  const padL = 44
  const padR = 24
  const padT = 24
  const padB = 42
  const innerW = W - padL - padR
  const innerH = H - padT - padB
  const pts = buckets.map((b, i) => {
    const x = buckets.length === 1 ? padL + innerW / 2 : padL + (i / (buckets.length - 1)) * innerW
    const y = padT + innerH - (Math.max(0, b.value) / maxVal) * innerH
    return { x, y, b }
  })
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')
  const areaPath =
    pts.length > 0
      ? `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`
      : ''
  const labelStep = Math.max(1, Math.ceil(buckets.length / 10))

  return (
    <div className="base-chart-svg-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="base-chart-line-svg" role="img">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = padT + innerH - t * innerH
          return (
            <g key={t}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} className="base-chart-gridline" />
              <text x={padL - 8} y={y + 4} textAnchor="end" className="base-chart-axis-txt">
                {formatMetric(maxVal * t)}
              </text>
            </g>
          )
        })}
        {areaPath && <path d={areaPath} className="base-chart-area" />}
        {linePath && <path d={linePath} className="base-chart-stroke" />}
        {pts.map(({ x, y, b }, i) => (
          <g
            key={b.id}
            className={'base-chart-pt' + (selectedId === b.id ? ' selected' : '')}
            onClick={() => onSelect(b.id)}
          >
            <title>{`${b.label}: ${formatMetric(b.value)}`}</title>
            <circle cx={x} cy={y} r={selectedId === b.id ? 6 : 4.2} />
            {i % labelStep === 0 && (
              <text x={x} y={H - 12} textAnchor="middle" className="base-chart-axis-txt">
                {b.label.length > 11 ? b.label.slice(0, 10) + '…' : b.label}
              </text>
            )}
          </g>
        ))}
      </svg>
    </div>
  )
}

function DonutChartSvg({
  buckets,
  total,
  metricTitle,
  selectedId,
  onSelect,
  formatMetric
}: {
  buckets: ChartBucket[]
  total: number
  metricTitle: string
  selectedId: string | null
  onSelect: (id: string) => void
  formatMetric: (n: number) => string
}): React.JSX.Element {
  const R = 74
  const C = 2 * Math.PI * R
  const safeTotal = Math.max(1e-9, buckets.reduce((s, b) => s + Math.max(0, b.value), 0))
  const top = buckets.slice(0, 12)
  let acc = 0

  return (
    <div className="base-chart-donut-layout">
      <svg viewBox="0 0 200 200" className="base-chart-donut-svg" role="img">
        <circle cx="100" cy="100" r={R} className="base-donut-bg" />
        {top.map((b) => {
          const val = Math.max(0, b.value)
          const frac = val / safeTotal
          const dash = frac * C
          const offset = -acc * C
          acc += frac
          return (
            <circle
              key={b.id}
              cx="100"
              cy="100"
              r={R}
              fill="none"
              stroke={`var(--oc-${b.color})`}
              strokeWidth={selectedId === b.id ? 26 : 22}
              strokeDasharray={`${dash} ${C}`}
              strokeDashoffset={offset}
              transform="rotate(-90 100 100)"
              className="base-donut-seg"
              onClick={() => onSelect(b.id)}
            >
              <title>{`${b.label}: ${formatMetric(b.value)} (${Math.round(frac * 100)}%)`}</title>
            </circle>
          )
        })}
        <text x="100" y="96" textAnchor="middle" className="base-donut-total">
          {formatMetric(total)}
        </text>
        <text x="100" y="114" textAnchor="middle" className="base-donut-sub">
          {metricTitle}
        </text>
      </svg>
      <div className="base-donut-legend">
        {top.map((b) => {
          const pct = Math.round((Math.max(0, b.value) / safeTotal) * 100)
          return (
            <button
              type="button"
              key={b.id}
              className={'base-donut-row' + (selectedId === b.id ? ' selected' : '')}
              onClick={() => onSelect(b.id)}
            >
              <span className="base-donut-sw" style={{ background: `var(--oc-${b.color})` }} />
              <span className="base-donut-lbl">{b.label}</span>
              <span className="base-donut-pct">{pct}%</span>
              <span className="base-donut-val">{formatMetric(b.value)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Calendar Layout (Single-Day & Multi-Day Start → End Spans)
// ---------------------------------------------------------------------------

interface SpanEntry {
  row: Row
  lo: string
  hi: string
  ongoing: boolean
  totalDays: number
  color: OptionColor
  cover: string | null
}

function CalendarLayout({
  rows,
  dateKey,
  endDateKey,
  ongoingToday,
  title,
  open,
  onMove,
  onCreate
}: {
  rows: Row[]
  dateKey: string
  endDateKey: string
  ongoingToday: boolean
  title: (r: Row) => string
  open: (e: { metaKey: boolean; ctrlKey: boolean }, path: string) => void
  onMove?: (row: Row, iso: string) => void
  onCreate?: (iso: string) => void
}): React.JSX.Element {
  const today = todayISO()
  const spanMode = !!endDateKey

  const spans = useMemo<SpanEntry[]>(() => {
    const out: SpanEntry[] = []
    for (const r of rows) {
      const s = dayOf(cellValue(r, dateKey))
      if (!s) continue
      const rawEnd = endDateKey ? dayOf(cellValue(r, endDateKey)) : null
      const ongoing = spanMode && !rawEnd && ongoingToday && s <= today
      const e = rawEnd ?? (ongoing ? today : s)
      const [lo, hi] = s <= e ? [s, e] : [e, s]
      const totalDays = Math.max(1, dayDiff(lo, hi) + 1)
      const coverRaw = cellValue(r, 'cover')
      out.push({
        row: r,
        lo,
        hi,
        ongoing,
        totalDays,
        color: hashColor(r.path),
        cover: typeof coverRaw === 'string' ? coverRaw : null
      })
    }
    out.sort((a, b) => a.lo.localeCompare(b.lo) || b.totalDays - a.totalDays || a.row.name.localeCompare(b.row.name))
    return out
  }, [rows, dateKey, endDateKey, spanMode, ongoingToday, today])

  const byDay = useMemo(() => {
    const m = new Map<string, SpanEntry[]>()
    if (spanMode) return m
    for (const sp of spans) {
      m.set(sp.lo, [...(m.get(sp.lo) ?? []), sp])
    }
    return m
  }, [spans, spanMode])

  const pickDefaultMonth = (): { year: number; month0: number } => {
    const curPrefix = today.slice(0, 7)
    const curStart = `${curPrefix}-01`
    const curEnd = `${curPrefix}-31`
    if (spans.length > 0 && !spans.some((sp) => sp.lo <= curEnd && sp.hi >= curStart)) {
      const latest = spans.reduce((best, sp) => (sp.hi > best ? sp.hi : best), spans[0].hi)
      return monthOf(latest)
    }
    return monthOf(today)
  }

  const [ym, setYm] = useState(pickDefaultMonth)

  // Re-focus calendar month if user switches Start/End field and current month has 0 items.
  useEffect(() => {
    if (spans.length === 0) return
    const mStr = `${ym.year}-${String(ym.month0 + 1).padStart(2, '0')}`
    const mStart = `${mStr}-01`
    const mEnd = `${mStr}-31`
    if (!spans.some((sp) => sp.lo <= mEnd && sp.hi >= mStart)) {
      const latest = spans.reduce((best, sp) => (sp.hi > best ? sp.hi : best), spans[0].hi)
      setYm(monthOf(latest))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only re-center when date field selection changes
  }, [dateKey, endDateKey])

  const [over, setOver] = useState<string | null>(null)
  const weeks = monthGrid(ym.year, ym.month0)
  const undated = rows.length - spans.length
  const step = (n: number): void =>
    setYm(({ year, month0 }) => {
      const d = new Date(year, month0 + n, 1)
      return { year: d.getFullYear(), month0: d.getMonth() }
    })
  const inMonth = (iso: string): boolean => Number(iso.slice(5, 7)) - 1 === ym.month0

  return (
    <div className="base-cal">
      <div className="base-cal-head">
        <button className="btn-sm" onClick={() => step(-1)} title="Previous month">
          ‹
        </button>
        <span className="base-cal-title">{monthLabel(ym.year, ym.month0)}</span>
        <button className="btn-sm" onClick={() => step(1)} title="Next month">
          ›
        </button>
        <button className="btn-sm" onClick={() => setYm(monthOf(today))}>
          Today
        </button>
        {spanMode && (
          <span className="base-cal-range-badge">
            {label(dateKey)} → {label(endDateKey)}
          </span>
        )}
        {undated > 0 && <span className="base-cal-undated">{undated} without a {label(dateKey)}</span>}
      </div>

      {!spanMode ? (
        <div className="base-cal-grid">
          {WEEKDAY_INITIALS.map((d, i) => (
            <div key={'h' + i} className="base-cal-dow">
              {d}
            </div>
          ))}
          {weeks.flat().map((iso) => (
            <div
              key={iso}
              className={
                'base-cal-day' +
                (inMonth(iso) ? '' : ' out') +
                (iso === today ? ' today' : '') +
                (over === iso ? ' drop-target' : '')
              }
              onDragOver={(e) => {
                if (!onMove) return
                e.preventDefault()
                setOver(iso)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                  setOver((o) => (o === iso ? null : o))
                }
              }}
              onDrop={(e) => {
                e.preventDefault()
                setOver(null)
                const p = e.dataTransfer.getData('text/path')
                const r = rows.find((x) => x.path === p)
                if (r && onMove) onMove(r, iso)
              }}
            >
              <div className="base-cal-num">
                {Number(iso.slice(8))}
                {onCreate && (
                  <button className="base-cal-add" title={`New note on ${iso}`} onClick={() => onCreate(iso)}>
                    ＋
                  </button>
                )}
              </div>
              {(byDay.get(iso) ?? []).map((sp) => (
                <div
                  key={sp.row.path}
                  className="base-cal-item"
                  draggable={!!onMove}
                  onDragStart={(e) => e.dataTransfer.setData('text/path', sp.row.path)}
                  onClick={(e) => open(e, sp.row.path)}
                  title={sp.row.path}
                >
                  {sp.cover && (
                    <img className="base-cal-span-thumb" src={assetUrl(sp.cover)} alt="" loading="lazy" />
                  )}
                  <span className="base-cal-item-txt">{title(sp.row)}</span>
                </div>
              ))}
            </div>
          ))}
        </div>
      ) : (
        <div className="base-cal-span-grid">
          <div className="base-cal-dow-row">
            {WEEKDAY_INITIALS.map((d, i) => (
              <div key={'h' + i} className="base-cal-dow">
                {d}
              </div>
            ))}
          </div>
          {weeks.map((weekDays) => {
            const wStart = weekDays[0]
            const wEnd = weekDays[6]
            const overlapping = spans.filter((sp) => sp.lo <= wEnd && sp.hi >= wStart)

            // Greedy horizontal lane packing so multi-day spans stay level across days.
            const laneEndCols: number[] = []
            const placed = overlapping.map((sp) => {
              const startCol = sp.lo <= wStart ? 0 : weekDays.indexOf(sp.lo)
              const endCol = sp.hi >= wEnd ? 6 : weekDays.indexOf(sp.hi)
              let lane = laneEndCols.findIndex((lastEnd) => lastEnd < startCol)
              if (lane < 0) {
                lane = laneEndCols.length
                laneEndCols.push(endCol)
              } else {
                laneEndCols[lane] = endCol
              }
              return {
                sp,
                startCol: Math.max(0, startCol),
                endCol: Math.max(0, endCol),
                lane,
                startsHere: sp.lo >= wStart,
                endsHere: sp.hi <= wEnd
              }
            })

            return (
              <div className="base-cal-week" key={wStart}>
                <div className="base-cal-week-bg">
                  {weekDays.map((iso) => (
                    <div
                      key={iso}
                      className={
                        'base-cal-bg-cell' +
                        (inMonth(iso) ? '' : ' out') +
                        (iso === today ? ' today' : '') +
                        (over === iso ? ' drop-target' : '')
                      }
                      onDragOver={(e) => {
                        if (!onMove) return
                        e.preventDefault()
                        setOver(iso)
                      }}
                      onDragLeave={(e) => {
                        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                          setOver((o) => (o === iso ? null : o))
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        setOver(null)
                        const p = e.dataTransfer.getData('text/path')
                        const r = rows.find((x) => x.path === p)
                        if (r && onMove) onMove(r, iso)
                      }}
                    />
                  ))}
                </div>

                <div className="base-cal-week-nums">
                  {weekDays.map((iso) => (
                    <div
                      key={iso}
                      className={
                        'base-cal-num-cell' +
                        (inMonth(iso) ? '' : ' out') +
                        (iso === today ? ' today' : '')
                      }
                    >
                      <span>{Number(iso.slice(8))}</span>
                      {onCreate && (
                        <button
                          className="base-cal-add"
                          title={`New note starting ${iso}`}
                          onClick={() => onCreate(iso)}
                        >
                          ＋
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="base-cal-week-lanes">
                  {placed.map(({ sp, startCol, endCol, lane, startsHere, endsHere }) => (
                    <div
                      key={sp.row.path}
                      className={
                        'base-cal-span' +
                        (startsHere ? ' cap-start' : ' cont-left') +
                        (endsHere ? ' cap-end' : ' cont-right') +
                        (sp.ongoing ? ' ongoing' : '')
                      }
                      style={
                        {
                          gridColumn: `${startCol + 1} / ${endCol + 2}`,
                          gridRow: lane + 1,
                          '--span-c': `var(--oc-${sp.color})`
                        } as React.CSSProperties
                      }
                      draggable={!!onMove}
                      onDragStart={(e) => e.dataTransfer.setData('text/path', sp.row.path)}
                      onClick={(e) => open(e, sp.row.path)}
                      title={`${title(sp.row)}\n${sp.lo} → ${sp.ongoing ? `${sp.hi} (ongoing)` : sp.hi} · ${sp.totalDays} day${sp.totalDays === 1 ? '' : 's'}`}
                    >
                      {!startsHere && <span className="base-cal-cont-mark">‹</span>}
                      {startsHere && sp.cover && (
                        <img className="base-cal-span-thumb" src={assetUrl(sp.cover)} alt="" loading="lazy" />
                      )}
                      <span className="base-cal-span-title">{title(sp.row)}</span>
                      {endsHere && (
                        <span className="base-cal-span-days">
                          {sp.ongoing ? `${sp.totalDays}d+` : `${sp.totalDays}d`}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

function parseBaseArgs(raw: string): { name: string; limit?: number; layout?: Layout } {
  const nameParts: string[] = []
  let limit: number | undefined
  let layout: Layout | undefined
  for (const tok of raw.trim().split(/\s+/)) {
    const m = tok.match(/^(\w+):(.+)$/)
    if (m && m[1].toLowerCase() === 'limit') {
      const n = parseInt(m[2], 10)
      if (n > 0) limit = n
    } else if (m && m[1].toLowerCase() === 'layout' && (LAYOUTS as string[]).includes(m[2])) {
      layout = m[2] as Layout
    } else if (!m) {
      nameParts.push(tok)
    }
  }
  return { name: nameParts.join(' '), limit, layout }
}

export function BaseEmbed({ raw }: { raw: string }): React.JSX.Element {
  const bases = useStore((s) => s.bases)
  const openNote = useStore((s) => s.openNote)
  const openInSidePane = useStore((s) => s.openInSidePane)
  const previewInSidePane = useStore((s) => s.previewInSidePane)
  const openBase = useStore((s) => s.openBase)
  const openView = useStore((s) => s.openView)
  const { name, limit, layout } = parseBaseArgs(raw)

  const base = bases.find((b) => b.name.toLowerCase() === name.toLowerCase())
  if (!base) {
    return (
      <div className="base-embed base-embed-missing">
        Base &ldquo;{name || '?'}&rdquo; not found. Create it on the{' '}
        <span className="base-embed-link" onClick={() => openView('database')}>
          Bases
        </span>{' '}
        page.
      </div>
    )
  }
  const effective = layout ? { ...base, layout } : base
  return (
    <div className="base-embed">
      <div className="base-embed-head">
        <span className="base-embed-name" onClick={() => openBase(base.id)} title="Open this base">
          ▦ {base.name}
        </span>
        {limit ? <span className="base-embed-sub">top {limit}</span> : null}
      </div>
      <BaseView
        base={effective}
        openNote={openNote}
        openInSide={previewInSidePane}
        addSidePane={openInSidePane}
        limit={limit}
      />
    </div>
  )
}
