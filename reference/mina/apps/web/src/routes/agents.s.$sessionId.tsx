import { createFileRoute } from '@tanstack/react-router'

// Registers the panels of the capability packs the session shell can show.
import '../features/agent-capabilities/production/register'
import { SessionPage } from '../features/agent-session/components/SessionPage'

export const Route = createFileRoute('/agents/s/$sessionId')({ component: SessionRoute })

function SessionRoute() {
  const { sessionId } = Route.useParams()
  return <SessionPage sessionId={sessionId} />
}
