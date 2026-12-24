export interface DiffLine {
  kind: 'same' | 'add' | 'del'
  text: string
}

/**
 * Line-level LCS diff between `oldText` (a historical snapshot) and `newText`
 * (the live note). Strips common prefix/suffix lines first so typical edits
 * inside large notes run in sub-millisecond time.
 */
export function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.replace(/\r\n/g, '\n').split('\n')
  const b = newText.replace(/\r\n/g, '\n').split('\n')

  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++

  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }

  const prefix: DiffLine[] = a.slice(0, start).map((text) => ({ kind: 'same', text }))
  const suffix: DiffLine[] = a.slice(endA + 1).map((text) => ({ kind: 'same', text }))

  const midA = a.slice(start, endA + 1)
  const midB = b.slice(start, endB + 1)

  if (midA.length === 0 && midB.length === 0) return [...prefix, ...suffix]
  if (midA.length === 0) return [...prefix, ...midB.map((text): DiffLine => ({ kind: 'add', text })), ...suffix]
  if (midB.length === 0) return [...prefix, ...midA.map((text): DiffLine => ({ kind: 'del', text })), ...suffix]

  // Guard huge diffs so DP table stays bounded (< 1.5M cells)
  if (midA.length * midB.length > 1_500_000) {
    return [
      ...prefix,
      ...midA.map((text): DiffLine => ({ kind: 'del', text })),
      ...midB.map((text): DiffLine => ({ kind: 'add', text })),
      ...suffix
    ]
  }

  const m = midA.length
  const n = midB.length
  const cols = n + 1
  const dp = new Int32Array((m + 1) * cols)

  for (let i = m - 1; i >= 0; i--) {
    const ai = midA[i]
    for (let j = n - 1; j >= 0; j--) {
      if (ai === midB[j]) {
        dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1
      } else {
        const down = dp[(i + 1) * cols + j]
        const right = dp[i * cols + (j + 1)]
        dp[i * cols + j] = down >= right ? down : right
      }
    }
  }

  const mid: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (midA[i] === midB[j]) {
      mid.push({ kind: 'same', text: midA[i] })
      i++
      j++
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      mid.push({ kind: 'del', text: midA[i] })
      i++
    } else {
      mid.push({ kind: 'add', text: midB[j] })
      j++
    }
  }
  while (i < m) mid.push({ kind: 'del', text: midA[i++] })
  while (j < n) mid.push({ kind: 'add', text: midB[j++] })

  return [...prefix, ...mid, ...suffix]
}
