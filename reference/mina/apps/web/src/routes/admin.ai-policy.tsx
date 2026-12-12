import { createFileRoute } from '@tanstack/react-router'
import { PlatformAiPanel } from '../features/account/components/platform-ai-panel'
export const Route = createFileRoute('/admin/ai-policy')({ component: PlatformAiPanel })
