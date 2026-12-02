/**
 * Lightweight vault search: fuzzy filename matching plus full-text body matching
 * with a snippet. Shared by the sidebar search box and the command palette.
 */
import type { NoteFile, ParsedNote } from '@shared/types'
import { stripFrontmatter, stripFrontmatterFast } from './frontmatter'

interface SearchHit {
  path: string
  name: string
  score: number
  /** A short body excerpt around the first content match, or '' for name-only hits. */
  snippet: string
  /** True when the query matched inside the note body (not just the filename). */
  inBody: boolean
}

/**
 * Subsequence fuzzy score: -1 if `query` isn't a subsequence of `target`, else a
 * positive score that rewards consecutive characters and word-boundary starts.
 */
export function fuzzyScore(query: string, target: string): number {
  const q = query.toLowerCase()
  const t = target.toLowerCase()
  if (q === '') return 0
  let qi = 0
  let score = 0
  let prev = -2
  for (let ti = 0; ti < t.length && qi < q.length; ti++) {
    if (t[ti] === q[qi]) {
      let s = 1
      if (ti === prev + 1) s += 4 // consecutive run
      if (ti === 0 || /[\s/_\-.]/.test(t[ti - 1])) s += 6 // word boundary
      score += s
      prev = ti
      qi++
    }
  }
  if (qi < q.length) return -1
  // Prefer shorter targets (less noise) on ties.
  return score + Math.max(0, 10 - t.length / 4)
}

/**
 * Per-note cache of the searchable body and its lowercased form, keyed by text
 * identity (same pattern as query.ts's scanCache and similar.ts's docCache).
 *
 * Without it, every keystroke re-sliced the frontmatter off every note AND
 * allocated a full lowercase copy of every body — on a few thousand notes that
 * is tens of megabytes of transient garbage per character typed.
 */
interface BodyDoc {
  text: string
  /** The lowercased body — all a search needs. The original-case body is only for
   *  a hit's snippet, so it is re-derived for those few rather than cached for all. */
  lower: string
}
const bodyCache = new Map<string, BodyDoc>()

/**
 * Byte budget for the cache (UTF-16, so 2 bytes a char): ~20M characters of
 * lowercased body text, enough for a 20 MB vault whole. Past that, new notes are
 * simply not cached (see bodyOf) — they cost a strip + lowercase per search, the
 * rest still hit.
 */
const BODY_BUDGET = 40_000_000
let bodyChars = 0

/** Empty the cache — call when switching vaults so notes can't leak across. */
export function clearSearchCache(): void {
  bodyCache.clear()
  bodyChars = 0
}

/** Drop one note from the cache (on delete/rename). */
export function dropFromSearchCache(path: string): void {
  const hit = bodyCache.get(path)
  if (hit) bodyChars -= hit.lower.length * 2
  bodyCache.delete(path)
}

function bodyOf(path: string, text: string, fast: boolean): BodyDoc {
  const hit = bodyCache.get(path)
  if (hit && hit.text === text) return hit
  if (hit) {
    bodyChars -= hit.lower.length * 2
    bodyCache.delete(path)
  }
  const body = fast ? stripFrontmatterFast(text) : stripFrontmatter(text)
  const doc: BodyDoc = { text, lower: body.toLowerCase() }
  // Over budget, STOP ADMITTING rather than evicting the oldest. Every keystroke
  // scans the whole vault in the same order, so evict-oldest on a vault bigger
  // than the budget pushed out each entry just before it was needed again — a 0%
  // hit rate. Admit-until-full keeps a stable, always-hit majority instead.
  if (bodyChars + doc.lower.length * 2 <= BODY_BUDGET) {
    bodyCache.set(path, doc)
    bodyChars += doc.lower.length * 2
  }
  return doc
}

