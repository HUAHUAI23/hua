/** Hosts the project-wide story-asset board as a spacious production surface. */
import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'

import { useMessages } from '../../../app/i18n-provider'
import { StoryAssetsBoard } from './story-assets-board'

export function StoryAssetsPage({ projectId }: { projectId: string }) {
  const m = useMessages()
  return (
    <main className="min-h-0 overflow-y-auto bg-surface-container-low">
      <div className="mx-auto grid w-full max-w-[96rem] content-start gap-5 px-4 py-4 sm:px-6 sm:py-5 lg:px-8 lg:py-6">
      <header className="flex min-w-0 items-center gap-3 rounded-md border border-border-subtle bg-surface-container-lowest px-3 py-2 shadow-sm">
        <Link
          aria-label={m.story_assets_back()}
          className="grid size-8 place-items-center rounded-md text-foreground-secondary hover:bg-accent"
          params={{ projectId }}
          to="/projects/$projectId"
        >
          <ArrowLeft aria-hidden size={17} />
        </Link>
        <h1 className="m-0 min-w-0 flex-1 truncate text-lg font-semibold text-foreground">{m.story_assets_title()}</h1>
      </header>
      <section className="min-h-0 rounded-md border border-border bg-surface-container-lowest p-3 shadow-sm">
        <StoryAssetsBoard scope={{ id: projectId, type: 'project' }} surface="page" />
      </section>
      </div>
    </main>
  )
}
