import { createFileRoute } from '@tanstack/react-router'

import { InvitesPanel } from '../features/growth/components/invites-panel'

export const Route = createFileRoute('/account/invites')({ component: InvitesPanel })
