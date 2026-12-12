import { createFileRoute } from '@tanstack/react-router'

import { AdminUsersPanel } from '../features/admin/components/admin-users-panel'

export const Route = createFileRoute('/admin/users')({
  component: AdminUsersPanel,
})
