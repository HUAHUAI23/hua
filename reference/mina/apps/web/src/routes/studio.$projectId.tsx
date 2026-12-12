import { lazy, Suspense, useCallback } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { useMessages } from '../app/i18n-provider'
import type { StudioStage } from '../features/series-studio/domain/stage-access'

export const Route = createFileRoute('/studio/$projectId')({
  component: SeriesStudioRoute,
  validateSearch: (search) => z.object({
    stage: z.enum(['script', 'models', 'style', 'episodes']).optional(),
    /** A finished script being delivered here: the import opens with it already chosen. */
    script: z.string().min(1).max(200).optional(),
  }).parse(search),
})

const StudioPage = lazy(() =>
  import('../features/series-studio/components/StudioPage').then((module) => ({
    default: module.StudioPage,
  })),
)

/** The stage lives in the address bar, so a reload comes back to it. */
function SeriesStudioRoute() {
  const { projectId } = Route.useParams()
  const { script, stage } = Route.useSearch()
  const navigate = Route.useNavigate()
  const selectStage = useCallback(
    (next: StudioStage) => {
      void navigate({ replace: true, search: { stage: next } })
    },
    [navigate],
  )
  // The delivery is a one-time arrival: once the page has taken it, a reload must not repeat it.
  const consumeHandoff = useCallback(() => {
    void navigate({ replace: true, search: (current) => ({ ...(current.stage ? { stage: current.stage } : {}) }) })
  }, [navigate])
  return (
    <Suspense fallback={<StudioRouteFallback />}>
      <StudioPage onSelectStage={selectStage} projectId={projectId} stage={stage ?? 'script'}
        {...(script ? { handoffScriptId: script, onHandoffConsumed: consumeHandoff } : {})} />
    </Suspense>
  )
}

function StudioRouteFallback() {
  const m = useMessages()
  return (
    <div className="grid h-dvh w-full place-items-center overflow-hidden bg-background text-foreground">
      <div className="p-2.5 text-xs font-normal text-foreground-quaternary">{m.workflow_canvas_loading()}</div>
    </div>
  )
}
