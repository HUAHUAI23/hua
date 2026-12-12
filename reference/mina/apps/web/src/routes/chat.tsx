import { createFileRoute } from '@tanstack/react-router'

import { FreeChatLayout } from '../features/free-chat/components/FreeChatLayout'

export const Route = createFileRoute('/chat')({ component: FreeChatLayout })
