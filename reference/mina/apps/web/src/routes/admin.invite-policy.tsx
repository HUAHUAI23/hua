import { createFileRoute } from '@tanstack/react-router'

import { AdminInvitePolicyPanel } from '../features/growth/components/admin-invite-policy-panel'

export const Route = createFileRoute('/admin/invite-policy')({ component: AdminInvitePolicyPanel })
