/**
 * Pure, zero-`eval` formula compiler/evaluator and relational rollup engine for
 * Bases and Supertag views.
 *
 * Computed values live strictly in memory when rendering a Base — nothing is ever
 * written back into individual note `.md` files.
 */
import type { ParsedNote } from '@shared/types'
import type { FormulaDef, FormulaFormat, RollupDef } from './bases'
import { formatShort, todayISO } from './dates'
import { parseTarget } from './links'
import type { VaultIndex } from './vault'

// ---------------------------------------------------------------------------
// Tokenizer & AST
// ---------------------------------------------------------------------------

type TokKind = 'num' | 'str' | 'ident' | 'field' | 'op' | 'lparen' | 'rparen' | 'comma' | 'eof'

interface Token {
  kind: TokKind
  value: string
  pos: number
}

export type ExprNode =
  | { kind: 'lit'; value: number | string | boolean | null }
  | { kind: 'field'; name: string }
  | { kind: 'unary'; op: '-' | '+' | '!'; arg: ExprNode }
  | { kind: 'binary'; op: string; left: ExprNode; right: ExprNode }
  | { kind: 'call'; name: string; args: ExprNode[] }

export interface CompiledFormula {
  ast: ExprNode | null
  error?: string
}

const TWO_CHAR_OPS = new Set(['==', '!=', '<>', '<=', '>=', '&&', '||'])
const ONE_CHAR_OPS = new Set(['+', '-', '*', '/', '%', '=', '<', '>', '!'])

function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (/\s/.test(ch)) {
      i++
      continue
    }
    // Number literal: 42, 3.14, .5
    if (/\d/.test(ch) || (ch === '.' && i + 1 < n && /\d/.test(src[i + 1]))) {
      const start = i
      while (i < n && /\d/.test(src[i])) i++
      if (i < n && src[i] === '.') {
        i++
        while (i < n && /\d/.test(src[i])) i++
      }
      tokens.push({ kind: 'num', value: src.slice(start, i), pos: start })
      continue
    }
    // String literal: "..." or '...'
    if (ch === '"' || ch === "'") {
      const quote = ch
      const start = i++
      let out = ''
      let closed = false
      while (i < n) {
        const c = src[i++]
        if (c === '\\' && i < n) {
          const next = src[i++]
          out += next === 'n' ? '\n' : next === 't' ? '\t' : next
        } else if (c === quote) {
          closed = true
          break
        } else {
          out += c
        }
      }
      if (!closed) throw new Error(`Unterminated string at position ${start + 1}`)
      tokens.push({ kind: 'str', value: out, pos: start })
      continue
    }
    // Explicit field reference: {Reading Days} or prop("Reading Days")
    if (ch === '{') {
      const start = i++
      const end = src.indexOf('}', i)
      if (end < 0) throw new Error(`Missing closing '}' for field reference at position ${start + 1}`)
      const fieldName = src.slice(i, end).trim()
      if (!fieldName) throw new Error(`Empty '{}' field reference at position ${start + 1}`)
      i = end + 1
      tokens.push({ kind: 'field', value: fieldName, pos: start })
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', value: ch, pos: i++ })
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', value: ch, pos: i++ })
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', value: ch, pos: i++ })
      continue
    }
    if (i + 1 < n && TWO_CHAR_OPS.has(src.slice(i, i + 2))) {
      tokens.push({ kind: 'op', value: src.slice(i, i + 2), pos: i })
      i += 2
      continue
    }
    if (ONE_CHAR_OPS.has(ch)) {
      tokens.push({ kind: 'op', value: ch, pos: i++ })
      continue
    }
    // Identifier: letters, digits, underscores, unicode word chars
    if (/[\p{L}_$]/u.test(ch)) {
      const start = i
      while (i < n && /[\p{L}\p{N}_$-]/u.test(src[i])) {
        // Don't swallow binary '-' unless surrounded by identifier chars? Actually '-' in identifiers
        // would turn `Ended-Started` into one identifier! Keep identifiers strictly word chars `[\p{L}\p{N}_$]`,
        // and users use `{my-field}` if a property name contains a hyphen.
        if (src[i] === '-') break
        i++
      }
      const word = src.slice(start, i)
      const lower = word.toLowerCase()
      if (lower === 'and') tokens.push({ kind: 'op', value: '&&', pos: start })
      else if (lower === 'or') tokens.push({ kind: 'op', value: '||', pos: start })
      else if (lower === 'not') tokens.push({ kind: 'op', value: '!', pos: start })
      else tokens.push({ kind: 'ident', value: word, pos: start })
      continue
    }
    throw new Error(`Unexpected character '${ch}' at position ${i + 1}`)
  }
  tokens.push({ kind: 'eof', value: '', pos: n })
  return tokens
}

