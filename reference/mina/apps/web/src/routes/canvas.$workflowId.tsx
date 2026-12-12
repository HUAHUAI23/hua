import { lazy, Suspense } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { useMessages } from '../app/i18n-provider'
import '../features/workflow-canvas/workflow-canvas.css'

export const Route = createFileRoute('/canvas/$workflowId')({
  component: WorkflowCanvasRoute,
  validateSearch: (search) => z.object({
    returnTab: z.enum(['script', 'assets', 'storyboard', 'cut']).optional().catch(undefined),
  }).parse(search),
})

const WorkflowCanvasPage = lazy(() =>
  import('../features/workflow-canvas/components/WorkflowCanvasPage').then((module) => ({
    default: module.WorkflowCanvasPage,
  })),
)

function WorkflowCanvasRoute() {
  const { workflowId } = Route.useParams()
  const { returnTab } = Route.useSearch()
  return (
    <Suspense fallback={<CanvasRouteFallback />}>
      <WorkflowCanvasPage returnTab={returnTab} workflowId={workflowId} />
    </Suspense>
  )
}

function CanvasRouteFallback() {
  const m = useMessages()

  return (
    <div className="grid h-dvh w-screen place-items-center overflow-hidden bg-background text-foreground">
      <div className="p-2.5 text-xs font-normal text-foreground-quaternary">{m.workflow_canvas_loading()}</div>
    </div>
  )
}
