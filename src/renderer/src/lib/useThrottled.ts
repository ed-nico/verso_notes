import { useEffect, useRef, useState } from 'react'

/** `value`, but updated at most once per `ms` (trailing edge, so it always lands on
 *  the latest). Passing `resetKey` (e.g. `activePath`) resets immediately when
 *  switching notes so the previous note's word count or outline never flashes. */
export function useThrottled<T>(value: T, ms: number, resetKey?: unknown): T {
  const [out, setOut] = useState(value)
  const last = useRef(0)
  const prevKey = useRef(resetKey)

  if (prevKey.current !== resetKey) {
    prevKey.current = resetKey
    last.current = 0
    if (out !== value) setOut(value)
  }

  useEffect(() => {
    if (out === value) return
    const now = Date.now()
    const wait = last.current === 0 ? 0 : Math.max(0, last.current + ms - now)
    if (wait === 0) {
      last.current = now
      setOut(value)
      return
    }
    const t = setTimeout(() => {
      last.current = Date.now()
      setOut(value)
    }, wait)
    return () => clearTimeout(t)
  }, [value, ms, out])

  return out
}
