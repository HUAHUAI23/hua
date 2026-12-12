import { createFileRoute, useNavigate } from '@tanstack/react-router'
import { z } from 'zod'

import { AdminBillingPanel } from '../features/admin/components/admin-billing-panel'

const searchSchema = z.object({
  userId: z.string().min(1).optional(),
})

export const Route = createFileRoute('/admin/billing')({
  component: AdminBillingRoute,
  validateSearch: searchSchema,
})

function AdminBillingRoute() {
  const navigate = useNavigate({ from: Route.fullPath })
  const { userId } = Route.useSearch()

  return (
    <AdminBillingPanel
      {...(userId ? { initialUserId: userId } : {})}
      // The picked user lives in the URL, so a support conversation can be
      // handed over as a link rather than as "search for this email".
      onUserChange={(nextUserId) => {
        void navigate({
          replace: true,
          search: nextUserId ? { userId: nextUserId } : {},
        })
      }}
    />
  )
}
