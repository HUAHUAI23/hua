// First: the rest of the app may create ids while its modules load.
import './lib/random-uuid-polyfill'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './app/App'
import { AppProviders } from './app/providers'
import { registerChunkLoadRecovery } from './app/chunk-recovery'
import '@mina/ui/globals.css'
import 'streamdown/styles.css'
import './app/styles.css'

registerChunkLoadRecovery()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
)
