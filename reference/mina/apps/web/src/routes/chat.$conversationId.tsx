import { createFileRoute } from '@tanstack/react-router'

import { ConversationPage } from '../features/free-chat/components/ConversationPage'

export const Route = createFileRoute('/chat/$conversationId')({ component: ConversationRoute })

function ConversationRoute() {
  const { conversationId } = Route.useParams()
  return <ConversationPage conversationId={conversationId} />
}
