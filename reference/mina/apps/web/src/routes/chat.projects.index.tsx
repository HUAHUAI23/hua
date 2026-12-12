import { createFileRoute } from '@tanstack/react-router'

import { ProjectsPage } from '../features/free-chat/components/projects/ProjectsPage'

export const Route = createFileRoute('/chat/projects/')({ component: ProjectsPage })
