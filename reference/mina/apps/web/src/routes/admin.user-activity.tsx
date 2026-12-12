import { createFileRoute } from '@tanstack/react-router'
import { UserActivityPanel } from '../features/user-activity/components/user-activity-panel'

export const Route = createFileRoute('/admin/user-activity')({ component: UserActivityPanel })
