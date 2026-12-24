import {
  Bold,
  Italic,
  Strikethrough,
  Highlighter,
  Code,
  Brackets,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  SquareCheck,
  Quote
} from 'lucide-react'
import { useFormatter, type Formatter } from '../lib/formatbus'

const HEADINGS = [Heading1, Heading2, Heading3] as const

/**
 * The formatting bar. It writes the markdown for you on the focused block;
 * mousedown is swallowed so clicks never steal focus or selection from the
 * textarea it's about to act on.
 *
 * It only SHOWS while a line is being edited: a bar of disabled buttons over a
 * note you're reading is clutter (⌘B/⌘I/⌘E work regardless). It floats in a
 * zero-height sticky dock rather than taking a row of the layout, so appearing
 * and disappearing never shifts the text under the caret.
 *
 * Pass `fmt` to bind it to one editor (a normal note renders its own). Omit it
 * and the bar follows the focused editor via formatbus — which is how the
 * journal shows ONE bar at the top of a page stacking an editor per day.
 */
export function FormatBar({ fmt: bound }: { fmt?: Formatter | null }): React.JSX.Element {
  const live = useFormatter()
  const fmt = bound !== undefined ? bound : live
  const block = fmt?.block ?? null
  // Code and table blocks have no inline markdown to apply.
  const canFmt = !!fmt && block !== null && block.type !== 'code' && block.type !== 'table'
  const apply = (open: string, close?: string) => (): void => fmt?.applyInline(open, close)
  const kind =
    (k: 1 | 2 | 3 | 'bullet' | 'ordered' | 'task' | 'quote') =>
    (): void =>
      fmt?.setBlockKind(k)
  const btn = (on: boolean): string => 'fmt-btn' + (on ? ' on' : '')

  return (
    <div className="fmt-dock">
      <div
        className={'fmt-bar' + (canFmt ? '' : ' idle')}
        aria-hidden={!canFmt}
        onMouseDown={(e) => e.preventDefault()}
      >
        <button className="fmt-btn" title="Bold (⌘B)" disabled={!canFmt} onClick={apply('**')}>
          <Bold />
        </button>
        <button className="fmt-btn" title="Italic (⌘I)" disabled={!canFmt} onClick={apply('_')}>
          <Italic />
        </button>
        <button className="fmt-btn" title="Strikethrough" disabled={!canFmt} onClick={apply('~~')}>
          <Strikethrough />
        </button>
        <button className="fmt-btn" title="Highlight" disabled={!canFmt} onClick={apply('==')}>
          <Highlighter />
        </button>
        <button className="fmt-btn" title="Inline code (⌘E)" disabled={!canFmt} onClick={apply('`')}>
          <Code />
        </button>
        <button className="fmt-btn" title="Wikilink" disabled={!canFmt} onClick={apply('[[', ']]')}>
          <Brackets />
        </button>
        <span className="fmt-sep" />
        {([1, 2, 3] as const).map((n) => {
          const Icon = HEADINGS[n - 1]
          return (
            <button
              key={n}
              className={btn(block?.type === 'heading' && block.level === n)}
              title={`Heading ${n}`}
              disabled={!canFmt}
              onClick={kind(n)}
            >
              <Icon />
            </button>
          )
        })}
        <span className="fmt-sep" />
        <button
          className={btn(block?.type === 'bullet' && !block.ordered)}
          title="Bulleted list"
          disabled={!canFmt}
          onClick={kind('bullet')}
        >
          <List />
        </button>
        <button
          className={btn(block?.type === 'bullet' && !!block.ordered)}
          title="Numbered list"
          disabled={!canFmt}
          onClick={kind('ordered')}
        >
          <ListOrdered />
        </button>
        <button className={btn(block?.type === 'task')} title="To-do (⌘↩)" disabled={!canFmt} onClick={kind('task')}>
          <SquareCheck />
        </button>
        <button className={btn(block?.type === 'quote')} title="Quote" disabled={!canFmt} onClick={kind('quote')}>
          <Quote />
        </button>
      </div>
    </div>
  )
}
