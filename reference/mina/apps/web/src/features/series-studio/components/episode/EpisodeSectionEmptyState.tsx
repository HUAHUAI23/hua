/** Explains how an empty managed episode section receives its first generated nodes. */
import { ArrowRight, Loader2 } from 'lucide-react'
import type { CanvasSection } from '@mina/contracts/modules/canvas'
import { Button } from '@mina/ui/components/button'

import { useMessages } from '../../../../app/i18n-provider'
import { EpisodeProductionSteps } from './EpisodeProductionGuide'

interface EpisodeSectionEmptyStateProps {
  /** The stage's recommended action, offered where the user is looking. */
  action?: { label: string; onClick(): void; pending: boolean }
  kind: CanvasSection['kind']
  assetsConfirmed?: boolean
  storyboardConfirmed?: boolean
}

const shellClassName = 'pointer-events-none absolute inset-0 z-10 grid place-items-center px-6'
// The card takes the pointer even though the layer does not: the canvas
// around it stays pannable, and the one action inside it stays clickable.
const cardClassName = 'pointer-events-auto flex max-w-md flex-col items-center gap-2 rounded-md border border-dashed border-border bg-background px-8 py-7 text-center'

/**
 * An empty section reads as a broken canvas: a big frame and nothing in
 * it. This says what the frame is for, where the work comes from, and —
 * since this card is the one thing on an empty canvas anybody looks at —
 * carries the stage's next action instead of leaving it in a toolbar
 * across the screen.
 */
export function EpisodeSectionEmptyState({ action, kind, assetsConfirmed = false, storyboardConfirmed = false }: EpisodeSectionEmptyStateProps) {
  const m = useMessages()
  return (
    <div className={shellClassName}>
      <div className={cardClassName}>
        <EpisodeProductionSteps assetsConfirmed={assetsConfirmed} stage={kind === 'episode_assets' ? 'assets' : 'cut'} storyboardConfirmed={storyboardConfirmed} />
        <h2 className="mb-0 mt-3 text-sm font-semibold">
          {kind === 'episode_assets'
            ? m.series_studio_section_empty_assets_title()
            : m.series_studio_section_empty_shots_title()}
        </h2>
        <p className="m-0 text-xs leading-5 text-muted-foreground">
          {kind === 'episode_assets'
            ? m.series_studio_section_empty_assets_body()
            : m.series_studio_section_empty_shots_body()}
        </p>
        {action ? (
          <Button className="mt-1.5" disabled={action.pending} onClick={action.onClick} size="sm">
            {action.pending
              ? <Loader2 aria-hidden="true" className="animate-spin" />
              : null}
            {action.label}
            {action.pending ? null : <ArrowRight aria-hidden="true" />}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
