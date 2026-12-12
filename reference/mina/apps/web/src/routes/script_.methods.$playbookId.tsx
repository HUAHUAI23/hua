import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'
import { ScriptStageSchema } from '@mina/contracts/modules/screenwriting'

import { PlaybookEditorPage } from '../features/screenwriting/components/PlaybookEditorPage'

export const Route = createFileRoute('/script_/methods/$playbookId')({
  component: PlaybookEditorRoute,
  validateSearch: (search) => z.object({ stage: ScriptStageSchema.default(1) }).parse(search),
})

function PlaybookEditorRoute() {
  const { playbookId } = Route.useParams()
  const { stage } = Route.useSearch()
  return <PlaybookEditorPage initialStage={stage} playbookId={playbookId} />
}
