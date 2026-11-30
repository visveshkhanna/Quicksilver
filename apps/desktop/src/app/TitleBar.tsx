import { keysFor } from '../keymap/keymap'
import { COLORS } from '../lib/target'
import { activeTab, openDialog, setTheme, togglePanel, useApp } from '../state/app'
import { Icon } from './icons'
import { HoldHint, Kbd, shortcutLabel } from './Kbd'
import { DropItem, DropMenu } from './menu'
import type { ThemeChoice } from './theme'
import { ColorDot } from './ui'

/** A title bar button that shows or hides a side panel. */
function PanelToggle({ panel, side }: { panel: 'navigator' | 'inspector'; side: 'Left' | 'Right' }) {
  const shown = useApp((s) => s.panels[panel])
  const overrides = useApp((s) => s.overrides)
  const keys = shortcutLabel(keysFor(`toggle-${panel}`, overrides))
  const label = `${shown ? 'Hide' : 'Show'} the ${panel}`
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={shown}
      title={keys ? `${label} (${keys})` : label}
      onClick={() => togglePanel(panel)}
      className={`relative rounded p-1 hover:bg-raised ${shown ? 'text-fg' : 'text-muted'}`}
    >
      <Icon name={side === 'Left' ? 'sidebarLeft' : 'sidebarRight'} className="size-4" />
      <HoldHint id={`toggle-${panel}`} place={side === 'Right' ? 'below-end' : 'below'} />
    </button>
  )
}

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'system', label: 'Match the system' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
]

/** Light, dark, or the system's. */
function ThemeMenu() {
  const theme = useApp((s) => s.theme)
  return (
    <DropMenu
      trigger={
        <button
          type="button"
          aria-label="Appearance"
          title="Appearance"
          className="rounded p-1 text-muted hover:bg-raised hover:text-fg"
        >
          <Icon name="theme" className="size-4" />
        </button>
      }
    >
      {THEMES.map((t) => (
        <DropItem key={t.id} onSelect={() => setTheme(t.id)}>
          <span className="flex-1">{t.label}</span>
          <span aria-hidden className={t.id === theme ? 'text-accent' : 'invisible'}>
            ✓
          </span>
          {t.id === theme && <span className="sr-only">(chosen)</span>}
        </DropItem>
      ))}
    </DropMenu>
  )
}

/** The front tab's target (connection ▸ database), its mode, and the switcher. */
export function TitleBar() {
  const tab = useApp((s) => activeTab(s))
  const profile = useApp((s) => s.profiles.find((p) => p.id === tab?.profileId))
  return (
    <header
      className="@container flex h-9 shrink-0 items-center gap-3 border-b border-border bg-panel px-3"
      style={profile?.color ? { boxShadow: `inset 3px 0 0 ${COLORS[profile.color]}` } : undefined}
    >
      <PanelToggle panel="navigator" side="Left" />
      <span className="font-semibold">Quicksilver</span>
      <nav aria-label="Current target" className="flex min-w-0 items-center gap-1.5 text-muted">
        {profile ? (
          <>
            {profile.color && <ColorDot color={profile.color} />}
            <span className="truncate text-fg">{profile.name}</span>
            <span aria-hidden>▸</span>
            <span className="truncate">{tab?.database ?? 'default database'}</span>
          </>
        ) : (
          <span>No database selected</span>
        )}
      </nav>
      <button
        type="button"
        onClick={() => openDialog({ kind: 'switcher' })}
        className="ml-auto flex items-center gap-2 rounded px-1.5 py-0.5 text-muted hover:bg-raised"
      >
        Switch database <Kbd id="switch-database" />
      </button>
      <button
        type="button"
        onClick={() => openDialog({ kind: 'favourites' })}
        aria-label="Favourites and recent queries"
        data-tour="saved"
        title={`Favourites and recent queries (${shortcutLabel(keysFor('run-favourite', useApp.getState().overrides))})`}
        className="relative flex items-center gap-1.5 rounded px-1.5 py-0.5 text-muted hover:bg-raised hover:text-fg"
      >
        <Icon name="star" />
        <span className="@max-[760px]:hidden">Saved</span>
        <HoldHint id="run-favourite" />
      </button>
      <ThemeMenu />
      <PanelToggle panel="inspector" side="Right" />
    </header>
  )
}
