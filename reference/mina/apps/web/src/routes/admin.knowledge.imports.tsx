import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeSourcesPage, knowledgeSourceSearchSchema } from '../features/admin/knowledge/pages/KnowledgeSourcesPage'
export const Route = createFileRoute('/admin/knowledge/imports')({ validateSearch: input => knowledgeSourceSearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeSourcesPage search={search} navigate={search => { void navigate({ search }) }} /> }