/** Build a ~120-char snippet centred on `at`, with surrounding whitespace collapsed. */
function snippetAround(body: string, at: number, len: number): string {
  const radius = 50
  const start = Math.max(0, at - radius)
  const end = Math.min(body.length, at + len + radius)
  let s = body.slice(start, end).replace(/\s+/g, ' ').trim()
  if (start > 0) s = '… ' + s
  if (end < body.length) s = s + ' …'
  return s
}

/**
 * Search the vault. A query is split into space-separated terms; a note matches when
 * EVERY term appears in its name, one of its aliases, or its body (order-independent).
 * The quick-switcher also keeps a fuzzy (subsequence) name match for the whole query so
 * "chipwar" still finds "Chip War". Filename/alias matches rank above body-only ones.
 * Returns up to `limit` hits sorted by score descending.
 *
 * Pass `opts.parsed` (the store's path → ParsedNote map) to avoid re-parsing
 * YAML frontmatter per note per keystroke: aliases come from the parsed note
 * and the body is sliced with a cheap fence scan instead of a YAML load.
 */
export function searchNotes(
  query: string,
  files: NoteFile[],
  texts: Record<string, string>,
  limit = 50,
  opts: {
    fuzzyNames?: boolean
    aliasOf?: (path: string) => string[]
    parsed?: Record<string, ParsedNote>
  } = {}
): SearchHit[] {
  const q = query.trim()
  if (!q) return []
  const ql = q.toLowerCase()
  const terms = ql.split(/\s+/).filter(Boolean)
  const fuzzyNames = opts.fuzzyNames ?? true
  const needBody = terms.some((t) => t.length >= 2)
  const hits: SearchHit[] = []

  for (const f of files) {
    const p = opts.parsed?.[f.path]
    const aliases = opts.aliasOf?.(f.path) ?? p?.aliases ?? []
    const names = [f.name, ...aliases]
    const nameHay = names.join('\n').toLowerCase()
    // With parsed data available there's nothing left to learn from the YAML —
    // slice the body off with a plain fence scan. Fall back to the full parse.
    const doc = needBody ? bodyOf(f.path, texts[f.path] ?? '', !!p) : null
    const bodyLower = doc?.lower ?? ''

    // (1) Quick-switcher fuzzy path: the whole query as a subsequence of a name/alias.
    // Fuzzy is great for the switcher but far too loose for a search box (`fuzzyNames`
    // is off there — "news" subsequence-matches "Notion Review … Success").
    let fuzzyBest = -1
    if (fuzzyNames) for (const n of names) fuzzyBest = Math.max(fuzzyBest, fuzzyScore(q, n))
    const fuzzyOk = fuzzyBest >= 0

    // (2) Multi-term AND path: every term must hit the name/alias or the body.
    let termsOk = true
    let nameTermScore = 0
    let bodyTermScore = 0
    let firstBodyIdx = -1
    for (const t of terms) {
      const at = nameHay.indexOf(t)
      const bodyAt = bodyLower.indexOf(t)
      if (at < 0 && bodyAt < 0) {
        termsOk = false
        break
      }
      if (at >= 0) nameTermScore += 24 - Math.min(20, at)
      else {
        bodyTermScore += 8
        if (firstBodyIdx < 0) firstBodyIdx = bodyAt
      }
    }

    if (!fuzzyOk && !termsOk) continue

    let inBody = false
    let snippet = ''
    if (firstBodyIdx >= 0) {
      inBody = true
      // Original case for the snippet, re-sliced for this hit only. Fall back to the
      // lowercased text if case-folding changed the length (offsets would drift).
      const text = texts[f.path] ?? ''
      const body = p ? stripFrontmatterFast(text) : stripFrontmatter(text)
      snippet = snippetAround(body.length === bodyLower.length ? body : bodyLower, firstBodyIdx, terms[0].length)
    }

    const score = (fuzzyOk ? fuzzyBest + 20 : 0) + (termsOk ? nameTermScore + bodyTermScore : 0)
    hits.push({ path: f.path, name: f.name, score, snippet, inBody })
  }

  hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
  return hits.slice(0, limit)
}
