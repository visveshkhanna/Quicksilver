import { isTauri } from '@tauri-apps/api/core'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { guardContextMenu } from './app/nativeMenu'
import { guardQuit } from './app/quit'
import { applyTheme } from './app/theme'
import { boot, errorText, say } from './state/app'
import { loadPanelLayout } from './state/layoutStorage'
import { startUpdateChecks } from './state/updates'
import './styles.css'

guardContextMenu()

const root = document.getElementById('root')
if (!root) throw new Error('index.html has no #root element')

async function start() {
  // The OS's palette until the saved choice is read, so nothing flashes.
  applyTheme('system')
  // In a plain browser (`pnpm dev:web`) there is no backend to load from.
  if (isTauri()) {
    try {
      await guardQuit().catch(() => {})
      await Promise.all([boot(), loadPanelLayout()])
      // A development build is never offered a release.
      if (!import.meta.env.DEV) void startUpdateChecks()
    } catch (err) {
      say(`Could not load saved state: ${errorText(err)}`, true)
    }
  }
  createRoot(root as HTMLElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void start()
