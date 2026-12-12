import { createFileRoute } from '@tanstack/react-router'

import { BiblePage } from '../features/screenwriting/components/BiblePage'

export const Route = createFileRoute('/script_/$scriptId/bible')({
  component: () => <BiblePage scriptId={Route.useParams().scriptId} />,
})