class Parser {
  private pos = 0
  constructor(private tokens: Token[]) {}

  private peek(): Token {
    return this.tokens[this.pos]
  }

  private next(): Token {
    return this.tokens[this.pos++]
  }

  parse(): ExprNode {
    const expr = this.parseOr()
    if (this.peek().kind !== 'eof') {
      throw new Error(`Unexpected '${this.peek().value}' at position ${this.peek().pos + 1}`)
    }
    return expr
  }

  private parseOr(): ExprNode {
    let left = this.parseAnd()
    while (this.peek().kind === 'op' && this.peek().value === '||') {
      this.next()
      left = { kind: 'binary', op: '||', left, right: this.parseAnd() }
    }
    return left
  }

  private parseAnd(): ExprNode {
    let left = this.parseEquality()
    while (this.peek().kind === 'op' && this.peek().value === '&&') {
      this.next()
      left = { kind: 'binary', op: '&&', left, right: this.parseEquality() }
    }
    return left
  }

  private parseEquality(): ExprNode {
    let left = this.parseComparison()
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '==' ||
        this.peek().value === '=' ||
        this.peek().value === '!=' ||
        this.peek().value === '<>')
    ) {
      const raw = this.next().value
      const op = raw === '=' ? '==' : raw === '<>' ? '!=' : raw
      left = { kind: 'binary', op, left, right: this.parseComparison() }
    }
    return left
  }

  private parseComparison(): ExprNode {
    let left = this.parseAdditive()
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '<' ||
        this.peek().value === '<=' ||
        this.peek().value === '>' ||
        this.peek().value === '>=')
    ) {
      const op = this.next().value
      left = { kind: 'binary', op, left, right: this.parseAdditive() }
    }
    return left
  }

  private parseAdditive(): ExprNode {
    let left = this.parseMultiplicative()
    while (this.peek().kind === 'op' && (this.peek().value === '+' || this.peek().value === '-')) {
      const op = this.next().value
      left = { kind: 'binary', op, left, right: this.parseMultiplicative() }
    }
    return left
  }

  private parseMultiplicative(): ExprNode {
    let left = this.parseUnary()
    while (
      this.peek().kind === 'op' &&
      (this.peek().value === '*' || this.peek().value === '/' || this.peek().value === '%')
    ) {
      const op = this.next().value
      left = { kind: 'binary', op, left, right: this.parseUnary() }
    }
    return left
  }

  private parseUnary(): ExprNode {
    const t = this.peek()
    if (t.kind === 'op' && (t.value === '-' || t.value === '+' || t.value === '!')) {
      this.next()
      return { kind: 'unary', op: t.value as '-' | '+' | '!', arg: this.parseUnary() }
    }
    return this.parsePrimary()
  }

  private parsePrimary(): ExprNode {
    const t = this.peek()
    if (t.kind === 'num') {
      this.next()
      return { kind: 'lit', value: Number(t.value) }
    }
    if (t.kind === 'str') {
      this.next()
      return { kind: 'lit', value: t.value }
    }
    if (t.kind === 'field') {
      this.next()
      return { kind: 'field', name: t.value }
    }
    if (t.kind === 'lparen') {
      this.next()
      const inner = this.parseOr()
      if (this.peek().kind !== 'rparen') {
        throw new Error(`Missing closing ')' at position ${this.peek().pos + 1}`)
      }
      this.next()
      return inner
    }
    if (t.kind === 'ident') {
      this.next()
      if (this.peek().kind === 'lparen') {
        this.next()
        const args: ExprNode[] = []
        if (this.peek().kind !== 'rparen') {
          args.push(this.parseOr())
          while (this.peek().kind === 'comma') {
            this.next()
            args.push(this.parseOr())
          }
        }
        if (this.peek().kind !== 'rparen') {
          throw new Error(`Missing ')' after arguments to ${t.value}()`)
        }
        this.next()
        return { kind: 'call', name: t.value.toLowerCase(), args }
      }
      const lower = t.value.toLowerCase()
      if (lower === 'true') return { kind: 'lit', value: true }
      if (lower === 'false') return { kind: 'lit', value: false }
      if (lower === 'null') return { kind: 'lit', value: null }
      return { kind: 'field', name: t.value }
    }
    throw new Error(
      t.kind === 'eof' ? 'Incomplete expression' : `Unexpected '${t.value}' at position ${t.pos + 1}`
    )
  }
}

