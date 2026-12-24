import { useStore } from '../store'
import { renderInline } from './InlineMarkdown'
import { formatShort } from '../lib/dates'
import type { Todo } from '../lib/todos'

export function TodoItem({ todo, showDate = false }: { todo: Todo; showDate?: boolean }): React.JSX.Element {
  const toggleTask = useStore((s) => s.toggleTask)
  const openNote = useStore((s) => s.openNote)
  const openInSidePane = useStore((s) => s.openInSidePane)
  const navigate = useStore((s) => s.navigate)
  const openTag = useStore((s) => s.openTag)
  const resolveLink = useStore((s) => s.resolveLink)
  // Subscribe to `files` + `index` so link styling refreshes when files or aliases change.
  useStore((s) => s.fileResolver)
  useStore((s) => s.index)
  const isResolved = (raw: string): boolean => resolveLink(raw) !== null
  const openSource = (side: boolean): void => (side ? openInSidePane(todo.sourcePath) : openNote(todo.sourcePath))
  return (
    <div className={'todo-item' + (todo.checked ? ' done' : '')}>
      <input type="checkbox" checked={todo.checked} onChange={() => toggleTask(todo.sourcePath, todo.line)} />
      <span className="todo-text">
        {todo.crumbs.length > 0 && (
          <span className="todo-crumbs" title={todo.crumbs.join(' › ')}>
            {todo.crumbs.join(' › ')} ›{' '}
          </span>
        )}
        {todo.text
          ? renderInline(todo.text, { isResolved, onNavigate: navigate, onTag: openTag })
          : '(empty task)'}
      </span>
      {showDate && todo.date && <span className="todo-date">{formatShort(todo.date)}</span>}
      {/* ⌘/Ctrl-click opens a split, like every other note link in the app. */}
      <span
        className="todo-source"
        role="link"
        tabIndex={0}
        onClick={(e) => openSource(e.metaKey || e.ctrlKey)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            openSource(e.metaKey || e.ctrlKey)
          }
        }}
      >
        {todo.sourceName}
      </span>
    </div>
  )
}
