import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { EmptyConversation } from '../features/free-chat/components/EmptyConversation'

export const Route = createFileRoute('/chat/')({
  component: NewConversationRoute,
  validateSearch: (search) => z.object({ pack: z.string().max(200).optional(), preset: z.string().max(200).optional(), project: z.string().max(200).optional() }).parse(search),
})

function NewConversationRoute() {
  const { pack, preset, project } = Route.useSearch()
  return <EmptyConversation key={`${pack ?? ''}:${preset ?? ''}:${project ?? ''}`} initialPackId={pack} initialPresetId={preset} initialProjectId={project} />
}
