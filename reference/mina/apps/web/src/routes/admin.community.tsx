import { createFileRoute } from '@tanstack/react-router'

import { AdminCommunityPage } from '../features/community/components/admin/admin-community-page'

export const Route = createFileRoute('/admin/community')({ component: AdminCommunityPage })
