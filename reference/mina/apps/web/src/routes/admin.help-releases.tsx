import { createFileRoute } from '@tanstack/react-router'

import { AdminHelpReleasesPage } from '../features/product-help/components/admin/admin-help-releases-page'

export const Route = createFileRoute('/admin/help-releases')({ component: AdminHelpReleasesPage })
