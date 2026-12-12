import { createFileRoute } from '@tanstack/react-router'

import { ProjectPage } from '../features/free-chat/components/projects/ProjectPage'

export const Route = createFileRoute('/chat/projects/$projectId')({ component: ProjectRoute })

function ProjectRoute() {
  const { projectId } = Route.useParams()
  return <ProjectPage key={projectId} projectId={projectId} />
}