export function compileFormula(expr: string): CompiledFormula {
  const trimmed = expr.trim()
  if (!trimmed) return { ast: null, error: 'Empty formula' }
  try {
    const tokens = tokenize(trimmed)
    const ast = new Parser(tokens).parse()
    return { ast }
  } catch (e) {
    return { ast: null, error: e instanceof Error ? e.message : 'Invalid formula' }
  }
}

export function referencedFields(ast: ExprNode | null): string[] {
  const out = new Set<string>()
  const walk = (node: ExprNode | null): void => {
    if (!node) return
    if (node.kind === 'field') out.add(node.name)
    else if (node.kind === 'unary') walk(node.arg)
    else if (node.kind === 'binary') {
      walk(node.left)
      walk(node.right)
    } else if (node.kind === 'call') {
      if (node.name === 'prop' && node.args[0]?.kind === 'lit' && typeof node.args[0].value === 'string') {
        out.add(node.args[0].value)
      }
      for (const a of node.args) walk(a)
    }
  }
  walk(ast)
  return [...out]
}

// ---------------------------------------------------------------------------
// Evaluator & Built-in Functions
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/

function isoDayOf(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10)
  if (typeof v !== 'string') return null
  const m = ISO_DATE_RE.exec(v.trim())
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

function utcDays(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(ms) ? null : Math.round(ms / 86_400_000)
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  return false
}

function isTruthy(v: unknown): boolean {
  if (isEmpty(v)) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v)
  return true
}

function toFiniteNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'string') {
    const t = v.trim()
    if (!t || ISO_DATE_RE.test(t)) return null
    const cleaned = t.replace(/%$/, '')
    const n = Number(cleaned)
    return Number.isFinite(n) ? n : null
  }
  return null
}

function roundTo(n: number, digits = 0): number {
  const d = Math.max(0, Math.min(8, Math.trunc(digits)))
  const f = 10 ** d
  return Math.round((n + Number.EPSILON) * f) / f
}

interface EvalEnv {
  row: Record<string, unknown>
  lowerMap: Map<string, string>
  today: string
}

function lookupField(env: EvalEnv, name: string): unknown {
  if (name in env.row) return env.row[name]
  const actual = env.lowerMap.get(name.toLowerCase())
  return actual !== undefined ? env.row[actual] : null
}

function shiftDate(iso: string, amount: number, unitRaw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  if (Number.isNaN(d.getTime())) return null
  const u = unitRaw.trim().toLowerCase()
  if (u === 'y' || u === 'year' || u === 'years') d.setFullYear(d.getFullYear() + amount)
  else if (u === 'm' || u === 'month' || u === 'months') d.setMonth(d.getMonth() + amount)
  else if (u === 'w' || u === 'week' || u === 'weeks') d.setDate(d.getDate() + amount * 7)
  else d.setDate(d.getDate() + amount)
  const y = d.getFullYear()
  const mo = String(d.getMonth() + 1).padStart(2, '0')
  const da = String(d.getDate()).padStart(2, '0')
  return `${y}-${mo}-${da}`
}

