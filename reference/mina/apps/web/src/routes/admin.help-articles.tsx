import { createFileRoute } from '@tanstack/react-router'

import { AdminHelpArticlesPage } from '../features/product-help/components/admin/admin-help-articles-page'

export const Route = createFileRoute('/admin/help-articles')({ component: AdminHelpArticlesPage })
