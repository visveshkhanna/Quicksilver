import { useEffect, useRef } from 'react'
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels'
import { AboutDialog } from '../features/about/About'
import { AgentApprovalDialog, AgentsDialog } from '../features/agents/AgentsDialog'
import { ConnectionForm } from '../features/connections/ConnectionForm'
import { ImportConnections } from '../features/connections/ImportConnections'
import { PasswordPrompt } from '../features/connections/PasswordPrompt'
import { CreateNamed, ReviewCreate } from '../features/create/CreateDialogs'
import { Confirm, ConfirmRun, InsertRow, Prompt, ReviewChanges } from '../features/editing/EditDialogs'
import { SidePanel } from '../features/inspector/Inspector'
import { Navigator } from '../features/navigator/Navigator'
import { Tour } from '../features/onboarding/Tour'
import { Shortcuts } from '../features/settings/Shortcuts'
import {
  CommandPalette,
  DatabaseSwitcher,
  FavouritePicker,
  GoToObject,
  SourcePicker,
} from '../features/switcher/Switchers'
import { LinksDialog } from '../features/workspace/LinksDialog'
import { Workspace } from '../features/workspace/Workspace'
import { listenToAgents, listenToMenu, loadMcp } from '../state/agents'
import { useApp } from '../state/app'
import { panelStorage } from '../state/layoutStorage'
import { loadLinks } from '../state/links'
import { loadNotes } from '../state/notes'
import { startTourOnce } from '../state/onboarding'
import { useShortcuts } from './commands'
import { watchHold } from './hold'
import { StatusBar } from './StatusBar'
import { TitleBar } from './TitleBar'

const SEPARATOR = 'w-px bg-border transition-colors hover:bg-accent data-[separator=active]:bg-accent'

/** The window: title bar, navigator | workspace | inspector, status bar. */
export function App() {
  useShortcuts()
  useEffect(() => watchHold(), [])
  useEffect(() => {
    void loadMcp()
    void loadNotes()
    void loadLinks()
    return listenToAgents()
  }, [])
  // The app menu's own items (About, Check for Updates).
  useEffect(() => listenToMenu(), [])
  // The tour, once, when the first connection arrives (made, imported, or the sample).
  const hasConnections = useApp((s) => s.profiles.length > 0)
  const hadConnections = useRef(hasConnections)
  useEffect(() => {
    if (hasConnections && !hadConnections.current) startTourOnce()
    hadConnections.current = hasConnections
  }, [hasConnections])
  const panels = useApp((s) => s.panels)
  const dialog = useApp((s) => s.dialog)
  const layout = useDefaultLayout({
    id: `main-panels-${panels.navigator ? 'n' : ''}${panels.inspector ? 'i' : ''}`,
    storage: panelStorage,
  })

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Group
        orientation="horizontal"
        className="min-h-0 flex-1"
        defaultLayout={layout.defaultLayout}
        onLayoutChanged={layout.onLayoutChanged}
      >
        {panels.navigator && (
          <>
            <Panel id="navigator" defaultSize="260px" minSize="180px" maxSize="50%">
              <Navigator />
            </Panel>
            <Separator className={SEPARATOR} />
          </>
        )}
        <Panel id="workspace" minSize="30%">
          <Workspace />
        </Panel>
        {panels.inspector && (
          <>
            <Separator className={SEPARATOR} />
            <Panel id="inspector" defaultSize="280px" minSize="200px" maxSize="40%">
              <SidePanel />
            </Panel>
          </>
        )}
      </Group>
      <StatusBar />
      {dialog?.kind === 'switcher' && <DatabaseSwitcher />}
      {dialog?.kind === 'addSource' && <SourcePicker tabId={dialog.tabId} />}
      {dialog?.kind === 'links' && <LinksDialog tabId={dialog.tabId} />}
      {dialog?.kind === 'goto' && <GoToObject />}
      {dialog?.kind === 'palette' && <CommandPalette />}
      {dialog?.kind === 'favourites' && <FavouritePicker />}
      {dialog?.kind === 'agents' && <AgentsDialog />}
      {dialog?.kind === 'about' && <AboutDialog />}
      {dialog?.kind === 'agentApproval' && <AgentApprovalDialog key={dialog.approval.id} />}
      {dialog?.kind === 'shortcuts' && <Shortcuts />}
      {dialog?.kind === 'connection' && (
        <ConnectionForm profileId={dialog.profileId} pasteUrl={dialog.pasteUrl} project={dialog.project} />
      )}
      {dialog?.kind === 'review' && <ReviewChanges />}
      {dialog?.kind === 'confirmRun' && <ConfirmRun />}
      {dialog?.kind === 'confirm' && <Confirm />}
      {dialog?.kind === 'prompt' && <Prompt />}
      {dialog?.kind === 'importConnections' && <ImportConnections />}
      {dialog?.kind === 'insertRow' && <InsertRow />}
      {dialog?.kind === 'createNamed' && (
        <CreateNamed key={`${dialog.what}${dialog.profileId}${dialog.database}`} />
      )}
      {dialog?.kind === 'reviewCreate' && <ReviewCreate />}
      <PasswordPrompt />
      <Tour />
    </div>
  )
}
