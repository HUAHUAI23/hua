import { createFileRoute } from '@tanstack/react-router'

import { AdminMembershipAccessPanel } from '../features/growth/components/admin-membership-access-panel'

export const Route = createFileRoute('/admin/membership-access')({ component: AdminMembershipAccessPanel })