function evalNode(node: ExprNode, env: EvalEnv): unknown {
  if (node.kind === 'lit') return node.value
  if (node.kind === 'field') return lookupField(env, node.name)
  if (node.kind === 'unary') {
    const v = evalNode(node.arg, env)
    if (node.op === '!') return !isTruthy(v)
    const n = toFiniteNumber(v)
    if (n === null) return null
    return node.op === '-' ? -n : n
  }
  if (node.kind === 'binary') {
    if (node.op === '&&') return isTruthy(evalNode(node.left, env)) && isTruthy(evalNode(node.right, env))
    if (node.op === '||') return isTruthy(evalNode(node.left, env)) || isTruthy(evalNode(node.right, env))
    const l = evalNode(node.left, env)
    const r = evalNode(node.right, env)

    if (node.op === '==' || node.op === '!=') {
      const ln = toFiniteNumber(l)
      const rn = toFiniteNumber(r)
      let eq: boolean
      if (ln !== null && rn !== null) eq = ln === rn
      else if (isEmpty(l) && isEmpty(r)) eq = true
      else eq = String(l ?? '').trim().toLowerCase() === String(r ?? '').trim().toLowerCase()
      return node.op === '==' ? eq : !eq
    }

    if (node.op === '<' || node.op === '<=' || node.op === '>' || node.op === '>=') {
      if (isEmpty(l) || isEmpty(r)) return false
      const ln = toFiniteNumber(l)
      const rn = toFiniteNumber(r)
      const a: number | string = ln !== null && rn !== null ? ln : String(l).trim().toLowerCase()
      const b: number | string = ln !== null && rn !== null ? rn : String(r).trim().toLowerCase()
      if (node.op === '<') return a < b
      if (node.op === '<=') return a <= b
      if (node.op === '>') return a > b
      return a >= b
    }

    if (node.op === '+') {
      if (isEmpty(l) && isEmpty(r)) return null
      const ln = toFiniteNumber(l)
      const rn = toFiniteNumber(r)
      if ((ln !== null || isEmpty(l)) && (rn !== null || isEmpty(r))) {
        return (ln ?? 0) + (rn ?? 0)
      }
      return String(l ?? '') + String(r ?? '')
    }

    if (node.op === '-') {
      // Subtracting two ISO dates (e.g. `Ended - Started`) returns elapsed days.
      const ld = isoDayOf(l)
      const rd = isoDayOf(r)
      if (ld && rd) {
        const lu = utcDays(ld)
        const ru = utcDays(rd)
        return lu !== null && ru !== null ? lu - ru : null
      }
      if (isEmpty(l) && isEmpty(r)) return null
      const ln = toFiniteNumber(l)
      const rn = toFiniteNumber(r)
      if (ln === null || rn === null) return null
      return ln - rn
    }

    const ln = toFiniteNumber(l)
    const rn = toFiniteNumber(r)
    if (ln === null || rn === null) return null
    if (node.op === '*') return ln * rn
    if (node.op === '/') return rn === 0 ? null : ln / rn
    if (node.op === '%') return rn === 0 ? null : ln % rn
    return null
  }

  // Function calls
  const fn = node.name
  const args = node.args

  // Short-circuiting / special-form functions
  if (fn === 'if') {
    if (args.length < 2) return null
    return isTruthy(evalNode(args[0], env))
      ? evalNode(args[1], env)
      : args[2]
        ? evalNode(args[2], env)
        : null
  }
  if (fn === 'ifs') {
    for (let i = 0; i + 1 < args.length; i += 2) {
      if (isTruthy(evalNode(args[i], env))) return evalNode(args[i + 1], env)
    }
    return args.length % 2 === 1 ? evalNode(args[args.length - 1], env) : null
  }
  if (fn === 'coalesce') {
    for (const a of args) {
      const v = evalNode(a, env)
      if (!isEmpty(v)) return v
    }
    return null
  }

  const vals = args.map((a) => evalNode(a, env))
  switch (fn) {
    case 'prop':
      return typeof vals[0] === 'string' ? lookupField(env, vals[0]) : null
    case 'empty':
      return isEmpty(vals[0])
    case 'today':
    case 'now':
      return env.today
    case 'num':
    case 'tonumber':
      return toFiniteNumber(vals[0])
    case 'round': {
      const n = toFiniteNumber(vals[0])
      if (n === null) return null
      const d = vals[1] !== undefined ? (toFiniteNumber(vals[1]) ?? 0) : 0
      return roundTo(n, d)
    }
    case 'floor': {
      const n = toFiniteNumber(vals[0])
      return n === null ? null : Math.floor(n)
    }
    case 'ceil': {
      const n = toFiniteNumber(vals[0])
      return n === null ? null : Math.ceil(n)
    }
    case 'abs': {
      const n = toFiniteNumber(vals[0])
      return n === null ? null : Math.abs(n)
    }
    case 'min':
    case 'max': {
      const nums: number[] = []
      const dates: string[] = []
      for (const v of vals) {
        const items = Array.isArray(v) ? v : [v]
        for (const x of items) {
          const iso = isoDayOf(x)
          if (iso) dates.push(iso)
          else {
            const n = toFiniteNumber(x)
            if (n !== null) nums.push(n)
          }
        }
      }
      if (nums.length > 0) return fn === 'min' ? Math.min(...nums) : Math.max(...nums)
      if (dates.length > 0) {
        dates.sort()
        return fn === 'min' ? dates[0] : dates[dates.length - 1]
      }
      return null
    }
    case 'percent': {
      const part = toFiniteNumber(vals[0])
      const whole = toFiniteNumber(vals[1])
      if (part === null || whole === null || whole === 0) return null
      const digits = vals[2] !== undefined ? (toFiniteNumber(vals[2]) ?? 0) : 0
      return roundTo((part / whole) * 100, digits)
    }
    case 'daysbetween': {
      const s = isoDayOf(vals[0])
      const e = isoDayOf(vals[1])
      if (!s || !e) return null
      const su = utcDays(s)
      const eu = utcDays(e)
      return su !== null && eu !== null ? eu - su : null
    }
    case 'readingdays': {
      // Inclusive calendar days from `start` through `end` (or `today` when `end` is blank
      // and `start <= today`), so same-day start/end = 1 day and ongoing books stay live.
      const s = isoDayOf(vals[0])
      if (!s) return null
      const explicitEnd = isoDayOf(vals[1])
      const e = explicitEnd ?? (s <= env.today ? env.today : s)
      const su = utcDays(s)
      const eu = utcDays(e)
      if (su === null || eu === null) return null
      return Math.max(1, Math.abs(eu - su) + 1)
    }
    case 'year': {
      const d = isoDayOf(vals[0])
      return d ? Number(d.slice(0, 4)) : null
    }
    case 'month': {
      const d = isoDayOf(vals[0])
      return d ? Number(d.slice(5, 7)) : null
    }
    case 'day': {
      const d = isoDayOf(vals[0])
      return d ? Number(d.slice(8, 10)) : null
    }
    case 'dateadd': {
      const d = isoDayOf(vals[0])
      const amt = toFiniteNumber(vals[1])
      if (!d || amt === null) return null
      return shiftDate(d, Math.trunc(amt), typeof vals[2] === 'string' ? vals[2] : 'days')
    }
    case 'formatdate': {
      const d = isoDayOf(vals[0])
      if (!d) return null
      const fmt = typeof vals[1] === 'string' ? vals[1].trim() : ''
      if (fmt === 'YYYY-MM') return d.slice(0, 7)
      if (fmt === 'YYYY') return d.slice(0, 4)
      return formatShort(d)
    }
    case 'len':
    case 'length': {
      const v = vals[0]
      if (v === null || v === undefined) return 0
      if (Array.isArray(v)) return v.length
      return String(v).length
    }
    case 'lower':
      return isEmpty(vals[0]) ? '' : String(vals[0]).toLowerCase()
    case 'upper':
      return isEmpty(vals[0]) ? '' : String(vals[0]).toUpperCase()
    case 'trim':
      return isEmpty(vals[0]) ? '' : String(vals[0]).trim()
    case 'contains': {
      const hay = vals[0]
      const needle = String(vals[1] ?? '').toLowerCase()
      if (!needle) return false
      if (Array.isArray(hay)) return hay.some((x) => String(x).toLowerCase().includes(needle))
      return String(hay ?? '').toLowerCase().includes(needle)
    }
    case 'concat':
      return vals.map((v) => (v === null || v === undefined ? '' : String(v))).join('')
    case 'replace':
      return isEmpty(vals[0])
        ? ''
        : String(vals[0]).split(String(vals[1] ?? '')).join(String(vals[2] ?? ''))
    case 'repeat': {
      const s = String(vals[0] ?? '')
      const count = Math.max(0, Math.min(50, Math.trunc(toFiniteNumber(vals[1]) ?? 0)))
      return s.repeat(count)
    }
    default:
      return null
  }
}

