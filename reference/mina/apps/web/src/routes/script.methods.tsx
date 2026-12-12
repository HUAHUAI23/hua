import { createFileRoute } from '@tanstack/react-router'

import { PlaybookLibraryPage } from '../features/screenwriting/components/PlaybookLibraryPage'

export const Route = createFileRoute('/script/methods')({ component: PlaybookLibraryPage })
