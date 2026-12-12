import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'

import { AdminStoragePanel } from '../features/admin/components/admin-storage-panel'

const searchSchema = z.object({
  userId: z.string().min(1).optional(),
})

export const Route = createFileRoute('/admin/storage')({
  component: AdminStorageRoute,
  validateSearch: searchSchema,
})

function AdminStorageRoute() {
  const navigate = useNavigate({ from: Route.fullPath })
  const { userId } = Route.useSearch()

  return (
    <AdminStoragePanel
      {...(userId ? { initialUserId: userId } : {})}
      onUserChange={(nextUserId) => {
        void navigate({
          replace: true,
          search: nextUserId ? { userId: nextUserId } : {},
        })
      }}
    />
  )
}
