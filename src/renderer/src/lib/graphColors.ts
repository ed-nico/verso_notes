import { useEffect, useState } from 'react'
import { useStore } from '../store'

/** The palette slice the canvas graphs paint with, resolved from the CSS variables. */
export interface GraphColors {
  bg: string
  text: string
  textDim: string
  textFaint: string
  border: string
  bgHover: string
  accent: string
  accentDim: string
  link: string
}

const EMPTY_COLORS: GraphColors = {
  bg: '#000',
  text: '#fff',
  textDim: '#aaa',
  textFaint: '#666',
  border: '#333',
  bgHover: '#222',
  accent: '#6c8cff',
  accentDim: '#5a78e6',
  link: '#82aaff'
}

const readGraphColors = (): GraphColors => {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string): string => css.getPropertyValue(name).trim()
  return {
    bg: v('--bg'),
    text: v('--text'),
    textDim: v('--text-dim'),
    textFaint: v('--text-faint'),
    border: v('--border'),
    bgHover: v('--bg-hover'),
    accent: v('--accent'),
    accentDim: v('--accent-dim'),
    link: v('--link')
  }
}

/**
 * Resolved theme/accent colors for canvas drawing (canvas can't use `var(...)`).
 * When `enabled` is false (e.g. a folded LocalGraph), skips `getComputedStyle`.
 */
export function useGraphColors(enabled = true): GraphColors {
  const theme = useStore((s) => s.theme)
  const accent = useStore((s) => s.accent)
  const [colors, setColors] = useState<GraphColors>(() => (enabled ? readGraphColors() : EMPTY_COLORS))
  useEffect(() => {
    if (!enabled) return
    const raf = requestAnimationFrame(() => setColors(readGraphColors()))
    return () => cancelAnimationFrame(raf)
  }, [theme, accent, enabled])
  return colors
}
