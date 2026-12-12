import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRootRoute, createRouter } from '@tanstack/react-router'
import { I18nProvider } from '../../app/i18n-provider'
import { StudioPage } from '../../features/series-studio/components/StudioPage'
import type { StudioStage } from '../../features/series-studio/domain/stage-access'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
/** The route owns the stage in the app; here plain state stands in for the address bar. */
function StudioHarness() {
  const [stage, setStage] = useState<StudioStage>('script')
  // `?script=<id>` stands in for a delivery from the script workbench.
  const [handoff, setHandoff] = useState(() => new URLSearchParams(window.location.search).get('script') ?? undefined)
  return <StudioPage onSelectStage={setStage} projectId="project_1" stage={stage}
    {...(handoff ? { handoffScriptId: handoff, onHandoffConsumed: () => setHandoff(undefined) } : {})} />
}
const rootRoute = createRootRoute({ component: StudioHarness })
const router = createRouter({ history: createMemoryHistory({ initialEntries: ['/'] }), routeTree: rootRoute })
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={client}><I18nProvider><RouterProvider router={router as never} /></I18nProvider></QueryClientProvider>)
