import { createFileRoute, useNavigate } from '@tanstack/react-router'

import { AdminTasksPanel } from '../features/admin/components/admin-tasks-panel'

export const Route = createFileRoute('/admin/tasks')({
  component: AdminTasksRoute,
})

function AdminTasksRoute() {
  const navigate = useNavigate()

  return (
    <AdminTasksPanel
      onOpenBilling={(userId) => {
        void navigate({ search: { userId }, to: '/admin/billing' })
      }}
    />
  )
}
