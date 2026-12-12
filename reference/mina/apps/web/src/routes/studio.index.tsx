import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { SeriesProjectsPage } from '../features/series-studio/components/SeriesProjectsPage'

export const Route = createFileRoute('/studio/')({
  component: SeriesProjectsRoute,
  validateSearch: (search) => z.object({ q: z.string().optional() }).parse(search),
})

function SeriesProjectsRoute() {
  const { q } = Route.useSearch()
  const navigate = Route.useNavigate()
  return <SeriesProjectsPage initialQuery={q} onQueryChange={(next) => void navigate({ replace: true, search: { q: next } })} />
}
