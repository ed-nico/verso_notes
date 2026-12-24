import { useEffect, useRef, useState } from 'react'
import type { OptionColor } from '../lib/propColors'

/** One coloured value. `color` undefined renders the neutral, uncoloured chip. */
export function OptionChip({
  value,
  color
}: {
  value: string
  color?: OptionColor
}): React.JSX.Element {
  return (
    <span className="opt-chip" data-color={color ?? 'none'}>
      {value}
    </span>
  )
}

export function SelectChip({
  value,
  options,
  colors,
  onCommit,
  autoOpen,
  onClose
}: {
  value: string
  options: string[]
  colors?: Record<string, OptionColor>
  onCommit: (v: string) => void
  autoOpen?: boolean
  onClose?: () => void
}): React.JSX.Element {
  const [open, setOpen] = useState(autoOpen ?? false)
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null)
  const [sel, setSel] = useState(-1)
  const btn = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)

  // Keep an off-list current value selectable so editing the options never hides data.
  const all = value && !options.includes(value) ? [value, ...options] : options
  // Choice 0 is `""` ("none"), followed by `all`
  const choices = ['', ...all]

  const close = (): void => {
    setOpen(false)
    setSel(-1)
    onClose?.()
  }

  useEffect(() => {
    if (!open) return
    const r = btn.current?.getBoundingClientRect()
    if (!r) return
    const width = Math.max(r.width, 150)
    const height = Math.min(choices.length * 30 + 10, 320)
    setAt({
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
      top: r.bottom + 4 + height > window.innerHeight ? Math.max(8, r.top - height - 4) : r.bottom + 4,
      width
    })
    const curIdx = choices.indexOf(value)
    setSel(curIdx >= 0 ? curIdx : 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- choices length/value captured on open
  }, [open, options.length])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node
      if (!menu.current?.contains(t) && !btn.current?.contains(t)) close()
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close only resets state + onClose
  }, [open])

  const pick = (v: string): void => {
    onCommit(v)
    close()
  }

  return (
    <>
      <button
        type="button"
        ref={btn}
        className="sel-chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Choose a value"
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            close()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            if (!open) setOpen(true)
            else setSel((s) => (s + 1) % choices.length)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            if (!open) setOpen(true)
            else setSel((s) => (s <= 0 ? choices.length - 1 : s - 1))
          } else if ((e.key === 'Enter' || e.key === ' ') && open && sel >= 0 && sel < choices.length) {
            e.preventDefault()
            pick(choices[sel])
          }
        }}
      >
        {value ? <OptionChip value={value} color={colors?.[value]} /> : <span className="sel-empty">—</span>}
        <span className="sel-caret">⌄</span>
      </button>
      {open && at && (
        <div
          className="sel-menu"
          role="listbox"
          ref={menu}
          style={{ left: at.left, top: at.top, minWidth: at.width }}
        >
          <div
            role="option"
            aria-selected={value === ''}
            className={'sel-item' + (sel === 0 ? ' kbd-sel' : '')}
            onMouseEnter={() => setSel(0)}
            onClick={() => pick('')}
          >
            <span className="sel-empty">— none</span>
          </div>
          {all.map((o, idx) => (
            <div
              key={o}
              role="option"
              aria-selected={o === value}
              className={'sel-item' + (o === value ? ' on' : '') + (sel === idx + 1 ? ' kbd-sel' : '')}
              onMouseEnter={() => setSel(idx + 1)}
              onClick={() => pick(o)}
            >
              <OptionChip value={o} color={colors?.[o]} />
            </div>
          ))}
        </div>
      )}
    </>
  )
}
