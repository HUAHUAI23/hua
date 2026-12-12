import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Outlet, RouterProvider } from '@tanstack/react-router'
import { I18nProvider } from '../../app/i18n-provider'
import { AppShell } from '../../app/app-shell'
import { AuthProvider, useAuth } from '../../features/auth/components/auth-provider'
import { KnowledgeShell } from '../../features/admin/knowledge/components/KnowledgeShell'
import { KnowledgeBasesPage, knowledgeBaseSearchSchema } from '../../features/admin/knowledge/pages/KnowledgeBasesPage'
import { KnowledgeEntriesPage, knowledgeEntrySearchSchema } from '../../features/admin/knowledge/pages/KnowledgeEntriesPage'
import { KnowledgeRelationsPage, knowledgeRelationsSearchSchema } from '../../features/admin/knowledge/pages/KnowledgeRelationsPage'
import { KnowledgeSourcesPage, knowledgeSourceSearchSchema } from '../../features/admin/knowledge/pages/KnowledgeSourcesPage'
import { KnowledgeModelsPage, knowledgeModelsSearchSchema } from '../../features/admin/knowledge/pages/KnowledgeModelsPage'
import { KnowledgeReleasesPage, knowledgeReleasesSearchSchema } from '../../features/admin/knowledge/pages/KnowledgeReleasesPage'
import { KnowledgeLabPage } from '../../features/admin/knowledge/pages/KnowledgeLabPage'
import '@mina/ui/globals.css'
import '../../app/styles.css'

const cache = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
function Root() { const auth = useAuth(); return <AppShell><button type="button" data-testid="revoke-role" className="sr-only" onClick={() => { if (auth.user) auth.updateAuthenticatedUser({ ...auth.user, role: 'user' }) }}>Revoke local role</button><Outlet /></AppShell> }
const root = createRootRoute({ component: Root })
const shell = createRoute({ getParentRoute: () => root, path: '/admin/knowledge', component: KnowledgeShell })
const bases = createRoute({ getParentRoute: () => shell, path: '/', validateSearch: input => knowledgeBaseSearchSchema.parse(input), component: () => { const search = bases.useSearch(), navigate = bases.useNavigate(); return <KnowledgeBasesPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const entries = createRoute({ getParentRoute: () => shell, path: '/entries', validateSearch: input => knowledgeEntrySearchSchema.parse(input), component: () => { const search = entries.useSearch(), navigate = entries.useNavigate(); return <KnowledgeEntriesPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const sources = createRoute({ getParentRoute: () => shell, path: '/imports', validateSearch: input => knowledgeSourceSearchSchema.parse(input), component: () => { const search = sources.useSearch(), navigate = sources.useNavigate(); return <KnowledgeSourcesPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const relations = createRoute({ getParentRoute: () => shell, path: '/relations', validateSearch: input => knowledgeRelationsSearchSchema.parse(input), component: () => { const search = relations.useSearch(), navigate = relations.useNavigate(); return <KnowledgeRelationsPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const models = createRoute({ getParentRoute: () => shell, path: '/models', validateSearch: input => knowledgeModelsSearchSchema.parse(input), component: () => { const search = models.useSearch(), navigate = models.useNavigate(); return <KnowledgeModelsPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const releases = createRoute({ getParentRoute: () => shell, path: '/releases', validateSearch: input => knowledgeReleasesSearchSchema.parse(input), component: () => { const search = releases.useSearch(), navigate = releases.useNavigate(); return <KnowledgeReleasesPage search={search} navigate={search => { void navigate({ search }) }} /> } })
const lab = createRoute({ getParentRoute: () => shell, path: '/lab', component: KnowledgeLabPage })
const router = createRouter({ history: createMemoryHistory({ initialEntries: [new URLSearchParams(location.search).get('path') ?? '/admin/knowledge'] }), routeTree: root.addChildren([shell.addChildren([bases, entries, sources, relations, models, releases, lab])]) })
Object.assign(window, { knowledgeTestCache: cache })
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={cache}><I18nProvider><AuthProvider><RouterProvider router={router as never} /></AuthProvider></I18nProvider></QueryClientProvider>)
