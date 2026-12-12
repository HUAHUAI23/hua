import { createFileRoute } from '@tanstack/react-router'

import { AdminGrowthSwitchPanel } from '../features/growth/components/admin-growth-switch-panel'

export const Route = createFileRoute('/admin/growth')({ component: AdminGrowthSwitchPanel })
