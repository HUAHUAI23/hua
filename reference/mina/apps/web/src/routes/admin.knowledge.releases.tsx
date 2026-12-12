import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeReleasesPage, knowledgeReleasesSearchSchema } from '../features/admin/knowledge/pages/KnowledgeReleasesPage'
export const Route = createFileRoute('/admin/knowledge/releases')({ validateSearch: input => knowledgeReleasesSearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeReleasesPage search={search} navigate={search => { void navigate({ search }) }} /> }
