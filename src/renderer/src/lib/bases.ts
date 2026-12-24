/**
 * A "base" is a saved, configurable view over the vault's notes (à la Obsidian
 * Bases): filter by folder/tag and ad-hoc property rules, choose columns, sort,
 * add pure computed formula or relational rollup columns, and show as a table,
 * gallery, board, calendar, or chart — several saved views per base.
 * Definitions persist in the vault's `.verso/bases.json` (and Supertag `_view`).
 */
export type FilterOp = 'contains' | 'is' | 'is not' | '>' | '<' | '>=' | '<=' | 'exists' | 'empty'

export interface Filter {
  /** Column/property key to test. */
  key: string
  op: FilterOp
  /** Comparison value (ignored for exists/empty). */
  value: string
}

/** Footer aggregation kinds applied per numeric column. */
export type AggKind = 'none' | 'sum' | 'avg' | 'min' | 'max' | 'count'

export type FormulaFormat = 'auto' | 'number' | 'percent' | 'days' | 'currency'

export interface FormulaDef {
  /** Display / column key name (e.g. 'Reading Days', 'Progress'). */
  name: string
  /** Pure expression (e.g. 'readingDays(Started, Ended)' or 'percent(Read, Pages)'). */
  expr: string
  /** Optional display formatting for numeric results. */
  format?: FormulaFormat
}

export type RollupFn =
  | 'count'
  | 'values'
  | 'sum'
  | 'avg'
  | 'min'
  | 'max'
  | 'earliest'
  | 'latest'
  | 'checked'
  | 'unchecked'
  | 'percent_checked'

export interface RollupDef {
  /** Display / column key name (e.g. 'Books', 'Tasks Done %'). */
  name: string
  /** 'forward' follows a link/list property on THIS note;
   *  'reverse' finds vault notes whose `relationKey` (or any link when '') points to THIS note. */
  direction: 'forward' | 'reverse'
  /** Property holding `[[Target]]` links ('' allowed for reverse = any incoming backlink). */
  relationKey: string
  /** Property on target notes to aggregate ('' for note count/links, '_tasks' for markdown checkboxes). */
  targetKey: string
  /** Aggregation function over target notes. */
  fn: RollupFn
}

export type ChartKind = 'bar' | 'hbar' | 'line' | 'donut'
export type DateBucket = 'day' | 'month' | 'quarter' | 'year'
export type ChartAgg = 'count' | 'sum' | 'avg' | 'min' | 'max'

export interface Base {
  id: string
  name: string
  /** Path prefix filter ('' = all notes). */
  folder: string
  /** Required tag ('' = any). */
  tag: string
  /** Ad-hoc property filters (all must pass). */
  filters: Filter[]
  /** Column keys — built-ins 'name'/'cover'/'tags'/'backlinks', frontmatter keys, and computed columns. */
  columns: string[]
  /** Optional custom column widths in pixels, keyed by column name. */
  colWidths?: Record<string, number>
  /** Column key to group rows by ('' = no grouping). */
  groupKey: string
  /** Footer aggregate per column key (sum/avg/min/max/count). */
  aggregates: Record<string, AggKind>
  sortKey: string
  sortDir: 'asc' | 'desc'
  layout: Layout
  /** Calendar layout: start date property that places a note on a day ('' = first date column). */
  dateKey?: string
  /** Calendar layout: optional end date property for multi-day span bars ('' = single day). */
  endDateKey?: string
  /** Calendar layout: when true and endDateKey is set, notes with a start date <= today and empty end date span through today. */
  calOngoingToday?: boolean
  /** Chart layout settings (mirrored per view tab). */
  chartKind?: ChartKind
  chartX?: string
  chartDateBucket?: DateBucket
  chartY?: string
  chartAgg?: ChartAgg
  /** Base-wide pure computed formula columns (never written into note files). */
  formulas?: FormulaDef[]
  /** Base-wide relational rollup columns over linked or backlinking notes. */
  rollups?: RollupDef[]
  /** Saved views (tabs). Absent until a second view is added — a one-view base is
   *  just its top-level fields. When present, the top-level view fields MIRROR the
   *  active view, so anything that reads `base.layout` etc. sees the current tab. */
  views?: BaseViewDef[]
  activeView?: number
}

