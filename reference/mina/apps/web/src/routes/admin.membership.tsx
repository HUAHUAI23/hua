import { createFileRoute } from '@tanstack/react-router'

import { AdminMembershipPanel } from '../features/growth/components/admin-membership-panel'

export const Route = createFileRoute('/admin/membership')({ component: AdminMembershipPanel })
