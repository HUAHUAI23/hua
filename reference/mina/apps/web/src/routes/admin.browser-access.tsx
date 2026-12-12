import { createFileRoute } from '@tanstack/react-router'
import { AdminBrowserAccessPanel } from '../features/admin/components/admin-browser-access-panel'

export const Route = createFileRoute('/admin/browser-access')({ component: AdminBrowserAccessPanel })
