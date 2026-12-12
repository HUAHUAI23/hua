import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'

import { I18nProvider } from '../../app/i18n-provider'
import { ScriptImportDialog, type ScriptImportRequest } from '../../features/series-studio/components/script/ScriptImportDialog'
import '@mina/ui/globals.css'
import '../../app/styles.css'

/**
 * The production import dialog over mocked HTTP. The paste box is the reason
 * this harness exists: the bug it regressed on only appears in a real browser,
 * where a pasted feature-length script grows an auto-sizing textarea until the
 * dialog leaves the viewport.
 */
const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })

function Harness() {
  const [open, setOpen] = useState(true)
  const [submitted, setSubmitted] = useState<ScriptImportRequest>()

  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4">
      <button className="rounded-md border border-border px-3 py-1.5 text-sm" onClick={() => setOpen(true)} type="button">
        Open import
      </button>
      <pre data-testid="submitted" className="text-xs">{submitted ? JSON.stringify(submitted) : ''}</pre>
      <ScriptImportDialog
        onOpenChange={setOpen}
        onSubmit={(request) => {
          setSubmitted(request)
          setOpen(false)
        }}
        open={open}
      />
    </main>
  )
}

const rootRoute = createRootRoute({ component: Harness })
const router = createRouter({
  history: createMemoryHistory({ initialEntries: ['/'] }),
  routeTree: rootRoute,
})

createRoot(window.document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <I18nProvider>
      <RouterProvider basepath="/" router={router as never} />
    </I18nProvider>
  </QueryClientProvider>,
)
