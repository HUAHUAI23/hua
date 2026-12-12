import { createFileRoute } from '@tanstack/react-router'
import { AdminStyleLibraryPanel } from '../features/admin/components/admin-style-library-panel'

export const Route = createFileRoute('/admin/style-library')({ component: AdminStyleLibraryPanel })
