/**
 * Everything a Base works out before drawing: rows, cells, groups, chart buckets
 * and calendar spans.
 *
 * No React, and separate from the views on purpose: BOTH the Bases screen and the
 * reader's inline `{{base …}}` embed need it. Filtering, formulas and rollups come
 * from the shared libs; the rest mirrors the desktop's BaseView so one base shows the
 * same rows, in the same order, on both.
 */
import type { ParsedNote } from '@shared/types'
import { passesFilter, type AggKind, type Base, type DateBucket, type FormulaDef, type RollupDef } from '@vlib/bases'
import { computeBaseColumns, formatFormulaNumber } from '@vlib/formulas'
import { splitWikiLink } from '@vlib/links'
import { OPTION_COLORS, optionColors, type OptionColor } from '@vlib/propColors'
import { propSchemasFor } from '@vlib/propSchema'
import { normTag } from '@vlib/supertags'
import type { VaultIndex } from '@vlib/vault'
import { noteCoverOf } from './cover'

export interface Row {
  path: string
  name: string
  tags: string[]
  backlinks: number
  fm: Record<string, unknown>
  computed: Record<string, unknown>
}

export const BUILTIN_KEYS = ['name', 'backlinks', 'tags', 'cover']

export function cellValue(r: Row, key: string): unknown {
  if (key === 'name') return r.name
  if (key === 'backlinks') return r.backlinks
  if (key === 'tags') return r.tags.join(', ')
  if (key === 'cover') return noteCoverOf(r.fm) ?? undefined
  return key in r.computed ? r.computed[key] : r.fm[key]
}

export function baseRows(
  base: Base,
  parsed: Record<string, ParsedNote>,
  index: VaultIndex
): { rows: Row[]; errors: Record<string, string> } {
  const notes = Object.values(parsed)
    .filter((n) => !base.folder || n.path === base.folder || n.path.startsWith(base.folder + '/'))
    .filter((n) => !base.tag || n.tags.some((t) => normTag(t) === normTag(base.tag)))
  const { valuesByPath, errorsByCol } = computeBaseColumns(notes, base.formulas, base.rollups, parsed, index)
  const rows = notes
    .map((n) => ({
      path: n.path,
      name: n.name,
      tags: n.tags,
      backlinks: index.backlinkCount(n.path),
      fm: n.frontmatter,
      computed: valuesByPath.get(n.path) ?? {}
    }))
    .filter((r) => base.filters.every((f) => passesFilter(cellValue(r, f.key), f)))
  const dir = base.sortDir === 'desc' ? -1 : 1
  const key = base.sortKey || 'name'
  rows.sort((a, b) => {
    const va = cellValue(a, key)
    const vb = cellValue(b, key)
    const na = va === null || va === undefined
    const nb = vb === null || vb === undefined
    // A missing number sinks whichever way the column is sorted.
    if ((typeof va === 'number' || typeof vb === 'number') && na !== nb) return na ? 1 : -1
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir
    return String(va ?? '').localeCompare(String(vb ?? '')) * dir
  })
  return { rows, errors: errorsByCol }
}

export interface Computed {
  formula?: FormulaDef
  rollup?: RollupDef
}
export function computedColumns(base: Base): Record<string, Computed> {
  const out: Record<string, Computed> = {}
  for (const r of base.rollups ?? []) if (r.name) out[r.name] = { rollup: r }
  for (const f of base.formulas ?? []) if (f.name) out[f.name] = { formula: f }
  return out
}

/** `[[Path/Note|Alias]]` → what to show and where it goes; null for anything else. */
export function linkLabel(s: string): { target: string; label: string } | null {
  const m = s.trim().match(/^\[\[([^\]\n]+)\]\]$/)
  if (!m) return null
  const { linkPart, alias } = splitWikiLink(m[1])
  return { target: linkPart, label: alias ?? linkPart.split('#')[0].split('/').pop() ?? linkPart }
}

/** A Select property's options in their defined order, plus their colours. */
export function selectOf(
  rows: Row[],
  key: string,
  parsed: Record<string, ParsedNote>
): { options: string[]; colors: Record<string, OptionColor> } {
  for (const r of rows) {
    const all = r.fm._options as Record<string, unknown> | undefined
    const mine = all && typeof all === 'object' ? all[key] : undefined
    if (Array.isArray(mine) && mine.length) return { options: mine.map(String), colors: optionColors(r.fm, key) }
  }
  const schema = propSchemasFor(parsed)[key]
  return { options: schema?.options ?? [], colors: schema?.colors ?? {} }
}

