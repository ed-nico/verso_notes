import { useEffect, useState } from 'react'
import { useStore, EDITOR_FONTS, EDITOR_SIZES, READING_WIDTHS, ACCENTS, type IndentGuides } from '../store'

const GUIDE_MODES: { value: IndentGuides; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'plain', label: 'Lines' },
  { value: 'rainbow', label: 'Rainbow' }
]

export function Settings({ onClose }: { onClose: () => void }): React.JSX.Element {
  // Update check state: null = not checked, false = unreachable, object = result.
  const [updateInfo, setUpdateInfo] = useState<{ current: string; latest: string; url: string } | null | false>(null)
  const [checking, setChecking] = useState(false)
  const runUpdateCheck = async (): Promise<void> => {
    setChecking(true)
    try {
      setUpdateInfo((await window.verso.checkUpdates()) ?? false)
    } finally {
      setChecking(false)
    }
  }
  const workspace = useStore((s) => s.workspace)
  const openWorkspace = useStore((s) => s.openWorkspace)
  const theme = useStore((s) => s.theme)
  const setTheme = useStore((s) => s.setTheme)
  const accent = useStore((s) => s.accent)
  const setAccent = useStore((s) => s.setAccent)
  const customCss = useStore((s) => s.customCss)
  const editorFont = useStore((s) => s.editorFont)
  const setEditorFont = useStore((s) => s.setEditorFont)
  const editorFontSize = useStore((s) => s.editorFontSize)
  const readingWidth = useStore((s) => s.readingWidth)
  const setReadingWidth = useStore((s) => s.setReadingWidth)
  const setEditorFontSize = useStore((s) => s.setEditorFontSize)
  const indentGuides = useStore((s) => s.indentGuides)
  const setIndentGuides = useStore((s) => s.setIndentGuides)
  const spellcheck = useStore((s) => s.spellcheck)
  const setSpellcheck = useStore((s) => s.setSpellcheck)
  const smartLinkTitles = useStore((s) => s.smartLinkTitles)
  const setSmartLinkTitles = useStore((s) => s.setSmartLinkTitles)
  const homeJournal = useStore((s) => s.homeJournal)
  const setHomeJournal = useStore((s) => s.setHomeJournal)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="modal-overlay" onMouseDown={onClose}>
      <div
        className="modal settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <span>Settings</span>
          <button className="icon-btn" onClick={onClose} title="Close">
            ✕
          </button>
        </div>

        <div className="settings-body">
        <div className="settings-section">
          <div className="settings-label">Vault</div>
          <div className="settings-path">{workspace?.root ?? 'No folder open'}</div>
          <button className="btn" onClick={() => void openWorkspace().then(onClose)}>
            Open a folder…
          </button>
          <div className="settings-hint">
            Pick any folder of Markdown notes. Verso reads and writes plain <code>.md</code> files —
            nothing leaves your disk.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Appearance</div>
          <div className="seg">
            <button className={'seg-btn' + (theme === 'dark' ? ' active' : '')} onClick={() => setTheme('dark')}>
              ☾ Dark
            </button>
            <button className={'seg-btn' + (theme === 'paper' ? ' active' : '')} onClick={() => setTheme('paper')}>
              ❧ Paper
            </button>
            <button className={'seg-btn' + (theme === 'light' ? ' active' : '')} onClick={() => setTheme('light')}>
              ☀ Light
            </button>
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Accent</div>
          <div className="accent-row">
            {ACCENTS.map((a) => (
              <button
                key={a.key}
                className={'accent-swatch' + (accent === a.key ? ' active' : '')}
                style={{ background: theme === 'dark' ? a.dark.accent : a.light.accent }}
                title={a.label}
                aria-label={`Accent: ${a.label}`}
                onClick={() => setAccent(a.key)}
              />
            ))}
          </div>
          <div className="settings-hint">
            Colours links, buttons, and selection. For deeper theming, put CSS in{' '}
            <code>.verso/custom.css</code> inside your vault — it loads on start and hot-reloads on
            save{customCss !== null ? ' (currently active)' : ''}.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Editor font</div>
          {/* Wraps, because there are more faces than fit one row — and each button
              is set in its own face, so the control is its own specimen sheet. */}
          <div className="seg seg-wrap">
            {EDITOR_FONTS.map((f) => (
              <button
                key={f.key}
                className={'seg-btn' + (editorFont === f.key ? ' active' : '')}
                style={{ fontFamily: f.stack }}
                onClick={() => setEditorFont(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="settings-hint">
            System faces only — Verso never fetches a font, so one your machine lacks falls back to
            the nearest it has.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Font size</div>
          <div className="seg">
            {EDITOR_SIZES.map((s) => (
              <button
                key={s}
                className={'seg-btn' + (editorFontSize === s ? ' active' : '')}
                onClick={() => setEditorFontSize(s)}
              >
                {s}
              </button>
            ))}
          </div>
          <div className="settings-hint">Sets the size and typeface of the writing area. Code stays monospace.</div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Reading width</div>
          <div className="seg">
            {READING_WIDTHS.map((w) => (
              <button
                key={w.key}
                className={'seg-btn' + (readingWidth === w.key ? ' active' : '')}
                onClick={() => setReadingWidth(w.key)}
              >
                {w.label}
              </button>
            ))}
          </div>
          <div className="settings-hint">
            How far a line of prose runs before it wraps. Applies to notes, the journal and
            backlinks alike; wide panels on either side still narrow it.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Check spelling</div>
          <div className="seg">
            <button className={'seg-btn' + (spellcheck ? ' active' : '')} onClick={() => setSpellcheck(true)}>
              On
            </button>
            <button className={'seg-btn' + (!spellcheck ? ' active' : '')} onClick={() => setSpellcheck(false)}>
              Off
            </button>
          </div>
          <div className="settings-hint">
            Underlines misspelled words as you write, including in the block you’re editing. Right-click one for
            corrections, or to add it to the dictionary. Your note names, aliases and tags all count as known
            words, so your own vocabulary isn’t flagged.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Indent guides</div>
          <div className="seg">
            {GUIDE_MODES.map((g) => (
              <button
                key={g.value}
                className={'seg-btn' + (indentGuides === g.value ? ' active' : '')}
                onClick={() => setIndentGuides(g.value)}
              >
                {g.label}
              </button>
            ))}
          </div>
          <div className="settings-hint">
            Vertical lines down the outline’s indent levels. Rainbow gives each depth its own colour, which
            makes a deep outline easier to read at a glance.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">On launch</div>
          <div className="seg">
            <button className={'seg-btn' + (homeJournal ? ' active' : '')} onClick={() => setHomeJournal(true)}>
              ☼ Today
            </button>
            <button className={'seg-btn' + (!homeJournal ? ' active' : '')} onClick={() => setHomeJournal(false)}>
              Last note
            </button>
          </div>
          <div className="settings-hint">
            Open on the Journal, with today at the top — capture first, file later. Takes effect
            the next time a vault is opened. ⌘D goes to today from anywhere.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Smart link titles</div>
          <div className="seg">
            <button
              className={'seg-btn' + (smartLinkTitles ? ' active' : '')}
              onClick={() => setSmartLinkTitles(true)}
            >
              On
            </button>
            <button
              className={'seg-btn' + (!smartLinkTitles ? ' active' : '')}
              onClick={() => setSmartLinkTitles(false)}
            >
              Off
            </button>
          </div>
          <div className="settings-hint">
            When you paste a bare URL, Verso fetches that page once to turn it into a titled
            link. This is the only feature that makes a network request by itself — turn it
            off and pasted URLs stay as-is.
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">Updates</div>
          <button className="btn" disabled={checking} onClick={() => void runUpdateCheck()}>
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
          {updateInfo && (
            <div className="settings-hint">
              {updateInfo.latest === updateInfo.current ? (
                <>You're on the latest version ({updateInfo.current}).</>
              ) : (
                <>
                  Version {updateInfo.latest} is available (you have {updateInfo.current}) —{' '}
                  <a href={updateInfo.url} target="_blank" rel="noreferrer">
                    open the releases page
                  </a>
                  .
                </>
              )}
            </div>
          )}
          {updateInfo === false && <div className="settings-hint">Couldn't reach GitHub — try again later.</div>}
          <div className="settings-hint">
            One request to GitHub, only when you click — Verso never checks automatically.
          </div>
        </div>
        </div>
      </div>
    </div>
  )
}
