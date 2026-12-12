import { createFileRoute } from '@tanstack/react-router'

import { MembershipPanel } from '../features/growth/components/membership-panel'

export const Route = createFileRoute('/account/membership')({ component: MembershipPanel })
