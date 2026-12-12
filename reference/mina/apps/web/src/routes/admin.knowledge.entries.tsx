import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeEntriesPage, knowledgeEntrySearchSchema } from '../features/admin/knowledge/pages/KnowledgeEntriesPage'
export const Route = createFileRoute('/admin/knowledge/entries')({ validateSearch: input => knowledgeEntrySearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeEntriesPage search={search} navigate={search => { void navigate({ search }) }} /> }
