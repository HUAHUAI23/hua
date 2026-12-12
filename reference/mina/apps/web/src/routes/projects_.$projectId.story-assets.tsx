import { createFileRoute } from '@tanstack/react-router'

import { StoryAssetsPage } from '../features/story-assets/components/story-assets-page'

export const Route = createFileRoute('/projects_/$projectId/story-assets')({
  component: StoryAssetsRoute,
})

function StoryAssetsRoute() {
  const { projectId } = Route.useParams()
  return <StoryAssetsPage projectId={projectId} />
}
