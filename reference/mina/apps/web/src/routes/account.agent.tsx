import { createFileRoute } from '@tanstack/react-router'
import { z } from 'zod'

import { AgentSettingsPage } from '../features/agent-settings/components/agent-settings-page'

const AgentSettingsSearchSchema = z.object({
  tab: z.enum(['models', 'packages']).optional().catch(undefined),
  /** Arriving from "list a package" with nothing to list: open the new-package dialog. */
  create: z.boolean().optional().catch(undefined),
})

export const Route = createFileRoute('/account/agent')({
  component: AgentSettingsRoute,
  validateSearch: (search) => AgentSettingsSearchSchema.parse(search),
})

function AgentSettingsRoute() {
  const search = Route.useSearch()
  const navigate = Route.useNavigate()
  return <AgentSettingsPage
    tab={search.tab ?? 'models'}
    create={search.create === true}
    onTabChange={tab => void navigate({ search: tab === 'models' ? {} : { tab }, replace: true })}
    onCreateOpened={() => void navigate({ search: { tab: 'packages' }, replace: true })}
  />
}
