import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from '@tanstack/react-router'

import { I18nProvider } from '../../app/i18n-provider'
import { ScriptListPage } from '../../features/screenwriting/components/ScriptListPage'
import { PlaybookLibraryPage } from '../../features/screenwriting/components/PlaybookLibraryPage'
import { SeriesProjectsPage } from '../../features/series-studio/components/SeriesProjectsPage'
import { AuthProvider } from '../../features/auth/components/auth-provider'
import '@mina/ui/globals.css'
import '../../app/styles.css'

/** Production script surfaces over mocked HTTP. */
const client = new QueryClient({ defaultOptions: { mutations: { retry: false }, queries: { retry: false } } })

const params = new URLSearchParams(window.location.search)
const rootRoute = createRootRoute({ component: params.has('methods') ? PlaybookLibraryPage : params.has('series') ? SeriesProjectsPage : ScriptListPage })
const router = createRouter({
  history: createMemoryHistory({ initialEntries: ['/'] }),
  routeTree: rootRoute,
})

createRoot(window.document.getElementById('root')!).render(
  <QueryClientProvider client={client}>
    <I18nProvider>
      <AuthProvider>
        <div className="h-dvh">
          <RouterProvider basepath="/" router={router as never} />
        </div>
      </AuthProvider>
    </I18nProvider>
  </QueryClientProvider>,
)
