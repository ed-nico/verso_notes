import { describe, it, expect } from 'vitest'
import { compileFormula, computeBaseColumns, evalFormula, formatFormulaNumber } from './formulas'
import { parseNote } from './parse'
import { VaultIndex } from './vault'
import type { ParsedNote } from '@shared/types'

function buildVault(files: Record<string, string>): {
  parsed: Record<string, ParsedNote>
  notes: ParsedNote[]
  index: VaultIndex
} {
  const parsed: Record<string, ParsedNote> = {}
  const notes: ParsedNote[] = []
  for (const [p, text] of Object.entries(files)) {
    const n = parseNote(p, text)
    parsed[p] = n
    notes.push(n)
  }
  return { parsed, notes, index: new VaultIndex(notes, files) }
}

describe('evalFormula: arithmetic & precedence', () => {
  it('respects operator precedence and parentheses', () => {
    expect(evalFormula('2 + 3 * 4', {})).toBe(14)
    expect(evalFormula('(2 + 3) * 4', {})).toBe(20)
    expect(evalFormula('-5 + 12', {})).toBe(7)
    expect(evalFormula('17 % 5', {})).toBe(2)
  })

  it('returns null on division by zero instead of Infinity/NaN', () => {
    expect(evalFormula('100 / 0', {})).toBeNull()
    expect(evalFormula('percent(50, 0)', {})).toBeNull()
  })

  it('resolves bare identifiers case-insensitively and {Multi Word} fields', () => {
    const row = { Pages: 400, 'Pages Read': 100 }
    expect(evalFormula('percent({Pages Read}, pages)', row)).toBe(25)
    expect(evalFormula('round(Pages / 3, 1)', row)).toBe(133.3)
  })
})

describe('evalFormula: dates, readingDays & conditionals', () => {
  it('computes inclusive readingDays for same-day, multi-day, and ongoing books', () => {
    const today = '2026-12-01'
    expect(evalFormula('readingDays(Started, Ended)', { Started: '2026-11-10', Ended: '2026-11-10' }, today)).toBe(1)
    expect(evalFormula('readingDays(Started, Ended)', { Started: '2026-11-01', Ended: '2026-11-05' }, today)).toBe(5)
    // Ongoing book: Started set, Ended empty -> spans through today inclusively
    expect(evalFormula('readingDays(Started, Ended)', { Started: '2026-11-28', Ended: '' }, today)).toBe(4)
    // Unstarted book -> null
    expect(evalFormula('readingDays(Started, Ended)', { Started: '', Ended: '' }, today)).toBeNull()
  })

  it('supports daysBetween, ISO date subtraction, and dateAdd', () => {
    expect(evalFormula('daysBetween("2026-11-01", "2026-11-05")', {})).toBe(4)
    expect(evalFormula('Ended - Started', { Started: '2026-11-01', Ended: '2026-11-09' })).toBe(8)
    expect(evalFormula('dateAdd("2026-11-28", 5, "days")', {})).toBe('2026-12-03')
    expect(evalFormula('year("2026-11-28")', {})).toBe(2026)
    expect(evalFormula('month("2026-11-28")', {})).toBe(11)
  })

  it('evaluates if, ifs, coalesce, empty, and string helpers', () => {
    expect(
      evalFormula('ifs(Ended, "Finished", Started, "Reading", "To Read")', {
        Started: '2026-11-20',
        Ended: ''
      })
    ).toBe('Reading')
    expect(evalFormula('coalesce(Nickname, Author, "Unknown")', { Nickname: '', Author: 'Flynn' })).toBe('Flynn')
    expect(evalFormula('if(Rating >= 4, repeat("★", Rating), "—")', { Rating: 5 })).toBe('★★★★★')
  })

  it('reports syntax errors cleanly without throwing', () => {
    const bad = compileFormula('percent(Read, ')
    expect(bad.ast).toBeNull()
    expect(bad.error).toBeTruthy()
  })

  it('formats numbers according to FormulaFormat', () => {
    expect(formatFormulaNumber(62.5, 'percent')).toBe('62.5%')
    expect(formatFormulaNumber(8, 'days')).toBe('8d')
    expect(formatFormulaNumber(19.5, 'currency')).toBe('$19.50')
  })
})

describe('computeBaseColumns: rollups + chained formulas', () => {
  it('rolls up incoming wikilinks AND plain-string frontmatter properties, plus markdown tasks', () => {
    const { parsed, notes, index } = buildVault({
      'Authors/Gillian Flynn.md': '---\ntags: [author]\n---\n',
      'Books/Gone Girl.md': '---\nAuthor: "[[Gillian Flynn]]"\nPages: 415\nEnded: 2026-11-05\n---\n- [x] Read part 1\n- [ ] Write review\n',
      'Books/Sharp Objects.md': '---\nAuthor: Gillian Flynn\nPages: 254\nEnded: 2026-11-18\n---\n- [x] Finish book\n'
    })

    const authorNotes = notes.filter((n) => n.path.startsWith('Authors/'))
    const { valuesByPath, errorsByCol } = computeBaseColumns(
      authorNotes,
      [
        // Reference both rollups AND a formula defined AFTER this one to test topological ordering
        { name: 'Avg Pages Check', expr: 'round({Total Pages} / {Book Count}, 1)' }
      ],
      [
        { name: 'Book Count', direction: 'reverse', relationKey: 'Author', targetKey: '', fn: 'count' },
        { name: 'Total Pages', direction: 'reverse', relationKey: 'Author', targetKey: 'Pages', fn: 'sum' },
        { name: 'Last Read', direction: 'reverse', relationKey: 'Author', targetKey: 'Ended', fn: 'latest' },
        { name: 'Task Progress', direction: 'reverse', relationKey: 'Author', targetKey: '_tasks', fn: 'percent_checked' }
      ],
      parsed,
      index,
      '2026-12-01'
    )

    expect(errorsByCol).toEqual({})
    const gf = valuesByPath.get('Authors/Gillian Flynn.md')!
    expect(gf['Book Count']).toBe(2)
    expect(gf['Total Pages']).toBe(669)
    expect(gf['Last Read']).toBe('2026-11-18')
    expect(gf['Task Progress']).toBe(66.7)
    expect(gf['Avg Pages Check']).toBe(334.5)
  })

  it('detects circular formula references without hanging', () => {
    const { parsed, notes, index } = buildVault({ 'A.md': 'hello' })
    const { errorsByCol } = computeBaseColumns(
      notes,
      [
        { name: 'Alpha', expr: 'Beta + 1' },
        { name: 'Beta', expr: 'Alpha + 1' }
      ],
      [],
      parsed,
      index
    )
    expect(errorsByCol.Alpha).toMatch(/Circular/i)
    expect(errorsByCol.Beta).toMatch(/Circular/i)
  })
})