export function evalCompiledFormula(
  compiled: CompiledFormula,
  row: Record<string, unknown>,
  today: string = todayISO()
): unknown {
  if (!compiled.ast) return null
  const lowerMap = new Map<string, string>()
  for (const k of Object.keys(row)) lowerMap.set(k.toLowerCase(), k)
  const out = evalNode(compiled.ast, { row, lowerMap, today })
  if (typeof out === 'number') return Number.isFinite(out) ? roundTo(out, 4) : null
  return out
}

export function evalFormula(
  expr: string,
  row: Record<string, unknown>,
  today: string = todayISO()
): unknown {
  return evalCompiledFormula(compileFormula(expr), row, today)
}

export function formatFormulaNumber(n: number, format: FormulaFormat = 'auto'): string {
  if (!Number.isFinite(n)) return '—'
  if (format === 'percent') return `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
  if (format === 'days') return `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })}d`
  if (format === 'currency') {
    return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  }
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 })
}

// ---------------------------------------------------------------------------
// Relational Rollups + Batch Evaluation
// ---------------------------------------------------------------------------

function propIgnoreCase(fm: Record<string, unknown>, key: string): unknown {
  if (key in fm) return fm[key]
  const want = key.toLowerCase()
  for (const [k, v] of Object.entries(fm)) {
    if (k.toLowerCase() === want) return v
  }
  return undefined
}

function extractLinkCandidates(rawVal: unknown): string[] {
  if (rawVal === null || rawVal === undefined || rawVal === '') return []
  const items = Array.isArray(rawVal) ? rawVal : [rawVal]
  const out: string[] = []
  for (const item of items) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (!t) continue
    // Extract all [[wikilinks]] in the string; if none, also try the bare string as a note title.
    const matches = [...t.matchAll(/\[\[([^\]\n]+)\]\]/g)]
    if (matches.length > 0) {
      for (const m of matches) out.push(parseTarget(m[1]).page)
    } else {
      out.push(t)
    }
  }
  return out
}

function resolveRollupTargets(
  note: ParsedNote,
  def: RollupDef,
  parsed: Record<string, ParsedNote>,
  index: VaultIndex,
  plainReverse: Map<string, string[]> | null
): ParsedNote[] {
  const seen = new Set<string>()
  const targets: ParsedNote[] = []
  const pushPath = (p: string | null | undefined): void => {
    if (!p || p === note.path || seen.has(p)) return
    const target = parsed[p]
    if (!target) return
    seen.add(p)
    targets.push(target)
  }

  if (def.direction === 'forward') {
    const rel = def.relationKey.trim()
    if (!rel) return []
    const relLower = rel.toLowerCase()
    for (const ref of note.links) {
      if (ref.prop?.toLowerCase() === relLower) {
        pushPath(index.resolvePath(parseTarget(ref.raw).page))
      }
    }
    const rawProp = propIgnoreCase(note.frontmatter, rel)
    for (const cand of extractLinkCandidates(rawProp)) {
      pushPath(index.resolvePath(cand))
    }
    return targets
  }

  // Reverse direction: incoming [[links]] (optionally restricted to `relationKey`),
  // plus plain-text frontmatter matches (e.g. `Author: Gillian Flynn` without brackets).
  const rel = def.relationKey.trim()
  for (const src of index.incomingSources(note.path, rel || undefined)) {
    pushPath(src)
  }
  if (rel && plainReverse) {
    const keyBase = `${rel.toLowerCase()}\0`
    for (const name of [note.name, ...(note.aliases ?? [])]) {
      const matches = plainReverse.get(keyBase + name.trim().toLowerCase())
      if (matches) for (const src of matches) pushPath(src)
    }
  }
  return targets
}

function aggregateRollup(
  targets: ParsedNote[],
  def: RollupDef,
  index: VaultIndex
): unknown {
  const tk = def.targetKey.trim()
  switch (def.fn) {
    case 'count': {
      if (!tk) return targets.length
      return targets.filter((t) => !isEmpty(propIgnoreCase(t.frontmatter, tk))).length
    }
    case 'values': {
      if (!tk) return targets.map((t) => `[[${t.path}|${t.name}]]`)
      const seen = new Set<string>()
      const out: string[] = []
      for (const t of targets) {
        const raw = tk === 'tags' ? t.tags.map((x) => '#' + x) : propIgnoreCase(t.frontmatter, tk)
        const arr = Array.isArray(raw) ? raw : isEmpty(raw) ? [] : [raw]
        for (const x of arr) {
          const s = String(x).trim()
          if (s && !seen.has(s)) {
            seen.add(s)
            out.push(s)
          }
        }
      }
      return out
    }
    case 'sum':
    case 'avg':
    case 'min':
    case 'max': {
      const nums: number[] = []
      for (const t of targets) {
        const raw = tk === 'backlinks' ? index.backlinkCount(t.path) : tk ? propIgnoreCase(t.frontmatter, tk) : null
        const n = toFiniteNumber(raw)
        if (n !== null) nums.push(n)
      }
      if (def.fn === 'sum') return nums.length ? roundTo(nums.reduce((a, b) => a + b, 0), 4) : 0
      if (!nums.length) return null
      if (def.fn === 'avg') return roundTo(nums.reduce((a, b) => a + b, 0) / nums.length, 2)
      if (def.fn === 'min') return Math.min(...nums)
      return Math.max(...nums)
    }
    case 'earliest':
    case 'latest': {
      if (!tk) return null
      const dates: string[] = []
      for (const t of targets) {
        const d = isoDayOf(propIgnoreCase(t.frontmatter, tk))
        if (d) dates.push(d)
      }
      if (!dates.length) return null
      dates.sort()
      return def.fn === 'earliest' ? dates[0] : dates[dates.length - 1]
    }
    case 'checked':
    case 'unchecked':
    case 'percent_checked': {
      let done = 0
      let todo = 0
      if (!tk || tk === '_tasks') {
        for (const t of targets) {
          const c = index.taskCountsFor(t.path)
          done += c.done
          todo += c.todo
        }
      } else {
        for (const t of targets) {
          const v = propIgnoreCase(t.frontmatter, tk)
          if (v === true || v === 'true') done++
          else todo++
        }
      }
      if (def.fn === 'checked') return done
      if (def.fn === 'unchecked') return todo
      return done + todo === 0 ? null : roundTo((done / (done + todo)) * 100, 1)
    }
  }
}

export interface ComputedBaseResult {
  valuesByPath: Map<string, Record<string, unknown>>
  errorsByCol: Record<string, string>
}

export function computeBaseColumns(
  notes: ParsedNote[],
  formulas: FormulaDef[] | undefined,
  rollups: RollupDef[] | undefined,
  parsed: Record<string, ParsedNote>,
  index: VaultIndex,
  today: string = todayISO()
): ComputedBaseResult {
  const valuesByPath = new Map<string, Record<string, unknown>>()
  const errorsByCol: Record<string, string> = {}
  const activeRollups = (rollups ?? []).filter((r) => r.name.trim())
  const activeFormulas = (formulas ?? []).filter((f) => f.name.trim())
  if (activeRollups.length === 0 && activeFormulas.length === 0) {
    return { valuesByPath, errorsByCol }
  }

  // Build plain-string reverse lookup once if any reverse rollup names a property.
  let plainReverse: Map<string, string[]> | null = null
  const revProps = new Set(
    activeRollups
      .filter((r) => r.direction === 'reverse' && r.relationKey.trim())
      .map((r) => r.relationKey.trim().toLowerCase())
  )
  if (revProps.size > 0) {
    plainReverse = new Map()
    for (const src of Object.values(parsed)) {
      for (const [k, v] of Object.entries(src.frontmatter)) {
        const kl = k.toLowerCase()
        if (!revProps.has(kl)) continue
        for (const cand of extractLinkCandidates(v)) {
          const key = `${kl}\0${cand.trim().toLowerCase()}`
          const arr = plainReverse.get(key)
          if (arr) arr.push(src.path)
          else plainReverse.set(key, [src.path])
        }
      }
    }
  }

  // Compile & topologically order formulas so formulas can reference rollups or earlier formulas.
  const compiledEntries = activeFormulas.map((def) => {
    const compiled = compileFormula(def.expr)
    if (compiled.error) errorsByCol[def.name] = compiled.error
    return { def, compiled, deps: referencedFields(compiled.ast) }
  })
  const byLowerName = new Map(compiledEntries.map((e) => [e.def.name.toLowerCase(), e]))
  const orderedFormulas: typeof compiledEntries = []
  const state = new Map<string, 'visiting' | 'done'>()

  const visit = (entry: (typeof compiledEntries)[number]): boolean => {
    const k = entry.def.name.toLowerCase()
    const st = state.get(k)
    if (st === 'done') return true
    if (st === 'visiting') {
      errorsByCol[entry.def.name] = 'Circular formula reference'
      return false
    }
    state.set(k, 'visiting')
    for (const dep of entry.deps) {
      const target = byLowerName.get(dep.toLowerCase())
      if (target && !visit(target)) {
        errorsByCol[entry.def.name] = 'Circular formula reference'
        state.set(k, 'done')
        return false
      }
    }
    state.set(k, 'done')
    orderedFormulas.push(entry)
    return true
  }
  for (const e of compiledEntries) visit(e)

  for (const note of notes) {
    const computed: Record<string, unknown> = {}
    for (const r of activeRollups) {
      const targets = resolveRollupTargets(note, r, parsed, index, plainReverse)
      computed[r.name] = aggregateRollup(targets, r, index)
    }
    if (orderedFormulas.length > 0) {
      const rowCtx: Record<string, unknown> = {
        ...note.frontmatter,
        ...computed,
        name: note.name,
        tags: note.tags,
        backlinks: index.backlinkCount(note.path)
      }
      const lowerMap = new Map<string, string>()
      for (const k of Object.keys(rowCtx)) lowerMap.set(k.toLowerCase(), k)
      for (const f of orderedFormulas) {
        if (errorsByCol[f.def.name] || !f.compiled.ast) {
          computed[f.def.name] = null
          continue
        }
        const out = evalNode(f.compiled.ast, { row: rowCtx, lowerMap, today })
        const normalized = typeof out === 'number' ? (Number.isFinite(out) ? roundTo(out, 4) : null) : out
        computed[f.def.name] = normalized
        rowCtx[f.def.name] = normalized
        lowerMap.set(f.def.name.toLowerCase(), f.def.name)
      }
    }
    valuesByPath.set(note.path, computed)
  }

  return { valuesByPath, errorsByCol }
}
