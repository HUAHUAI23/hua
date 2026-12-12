import { createFileRoute } from '@tanstack/react-router'

import { AdminWorkspacePromotionsPage } from '../features/workspace-promotions/components/admin/admin-workspace-promotions-page'

export const Route = createFileRoute('/admin/workspace-promotions')({ component: AdminWorkspacePromotionsPage })
