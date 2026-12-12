import { createFileRoute } from '@tanstack/react-router'

import { PresetLibraryPage } from '../features/free-chat/components/presets/PresetLibraryPage'

/** The prompt library is its own full-screen page, outside the conversation list's layout. */
export const Route = createFileRoute('/chat_/presets')({ component: PresetLibraryPage })
