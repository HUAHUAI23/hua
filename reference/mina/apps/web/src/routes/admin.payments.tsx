import { createFileRoute } from '@tanstack/react-router'

import { AdminPaymentMethodsPanel } from '../features/payments/components/admin-payment-methods-panel'

export const Route = createFileRoute('/admin/payments')({ component: AdminPaymentMethodsPanel })
