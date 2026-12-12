import { createFileRoute } from '@tanstack/react-router'

import { AgentStartPage } from '../features/agent-plaza/components/AgentStartPage'

export const Route = createFileRoute('/agents/$agentKey')({ component: AgentStartRoute })

function AgentStartRoute() {
  const { agentKey } = Route.useParams()
  return <AgentStartPage key={agentKey} agentKey={agentKey} />
}
