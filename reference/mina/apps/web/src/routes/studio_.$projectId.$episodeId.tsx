import { lazy, Suspense, useCallback } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { useMessages } from '../app/i18n-provider'
import type { EpisodeStage } from '../features/series-studio/domain/episode-stage'
import '../features/workflow-canvas/workflow-canvas.css'

export const Route = createFileRoute('/studio_/$projectId/$episodeId')({
  component: EpisodeRoute,
  validateSearch: (search) => z.object({
    tab: z.enum(['script', 'assets', 'storyboard', 'cut']).optional(),
  }).parse(search),
})

const EpisodePage = lazy(() =>
  import('../features/series-studio/components/episode/EpisodePage').then((module) => ({
    default: module.EpisodePage,
  })),
)

/**
 * The stage lives in the address bar, so a reload comes back to the stage you
 * were working in. The page is keyed by episode alone: a stage switch is not a
 * new page, and re-keying it here would tear the canvas runtime down and
 * reconnect Yjs every time someone moved between the four stages.
 */
function EpisodeRoute() {
  const { episodeId, projectId } = Route.useParams()
  const { tab } = Route.useSearch()
  const navigate = Route.useNavigate()
  const selectTab = useCallback(
    (next: EpisodeStage) => {
      // Replace: the four stages of one episode are one place, and stepping
      // back through every stage visit is not what the back button is for.
      void navigate({ replace: true, search: { tab: next } })
    },
    [navigate],
  )
  return (
    <Suspense fallback={<EpisodeRouteFallback />}>
      <EpisodePage
        episodeId={episodeId}
        key={episodeId}
        onSelectTab={selectTab}
        projectId={projectId}
        tab={tab ?? 'script'}
      />
    </Suspense>
  )
}

function EpisodeRouteFallback() {
  const m = useMessages()
  return (
    <div className="grid h-dvh w-full place-items-center overflow-hidden bg-background text-foreground">
      <div className="p-2.5 text-xs font-normal text-foreground-quaternary">{m.workflow_canvas_loading()}</div>
    </div>
  )
}
