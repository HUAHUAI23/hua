import { createFileRoute } from '@tanstack/react-router'

import { AdminHelpSettingsPage } from '../features/product-help/components/admin/admin-help-settings-page'

export const Route = createFileRoute('/admin/help-settings')({ component: AdminHelpSettingsPage })
