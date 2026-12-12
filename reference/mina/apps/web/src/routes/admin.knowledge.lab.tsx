import { createFileRoute } from '@tanstack/react-router'
import { KnowledgeLabPage } from '../features/admin/knowledge/pages/KnowledgeLabPage'
export const Route = createFileRoute('/admin/knowledge/lab')({ component: KnowledgeLabPage })
