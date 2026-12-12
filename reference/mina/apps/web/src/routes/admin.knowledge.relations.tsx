import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeRelationsPage, knowledgeRelationsSearchSchema } from '../features/admin/knowledge/pages/KnowledgeRelationsPage'
export const Route = createFileRoute('/admin/knowledge/relations')({ validateSearch: input => knowledgeRelationsSearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeRelationsPage search={search} navigate={search => { void navigate({ search }) }} /> }
