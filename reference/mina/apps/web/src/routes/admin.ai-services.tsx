import { createFileRoute } from '@tanstack/react-router'
import { AdminAiServicesPanel } from '../features/admin/components/admin-ai-services-panel'
export const Route = createFileRoute('/admin/ai-services')({ component: AdminAiServicesPanel })
