import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { ChevronDown } from 'lucide-react'

/** Last path segment of a vault root, e.g. "/Users/x/Notes" → "Notes". */
function vaultName(root: string): string {
  const parts = root.split('/').filter(Boolean)
  return parts[parts.length - 1] || root
}

/**
 * Sidebar-header vault picker: shows the current vault and, on click, lets you swap to
 * any previously-opened vault, open a new folder, or forget one from the list.
 */
export function VaultSwitcher(): React.JSX.Element | null {
  const workspace = useStore((s) => s.workspace)
  const recents = useStore((s) => s.recentVaults)
  const switchVault = useStore((s) => s.switchVault)
  const openWorkspace = useStore((s) => s.openWorkspace)
  const forgetVault = useStore((s) => s.forgetVault)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!workspace) return null
  const current = workspace.root
  const list = recents.includes(current) ? recents : [current, ...recents]

  return (
    <div className="vault-switcher">
      <button
        type="button"
        className="vault-current"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={current}
      >
        <span className="vault-name">{vaultName(current)}</span>
        <ChevronDown className={'vault-caret' + (open ? ' open' : '')} />
      </button>
      {open && (
        <>
          <div className="vault-backdrop" onClick={() => setOpen(false)} />
          <div className="vault-menu" role="menu">
            {list.map((root) => (
              <div key={root} className={'vault-item' + (root === current ? ' active' : '')}>
                <button
                  type="button"
                  role="menuitem"
                  className="vault-item-name"
                  title={root}
                  onClick={() => {
                    setOpen(false)
                    void switchVault(root)
                  }}
                >
                  {root === current ? '✓ ' : '\u2007\u2007'}
                  {vaultName(root)}
                </button>
                {root !== current && (
                  <button
                    type="button"
                    className="vault-forget"
                    title="Remove from this list (your files stay on disk)"
                    onClick={(e) => {
                      e.stopPropagation()
                      void forgetVault(root)
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
            <div className="vault-sep" />
            <button
              type="button"
              role="menuitem"
              className="vault-item vault-add"
              onClick={() => {
                setOpen(false)
                void openWorkspace()
              }}
            >
              ＋ Open another folder…
            </button>
          </div>
        </>
      )}
    </div>
  )
}