export type Layout = 'table' | 'gallery' | 'board' | 'calendar' | 'chart'
export const LAYOUTS: Layout[] = ['table', 'gallery', 'board', 'calendar', 'chart']

/** The per-view part of a base: how the SAME rows are shown. Filters, columns,
 *  formulas, and rollups stay base-wide, so every view of one base shares its data model. */
export interface BaseViewDef {
  id: string
  name: string
  layout: Layout
  groupKey: string
  sortKey: string
  sortDir: 'asc' | 'desc'
  dateKey?: string
  endDateKey?: string
  calOngoingToday?: boolean
  chartKind?: ChartKind
  chartX?: string
  chartDateBucket?: DateBucket
  chartY?: string
  chartAgg?: ChartAgg
}

const VIEW_KEYS = [
  'layout',
  'groupKey',
  'sortKey',
  'sortDir',
  'dateKey',
  'endDateKey',
  'calOngoingToday',
  'chartKind',
  'chartX',
  'chartDateBucket',
  'chartY',
  'chartAgg'
] as const

export const layoutName = (l: Layout): string => l.charAt(0).toUpperCase() + l.slice(1)

function shortId(): string {
  return typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().slice(0, 8) : String(Math.random()).slice(2, 10)
}

function viewFrom(b: Base, name?: string): BaseViewDef {
  return {
    id: shortId(),
    name: name ?? layoutName(b.layout),
    layout: b.layout,
    groupKey: b.groupKey,
    sortKey: b.sortKey,
    sortDir: b.sortDir,
    ...(b.dateKey ? { dateKey: b.dateKey } : {}),
    ...(b.endDateKey !== undefined ? { endDateKey: b.endDateKey } : {}),
    ...(b.calOngoingToday !== undefined ? { calOngoingToday: b.calOngoingToday } : {}),
    ...(b.chartKind ? { chartKind: b.chartKind } : {}),
    ...(b.chartX !== undefined ? { chartX: b.chartX } : {}),
    ...(b.chartDateBucket ? { chartDateBucket: b.chartDateBucket } : {}),
    ...(b.chartY !== undefined ? { chartY: b.chartY } : {}),
    ...(b.chartAgg ? { chartAgg: b.chartAgg } : {})
  }
}

/**
 * Apply a patch, routing view-level keys into the active view too. Returns the
 * whole new base — callers hand that to whatever persists it.
 */
export function patchBase(b: Base, p: Partial<Base>): Base {
  const next = { ...b, ...p }
  if (b.views?.length) {
    const i = Math.min(b.activeView ?? 0, b.views.length - 1)
    const vp: Partial<BaseViewDef> = {}
    for (const k of VIEW_KEYS) if (k in p) (vp as Record<string, unknown>)[k] = p[k]
    if (Object.keys(vp).length && !('views' in p)) next.views = b.views.map((v, j) => (j === i ? { ...v, ...vp } : v))
  }
  return next
}

/** Switch tabs: the chosen view's fields become the top-level mirror. */
export function selectView(b: Base, i: number): Base {
  const v = b.views?.[i]
  if (!v) return b
  return {
    ...b,
    activeView: i,
    layout: v.layout,
    groupKey: v.groupKey,
    sortKey: v.sortKey,
    sortDir: v.sortDir,
    dateKey: v.dateKey,
    endDateKey: v.endDateKey,
    calOngoingToday: v.calOngoingToday,
    chartKind: v.chartKind,
    chartX: v.chartX,
    chartDateBucket: v.chartDateBucket,
    chartY: v.chartY,
    chartAgg: v.chartAgg
  }
}

/** Add a view tab with the given layout (the first add also captures the current
 *  setup as view 1, so nothing the base already showed is lost). */
