import { createFileRoute } from '@tanstack/react-router'
import { AdminPacksPanel } from '../features/admin/components/admin-packs-panel'

export const Route = createFileRoute('/admin/packs')({ component: AdminPacksPanel })
