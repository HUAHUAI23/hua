import { createFileRoute } from '@tanstack/react-router'
import { AdminAuthPanel } from '../features/admin/components/admin-auth-panel'

export const Route = createFileRoute('/admin/auth')({ component: AdminAuthPanel })