export function addView(b: Base, layout: Layout): Base {
  const views = b.views?.length ? b.views : [viewFrom(b)]
  const taken = new Set(views.map((v) => v.name))
  let name = layoutName(layout)
  for (let n = 2; taken.has(name); n++) name = `${layoutName(layout)} ${n}`
  const nv: BaseViewDef = { ...viewFrom({ ...b, layout }), name }
  return selectView({ ...b, views: [...views, nv] }, views.length)
}

export function removeView(b: Base, i: number): Base {
  if (!b.views || b.views.length <= 1) return b
  const views = b.views.filter((_, j) => j !== i)
  const active = Math.min(Math.max(0, (b.activeView ?? 0) - (i <= (b.activeView ?? 0) ? 1 : 0)), views.length - 1)
  // Back to one view: drop the tab machinery, keep its settings at top level.
  if (views.length === 1) {
    const { views: _v, activeView: _a, ...rest } = selectView({ ...b, views }, 0)
    void _v
    void _a
    return rest
  }
  return selectView({ ...b, views }, active)
}

export function renameView(b: Base, i: number, name: string): Base {
  if (!b.views) return b
  return { ...b, views: b.views.map((v, j) => (j === i ? { ...v, name: name.trim() || v.name } : v)) }
}

/** Legacy localStorage key — read once to migrate old bases into the vault file. */
const LEGACY_KEY = 'verso-bases'

/** Coerce stored JSON into a Base[], backfilling fields added over time. */
export function normalizeBases(raw: unknown): Base[] {
  if (!Array.isArray(raw)) return []
  return raw.map((b) => {
    const base: Base = { filters: [], layout: 'table', groupKey: '', aggregates: {}, sortKey: 'name', sortDir: 'asc', columns: ['name'], ...b }
    if (base.views && (!Array.isArray(base.views) || base.views.length === 0)) delete base.views
    if (base.formulas && !Array.isArray(base.formulas)) delete base.formulas
    if (base.rollups && !Array.isArray(base.rollups)) delete base.rollups
    return base.views ? selectView(base, Math.min(base.activeView ?? 0, base.views.length - 1)) : base
  })
}

/** Bases previously saved in localStorage (used only for the one-time migration). */
export function legacyLocalBases(): Base[] {
  try {
    return normalizeBases(JSON.parse(localStorage.getItem(LEGACY_KEY) ?? 'null'))
  } catch {
    return []
  }
}

export function clearLegacyLocalBases(): void {
  try {
    localStorage.removeItem(LEGACY_KEY)
  } catch {
    /* ignore */
  }
}

export function newBase(name: string): Base {
  return {
    id: shortId(),
    name,
    folder: '',
    tag: '',
    filters: [],
    columns: ['name', 'tags', 'backlinks'],
    groupKey: '',
    aggregates: {},
    sortKey: 'name',
    sortDir: 'asc',
    layout: 'table'
  }
}

/** Evaluate one filter rule against a cell value. */
export function passesFilter(value: unknown, f: Filter): boolean {
  const present = value !== undefined && value !== null && value !== ''
  if (f.op === 'exists') return present
  if (f.op === 'empty') return !present
  const s = String(value ?? '').toLowerCase()
  const fv = f.value.trim().toLowerCase()
  if (f.op === 'contains') return s.includes(fv)
  if (f.op === 'is') return s === fv
  if (f.op === 'is not') return s !== fv
  // An ordered comparison against nothing matches nothing (Number('') is 0, which
  // would otherwise make `rating > <empty>` match every rated row).
  if (!fv) return false
  // Ordered comparison: numeric when both parse as numbers, else lexicographic
  // (which sorts ISO dates YYYY-MM-DD correctly, and year-prefixes too).
  const an = Number(value)
  const bn = Number(f.value)
  const numeric = !Number.isNaN(an) && !Number.isNaN(bn) && String(value).trim() !== ''
  const a: number | string = numeric ? an : s
  const b: number | string = numeric ? bn : fv
  if (f.op === '>') return a > b
  if (f.op === '<') return a < b
  if (f.op === '>=') return a >= b
  if (f.op === '<=') return a <= b
  return true
}
