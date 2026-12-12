import { createFileRoute } from '@tanstack/react-router'

import { AdminCreditTopUpPage } from '../features/account/components/billing/admin-credit-top-up-page'

export const Route = createFileRoute('/admin/credit-top-up')({ component: AdminCreditTopUpPage })
