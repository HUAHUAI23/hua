import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/account/platform-ai')({
  beforeLoad: () => { throw redirect({ to: '/admin/ai-policy', replace: true }) },
})
