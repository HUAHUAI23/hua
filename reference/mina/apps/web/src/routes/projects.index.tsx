import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { ProjectsPage } from '../features/projects/components/projects-page'

const ProjectsSearchSchema = z.object({
  action: z.enum(['create-canvas']).optional(),
  q: z.string().optional(),
})

export const Route = createFileRoute('/projects/')({
  component: ProjectsIndexRoute,
  validateSearch: (search) => ProjectsSearchSchema.parse(search),
})

function ProjectsIndexRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return (
    <ProjectsPage
      initialAction={search.action}
      initialQuery={search.q}
      onQueryChange={(q) => void navigate({ replace: true, search: (previous) => ({ ...previous, q }) })}
    />
  )
}
