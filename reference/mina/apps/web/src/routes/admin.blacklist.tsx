import { createFileRoute } from '@tanstack/react-router'

import { AdminBlacklistPanel } from '../features/admin/components/admin-blacklist-panel'

export const Route = createFileRoute('/admin/blacklist')({
  component: AdminBlacklistPanel,
})
