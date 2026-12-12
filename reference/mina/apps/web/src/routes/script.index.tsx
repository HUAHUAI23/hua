import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { ScriptListPage } from '../features/screenwriting/components/ScriptListPage'

export const Route = createFileRoute('/script/')({
  component: ScriptListRoute,
  validateSearch: (search) => z.object({ q: z.string().optional() }).parse(search),
})

function ScriptListRoute() {
  const { q } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <ScriptListPage initialQuery={q} onQueryChange={(next) => void navigate({ replace: true, search: { q: next } })} />
}
