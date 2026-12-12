import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeModelsPage, knowledgeModelsSearchSchema } from '../features/admin/knowledge/pages/KnowledgeModelsPage'
export const Route = createFileRoute('/admin/knowledge/models')({ validateSearch: input => knowledgeModelsSearchSchema.parse(input), component: Page })
function Page() { const search = Route.useSearch(), navigate = Route.useNavigate(); return <KnowledgeModelsPage search={search} navigate={search => { void navigate({ search }) }} /> }
