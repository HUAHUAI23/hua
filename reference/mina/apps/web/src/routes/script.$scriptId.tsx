import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { ScriptWorkbenchPage } from '../features/screenwriting/components/ScriptWorkbenchPage'

export const Route = createFileRoute('/script/$scriptId')({
  component: ScriptWorkbenchRoute,
  validateSearch: (search) => z.object({
    ep: z.coerce.number().int().positive().optional(),
    stage: z.string().max(100).optional(),
  }).parse(search),
})

function ScriptWorkbenchRoute() {
  const { scriptId } = Route.useParams()
  const { ep, stage } = Route.useSearch()
  return <ScriptWorkbenchPage {...(ep ? { episode: ep } : {})} scriptId={scriptId} {...(stage ? { stage } : {})} />
}
