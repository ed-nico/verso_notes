/** A Base's rows as a table, gallery, board, calendar or chart. Read-only on the phone:
 *  switching tabs here never rewrites the vault's bases.json. */
import { Fragment, useMemo, useState } from 'react'
import { LAYOUTS, selectView, type Base, type Layout } from '@vlib/bases'
import { monthGrid, monthLabel, monthOf, todayISO, WEEKDAY_INITIALS } from '@vlib/dates'
import { formatFormulaNumber } from '@vlib/formulas'
import type { OptionColor } from '@vlib/propColors'
import {
  aggregate,
  baseRows,
  calendarSpans,
  cellValue,
  chartOf,
  computedColumns,
  fmtNum,
  groupRows,
  linkLabel,
  selectOf,
  weekLanes,
  type Bucket,
  type Chart,
  type Computed,
  type Row
} from './baserows'
import { VaultImage } from './header'
import { useApp, vaultIndex } from './state'

const oc = (c: OptionColor): string => `var(--oc-${c})`

function OptionChip({ label, color }: { label: string; color?: OptionColor }): React.JSX.Element {
  return (
    <span className="opt" style={color && { ['--opt' as string]: oc(color) }}>
      {label}
    </span>
  )
}

interface CellProps {
  row: Row
  col: string
  spec?: Computed
  error?: string
  colors?: Record<string, OptionColor>
}