export function groupRows(rows: Row[], key: string, options: string[] = []): { key: string; rows: Row[] }[] {
  const by = new Map<string, Row[]>()
  for (const r of rows) {
    const raw = cellValue(r, key)
    const k = (Array.isArray(raw) ? raw.join(', ') : String(raw ?? '')) || '—'
    const hit = by.get(k)
    if (hit) hit.push(r)
    else by.set(k, [r])
  }
  const rest = [...by.keys()].filter((k) => !options.includes(k)).sort((a, b) => a.localeCompare(b))
  return [...options, ...rest].map((k) => ({ key: k, rows: by.get(k) ?? [] }))
}

// ---------- numbers ----------

export const fmtNum = (n: number): string => n.toLocaleString('en-US', { maximumFractionDigits: 2 })

function numbers(rows: Row[], key: string): number[] {
  return rows
    .map((r) => cellValue(r, key))
    .filter((v) => v !== '' && v !== undefined && v !== null)
    .map(Number)
    .filter((n) => !Number.isNaN(n))
}

function reduce(nums: number[], kind: string): number {
  if (kind === 'min') return Math.min(...nums)
  if (kind === 'max') return Math.max(...nums)
  const sum = nums.reduce((a, b) => a + b, 0)
  return kind === 'avg' ? sum / nums.length : sum
}

export function aggregate(rows: Row[], key: string, kind: AggKind): string {
  if (kind === 'none') return ''
  if (kind === 'count') {
    return fmtNum(
      rows.filter((r) => {
        const v = cellValue(r, key)
        return v !== '' && v !== undefined && v !== null && !(Array.isArray(v) && !v.length)
      }).length
    )
  }
  const nums = numbers(rows, key)
  return nums.length ? fmtNum(reduce(nums, kind)) : '—'
}

// ---------- dates ----------

export function dayOf(v: unknown): string | null {
  const s = v instanceof Date ? v.toISOString() : typeof v === 'string' ? v.trim() : ''
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null
}

export function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000)
}

export function dateKeys(rows: Row[]): string[] {
  const keys = new Set<string>()
  for (const r of rows) {
    const types = (r.fm._types ?? {}) as Record<string, unknown>
    for (const [k, v] of Object.entries(r.fm)) if (!k.startsWith('_') && (types[k] === 'date' || dayOf(v))) keys.add(k)
    for (const [k, v] of Object.entries(r.computed)) if (dayOf(v)) keys.add(k)
  }
  return [...keys].sort()
}

export interface Span {
  row: Row
  lo: string
  hi: string
  ongoing: boolean
  days: number
  color: OptionColor
}

function hashColor(s: string): OptionColor {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return OPTION_COLORS[(h >>> 0) % OPTION_COLORS.length]
}

export function calendarSpans(rows: Row[], base: Base, today: string): { spans: Span[]; startKey: string; endKey: string } {
  const keys = dateKeys(rows)
  const startKey = base.dateKey && keys.includes(base.dateKey) ? base.dateKey : (keys[0] ?? '')
  const endKey = base.endDateKey && keys.includes(base.endDateKey) ? base.endDateKey : ''
  const spans: Span[] = []
  for (const row of rows) {
    const s = startKey ? dayOf(cellValue(row, startKey)) : null
    if (!s) continue
    const end = endKey ? dayOf(cellValue(row, endKey)) : null
    const ongoing = !!endKey && !end && base.calOngoingToday !== false && s <= today
    const e = end ?? (ongoing ? today : s)
    const [lo, hi] = s <= e ? [s, e] : [e, s]
    spans.push({ row, lo, hi, ongoing, days: dayDiff(lo, hi) + 1, color: hashColor(row.path) })
  }
  spans.sort((a, b) => a.lo.localeCompare(b.lo) || b.days - a.days || a.row.name.localeCompare(b.row.name))
  return { spans, startKey, endKey }
}

/** Pack a week's spans into lanes so each bar stays level across its days. */
export function weekLanes(spans: Span[], week: string[]): { span: Span; from: number; to: number; lane: number }[] {
  const ends: number[] = []
  return spans
    .filter((s) => s.lo <= week[6] && s.hi >= week[0])
    .map((span) => {
      const from = span.lo <= week[0] ? 0 : week.indexOf(span.lo)
      const to = span.hi >= week[6] ? 6 : week.indexOf(span.hi)
      let lane = ends.findIndex((e) => e < from)
      if (lane < 0) lane = ends.length
      ends[lane] = to
      return { span, from, to, lane }
    })
}

