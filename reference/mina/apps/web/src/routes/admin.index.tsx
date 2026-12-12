import { createFileRoute, redirect } from '@tanstack/react-router'

import { readStoredAuthSession } from '../features/auth/auth-session'
import { adminAccessOf, adminHomePath } from '../features/admin/domain/admin-access'

/** The administration area opens on the first page this person may use. */
export const Route = createFileRoute('/admin/')({
  beforeLoad: () => {
    throw redirect({ to: adminHomePath(adminAccessOf(readStoredAuthSession()?.user.role)) })
  },
})
