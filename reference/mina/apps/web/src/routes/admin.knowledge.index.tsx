import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeBasesPage, knowledgeBaseSearchSchema } from '../features/admin/knowledge/pages/KnowledgeBasesPage'
export const Route = createFileRoute('/admin/knowledge/')({ validateSearch: input => knowledgeBaseSearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeBasesPage search={search} navigate={search => { void navigate({ search }) }} /> }
