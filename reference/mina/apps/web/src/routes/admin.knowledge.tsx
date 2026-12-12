import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeShell } from '../features/admin/knowledge/components/KnowledgeShell'
export const Route = createFileRoute('/admin/knowledge')({ component: KnowledgeShell })
