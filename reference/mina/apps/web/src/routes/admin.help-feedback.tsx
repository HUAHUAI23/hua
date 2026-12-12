import { createFileRoute } from '@tanstack/react-router'

import { AdminHelpFeedbackPage } from '../features/product-help/components/admin/admin-help-feedback-page'

export const Route = createFileRoute('/admin/help-feedback')({ component: AdminHelpFeedbackPage })