// ---------- charts ----------

export interface Bucket {
  id: string
  label: string
  value: number
  rows: Row[]
  color: OptionColor
}
export interface Chart {
  xKey: string
  metric: string
  buckets: Bucket[]
  format: (n: number) => string
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
function bucketOf(iso: string, by: DateBucket): [string, string] {
  const y = iso.slice(0, 4)
  const m = Number(iso.slice(5, 7))
  if (by === 'year') return [y, y]
  if (by === 'quarter') return [`${y}-Q${Math.ceil(m / 3)}`, `${y} Q${Math.ceil(m / 3)}`]
  if (by === 'month') return [iso.slice(0, 7), `${MONTHS[m - 1]} ${y}`]
  return [iso, iso]
}

export function chartOf(rows: Row[], base: Base, parsed: Record<string, ParsedNote>): Chart {
  const comp = computedColumns(base)
  const own = new Set<string>([...Object.keys(comp)])
  for (const r of rows) for (const k of Object.keys(r.fm)) if (!k.startsWith('_')) own.add(k)
  const keys = [...new Set([...base.columns, ...[...own].sort(), 'tags'])].filter((k) => k !== 'cover' && k !== 'name')
  const dates = dateKeys(rows)
  const xKey =
    [base.chartX, base.groupKey].find((k) => k && keys.includes(k)) ??
    keys.find((k) => !dates.includes(k) && k !== 'backlinks') ??
    dates[0] ??
    'tags'
  const isDate = dates.includes(xKey)

  const agg = base.chartAgg ?? 'count'
  const numeric = [...new Set([...keys, 'backlinks'])].filter(
    (k) =>
      k !== 'tags' &&
      (k === 'backlinks' ||
        !!comp[k] ||
        rows.some((r) => {
          const v = cellValue(r, k)
          return typeof v === 'number' || (typeof v === 'string' && !!v.trim() && !dayOf(v) && !Number.isNaN(Number(v)))
        }))
  )
  const yKey = agg === 'count' ? '' : base.chartY && numeric.includes(base.chartY) ? base.chartY : (numeric[0] ?? '')

  const by = new Map<string, { label: string; rows: Row[] }>()
  const put = (id: string, label: string, r: Row): void => {
    const hit = by.get(id)
    if (hit) hit.rows.push(r)
    else by.set(id, { label, rows: [r] })
  }
  for (const r of rows) {
    if (xKey === 'tags') {
      if (!r.tags.length) put('—', 'Untagged', r)
      for (const t of r.tags) put('#' + t, '#' + t, r)
      continue
    }
    const raw = cellValue(r, xKey)
    if (isDate) {
      const d = dayOf(raw)
      if (d) put(...bucketOf(d, base.chartDateBucket ?? 'month'), r)
      continue
    }
    const items = (Array.isArray(raw) ? raw : [raw]).map((v) => String(v ?? '').trim()).filter(Boolean)
    if (!items.length) put('—', '—', r)
    for (const s of items) {
      const name = linkLabel(s)?.label ?? s
      put(name, name, r)
    }
  }

  const { options, colors } = selectOf(rows, xKey, parsed)
  const rank = (id: string): number => (options.includes(id) ? options.indexOf(id) : 999)
  const value = (rs: Row[]): number => {
    if (!yKey) return rs.length
    const nums = numbers(rs, yKey)
    return nums.length ? reduce(nums, agg) : 0
  }
  const buckets = [...by.entries()]
    .map(([id, g]) => ({ id, label: g.label, value: value(g.rows), rows: g.rows }))
    .sort((a, b) => {
      if (isDate || (base.chartKind === 'line' && !options.length)) return a.id.localeCompare(b.id)
      return rank(a.id) - rank(b.id) || b.value - a.value || a.label.localeCompare(b.label)
    })
    .map((b, i) => ({ ...b, color: colors[b.id] ?? OPTION_COLORS[i % OPTION_COLORS.length] }))

  const names: Record<string, string> = { sum: 'Total', avg: 'Average', min: 'Lowest', max: 'Highest' }
  const format = comp[yKey]?.formula?.format
  return {
    xKey,
    metric: yKey ? `${names[agg]} ${yKey}` : 'Notes',
    buckets,
    format: (n) => (format ? formatFormulaNumber(n, format) : fmtNum(n))
  }
}
