import { createFileRoute } from '@tanstack/react-router'

import { AiCredentialsPanel } from '../features/account/components/ai-credentials-panel'

export const Route = createFileRoute('/account/ai-credentials')({
  component: AiCredentialsPanel,
})