function Cell({ row, col, spec, error, colors }: CellProps): React.JSX.Element | null {
  if (error) return <span className="cell-err">#ERR</span>
  if (col === 'tags') return <>{row.tags.map((t) => <span className="pill" key={t}>#{t}</span>)}</>
  const v = cellValue(row, col)
  if (v === undefined || v === null || v === '') return null
  if (col === 'cover') return <VaultImage className="cell-thumb" src={String(v)} />
  if (typeof v === 'boolean') return <input type="checkbox" className="check" checked={v} readOnly tabIndex={-1} />
  if (typeof v === 'number') {
    const f = spec?.formula?.format
    if (f === 'percent' || spec?.rollup?.fn === 'percent_checked')
      return (
        <span className="pct">
          <span className="pct-bar">
            <span style={{ width: `${Math.max(0, Math.min(100, v))}%` }} />
          </span>
          {formatFormulaNumber(v, 'percent')}
        </span>
      )
    return <>{f ? formatFormulaNumber(v, f) : fmtNum(v)}</>
  }
  if (Array.isArray(v))
    return (
      <>
        {v.map((x, i) => (
          <span className="pill" key={i}>
            {linkLabel(String(x))?.label ?? String(x)}
          </span>
        ))}
      </>
    )
  const s = String(v)
  if (colors?.[s]) return <OptionChip label={s} color={colors[s]} />
  const link = linkLabel(s)
  return link ? <span className="pill">{link.label}</span> : <>{s}</>
}

export function BaseScreen({ base }: { base: Base }): React.JSX.Element {
  const [tab, setTab] = useState(base.activeView ?? 0)
  const views = base.views ?? []
  const shown = views[tab] ? selectView(base, tab) : base
  return (
    <>
      {views.length > 1 && (
        <div className="tabs" role="tablist">
          {views.map((v, i) => (
            <button key={v.id} role="tab" aria-selected={i === tab} className={i === tab ? 'on' : ''} onClick={() => setTab(i)}>
              {v.name}
            </button>
          ))}
        </div>
      )}
      <div className="db-scroll">
        <BaseBody key={tab} base={shown} />
      </div>
    </>
  )
}

/** `Name limit:N layout:board` — the arguments of an inline {{base}} block. */
export function parseBaseArgs(raw: string): { name: string; limit?: number; layout?: Layout } {
  const words: string[] = []
  let limit: number | undefined
  let layout: Layout | undefined
  for (const tok of raw.trim().split(/\s+/)) {
    const m = tok.match(/^(\w+):(.+)$/)
    if (!m) words.push(tok)
    else if (m[1].toLowerCase() === 'limit') limit = parseInt(m[2], 10) || undefined
    else if (m[1].toLowerCase() === 'layout') layout = LAYOUTS.find((l) => l === m[2])
  }
  return { name: words.join(' '), limit, layout }
}

export function BaseBody({ base, limit }: { base: Base; limit?: number }): React.JSX.Element {
  const parsed = useApp((s) => s.parsed)
  const texts = useApp((s) => s.texts)
  const scanning = useApp((s) => s.scanning)
  const openNote = useApp((s) => s.openNote)
  const { rows: all, errors } = useMemo(() => baseRows(base, parsed, vaultIndex(parsed, texts)), [base, parsed, texts])
  const rows = useMemo(() => (limit ? all.slice(0, limit) : all), [all, limit])
  const specs = useMemo(() => computedColumns(base), [base])
  const colors = useMemo(
    () => Object.fromEntries(base.columns.map((c) => [c, selectOf(all, c, parsed).colors])),
    [all, base.columns, parsed]
  )
  const open = (r: Row): void => void openNote(r.path)
  const cell = (r: Row, c: string): React.JSX.Element => (
    <Cell row={r} col={c} spec={specs[c]} error={errors[c]} colors={colors[c]} />
  )

  if (rows.length === 0)
    return <div className="empty">{scanning ? 'Reading the vault…' : 'No notes match this base.'}</div>

  if (base.layout === 'chart') return <ChartView chart={chartOf(rows, base, parsed)} kind={base.chartKind ?? 'bar'} open={open} />
  if (base.layout === 'calendar') return <CalendarView rows={rows} base={base} open={open} />

  if (base.layout === 'board') {
    if (!base.groupKey) return <div className="empty">Pick a “Group by” field for this board on the desktop.</div>
    const sel = selectOf(all, base.groupKey, parsed)
    const fields = base.columns.filter((c) => c !== 'name' && c !== 'cover' && c !== base.groupKey)
    return (
      <div className="board">
        {groupRows(rows, base.groupKey, sel.options).map((g) => (
          <section className="board-col" key={g.key}>
            <div className="board-head">
              {sel.colors[g.key] ? <OptionChip label={g.key} color={sel.colors[g.key]} /> : (linkLabel(g.key)?.label ?? g.key)}
              <span className="count">{g.rows.length}</span>
            </div>
            {g.rows.map((r) => (
              <button className="card" key={r.path} onClick={() => open(r)}>
                <span className="card-title">{r.name}</span>
                {fields.map((c) => (
                  <span className="card-meta" key={c}>
                    {cell(r, c)}
                  </span>
                ))}
              </button>
            ))}
          </section>
        ))}
      </div>
    )
  }

  const groups = base.groupKey ? groupRows(rows, base.groupKey) : [{ key: '', rows }]
  if (base.layout === 'gallery') {
    const fields = base.columns.filter((c) => c !== 'name' && c !== 'cover')
    return (
      <>
        {groups.map((g) => (
          <Fragment key={g.key}>
            {g.key && <div className="gallery-group">{linkLabel(g.key)?.label ?? g.key}</div>}
            <div className="gallery">
              {g.rows.map((r) => (
                <button className="card" key={r.path} onClick={() => open(r)}>
                  <span className="card-cover">
                    <VaultImage src={String(cellValue(r, 'cover') ?? '')} fallback={<span>{r.name[0]}</span>} />
                  </span>
                  <span className="card-title">{r.name}</span>
                  {fields.map((c) => (
                    <span className="card-meta" key={c}>
                      {cell(r, c)}
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </Fragment>
        ))}
      </>
    )
  }

  const cols = ['name', ...base.columns.filter((c) => c !== 'name')]
  const totals = Object.values(base.aggregates).some((a) => a !== 'none')
  return (
    <table className="db-table">
      <thead>
        <tr>
          {cols.map((c) => (
            <th key={c}>
              {specs[c] && <span className="col-mark">{specs[c].formula ? 'ƒ' : '⇄'}</span>}
              {c}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => (
          <Fragment key={g.key}>
            {g.key && (
              <tr className="db-group">
                <td colSpan={cols.length}>
                  {linkLabel(g.key)?.label ?? g.key} <span className="count">{g.rows.length}</span>
                </td>
              </tr>
            )}
            {g.rows.map((r) => (
              <tr key={r.path} onClick={() => open(r)}>
                {cols.map((c) => (
                  <td key={c} className={c === 'name' ? 'db-title' : ''}>
                    {cell(r, c)}
                  </td>
                ))}
              </tr>
            ))}
          </Fragment>
        ))}
      </tbody>
      {totals && (
        <tfoot>
          <tr>
            {cols.map((c) => (
              <td key={c}>{aggregate(rows, c, base.aggregates[c] ?? 'none')}</td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  )
}

// ---------------------------------------------------------------------------

function CalendarView({ rows, base, open }: { rows: Row[]; base: Base; open: (r: Row) => void }): React.JSX.Element {
  const today = todayISO()
  const { spans, startKey, endKey } = useMemo(() => calendarSpans(rows, base, today), [rows, base, today])
  const [ym, setYm] = useState(() => {
    const now = today.slice(0, 7)
    const here = spans.some((s) => s.lo.slice(0, 7) <= now && s.hi.slice(0, 7) >= now)
    // An empty current month is a dead end on a phone: start where the notes are.
    return monthOf(here || !spans.length ? today : spans.reduce((m, s) => (s.hi > m ? s.hi : m), ''))
  })
  const step = (n: number): void =>
    setYm(({ year, month0 }) => {
      const d = new Date(year, month0 + n, 1)
      return { year: d.getFullYear(), month0: d.getMonth() }
    })
  if (!startKey) return <div className="empty">No dates in these notes yet.</div>
  const month = `${ym.year}-${String(ym.month0 + 1).padStart(2, '0')}`
  const undated = rows.length - spans.length
  return (
    <div className="cal">
      <div className="cal-head">
        <button aria-label="Previous month" onClick={() => step(-1)}>‹</button>
        <span className="cal-title">{monthLabel(ym.year, ym.month0)}</span>
        <button aria-label="Next month" onClick={() => step(1)}>›</button>
        <button onClick={() => setYm(monthOf(today))}>Today</button>
      </div>
      <div className="cal-week cal-dow">
        {WEEKDAY_INITIALS.map((d, i) => (
          <span key={i}>{d}</span>
        ))}
      </div>
      {monthGrid(ym.year, ym.month0).map((week) => (
        <div className="cal-week" key={week[0]}>
          {week.map((d) => (
            <span key={d} className={'cal-num' + (d.startsWith(month) ? '' : ' out') + (d === today ? ' today' : '')}>
              {Number(d.slice(8))}
            </span>
          ))}
          {weekLanes(spans, week).map(({ span, from, to, lane }) => (
            <button
              key={span.row.path}
              className={'cal-span' + (span.lo < week[0] ? ' from-before' : '') + (span.hi > week[6] || span.ongoing ? ' goes-on' : '')}
              style={{ gridColumn: `${from + 1} / ${to + 2}`, gridRow: lane + 2, ['--opt' as string]: oc(span.color) }}
              onClick={() => open(span.row)}
            >
              {span.row.name}
            </button>
          ))}
        </div>
      ))}
      <div className="cal-foot">
        {endKey ? `${startKey} → ${endKey}` : startKey}
        {undated > 0 && ` · ${undated} without a date`}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

function ChartView({ chart, kind, open }: { chart: Chart; kind: string; open: (r: Row) => void }): React.JSX.Element {
  const [picked, setPicked] = useState<string | null>(null)
  const { buckets, format } = chart
  if (!buckets.length) return <div className="empty">No notes have a value for {chart.xKey} yet.</div>
  const max = Math.max(1e-9, ...buckets.map((b) => b.value))
  const pick = (id: string): void => setPicked((p) => (p === id ? null : id))
  const hit = buckets.find((b) => b.id === picked)
  return (
    <div className="chart">
      <div className="chart-title">
        {chart.metric} by {chart.xKey}
      </div>
      {kind === 'bar' && (
        <div className="vbars">
          {buckets.map((b) => (
            <button key={b.id} className={'vbar' + (b.id === picked ? ' on' : '')} onClick={() => pick(b.id)}>
              <span>{format(b.value)}</span>
              <span className="vbar-track">
                <span style={{ height: `${Math.max(2, (Math.max(0, b.value) / max) * 100)}%`, background: oc(b.color) }} />
              </span>
              <span className="vbar-label">{b.label}</span>
            </button>
          ))}
        </div>
      )}
      {kind === 'line' && <LineChart buckets={buckets} max={max} picked={picked} pick={pick} format={format} />}
      {kind === 'donut' && <Donut buckets={buckets} />}
      {kind !== 'bar' && (
        // Rows for the horizontal chart; the tappable legend for the line and donut.
        <div className="hbars">
          {buckets.map((b) => (
            <button key={b.id} className={'hbar' + (b.id === picked ? ' on' : '')} onClick={() => pick(b.id)}>
              {kind === 'donut' && <span className="swatch" style={{ background: oc(b.color) }} />}
              <span className="hbar-label">{b.label}</span>
              {kind === 'hbar' && (
                <span className="hbar-track">
                  <span style={{ width: `${Math.max(1.5, (Math.max(0, b.value) / max) * 100)}%`, background: oc(b.color) }} />
                </span>
              )}
              <span className="hbar-value">{format(b.value)}</span>
            </button>
          ))}
        </div>
      )}
      {hit && (
        <div className="chart-notes">
          <div className="chart-title">
            {hit.label} · {hit.rows.length} {hit.rows.length === 1 ? 'note' : 'notes'}
          </div>
          {hit.rows.map((r) => (
            <button className="qblock-row" key={r.path} onClick={() => open(r)}>
              <span className="qblock-name">{r.name}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function LineChart({
  buckets,
  max,
  picked,
  pick,
  format
}: {
  buckets: Bucket[]
  max: number
  picked: string | null
  pick: (id: string) => void
  format: (n: number) => string
}): React.JSX.Element {
  const [W, H, L, T, B] = [360, 200, 40, 14, 26]
  const x = (i: number): number => (buckets.length === 1 ? (W + L) / 2 : L + (i / (buckets.length - 1)) * (W - L - 16))
  const y = (v: number): number => T + (1 - Math.max(0, v) / max) * (H - T - B)
  const every = Math.max(1, Math.ceil(buckets.length / 4))
  return (
    <svg className="line" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Line chart">
      {[0, 0.5, 1].map((t) => (
        <g key={t}>
          <line x1={L} x2={W - 16} y1={y(max * t)} y2={y(max * t)} />
          <text x={L - 6} y={y(max * t) + 4} textAnchor="end">
            {format(max * t)}
          </text>
        </g>
      ))}
      <polyline points={buckets.map((b, i) => `${x(i)},${y(b.value)}`).join(' ')} />
      {buckets.map((b, i) => (
        <g key={b.id} onClick={() => pick(b.id)}>
          <circle cx={x(i)} cy={y(b.value)} r={14} className="hit" />
          <circle cx={x(i)} cy={y(b.value)} r={b.id === picked ? 6 : 4} />
          {i % every === 0 && (
            <text x={x(i)} y={H - 6} textAnchor={i === 0 ? 'start' : i === buckets.length - 1 ? 'end' : 'middle'}>
              {b.label}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}

function Donut({ buckets }: { buckets: Bucket[] }): React.JSX.Element {
  const total = Math.max(1e-9, buckets.reduce((s, b) => s + Math.max(0, b.value), 0))
  const C = 2 * Math.PI * 74
  let seen = 0
  return (
    <svg className="donut" viewBox="0 0 200 200" role="img" aria-label="Donut chart">
      {buckets.map((b) => {
        const part = Math.max(0, b.value) / total
        const at = seen
        seen += part
        return (
          <circle
            key={b.id}
            cx="100"
            cy="100"
            r="74"
            stroke={oc(b.color)}
            strokeDasharray={`${part * C} ${C}`}
            strokeDashoffset={-at * C}
            transform="rotate(-90 100 100)"
          />
        )
      })}
    </svg>
  )
}
