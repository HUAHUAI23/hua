import { createFileRoute } from '@tanstack/react-router'

import { AccountOrdersPanel } from '../features/growth/components/membership-orders'

export const Route = createFileRoute('/account/orders')({ component: AccountOrdersPanel })
