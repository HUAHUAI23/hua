import { createFileRoute } from '@tanstack/react-router'

import { PlazaPage } from '../features/agent-plaza/components/PlazaPage'

export const Route = createFileRoute('/agents/')({ component: PlazaPage })
