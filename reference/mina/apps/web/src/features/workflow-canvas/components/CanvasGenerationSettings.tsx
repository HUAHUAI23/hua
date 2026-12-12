import { useEffect, useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ArrowRight, ScanFace, SlidersHorizontal } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { getGenerationProfileLayer } from '../../agent-settings/api/agent-settings.client'
import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'
import { GenerationLayerEditor } from '../../agent-settings/components/GenerationLayerEditor'
import { useRealPersonAvailability } from '../../media-review/hooks/use-media-review'
import { WorkspaceModelDefaults } from '../../agent-settings/components/WorkspaceModelDefaults'
import { useGenerationSettingsStore } from '../store/generation-settings-store'

/**
 * The canvas's own generation settings, one click from its header: models, frame and real-person
 * mode, editable at any time and saved as they change. The button says when real-person mode is on,
 * and turns into the warning when it cannot run, so nobody learns that from a failed video.
 */
export function CanvasGenerationSettings({ before, projectId, workflowId }: {
  /** Shown just before the button, and only with it, such as a divider in the header. */
  before?: ReactNode
  /** The series an episode canvas belongs to: its defaults are edited in the studio. */
  projectId?: string | undefined
  workflowId: string
}) {
  const m = useMessages()
  const open = useGenerationSettingsStore((state) => state.open)
  const setOpen = useGenerationSettingsStore((state) => state.setOpen)
  const setAvailable = useGenerationSettingsStore((state) => state.setAvailable)
  const scope = useMemo(() => ({ id: workflowId, type: 'workflow' as const }), [workflowId])
  // Only the owner has settings for this canvas; for anyone else the query fails and nothing shows.
  const layer = useQuery({ queryFn: () => getGenerationProfileLayer(scope), queryKey: generationProfileKeys.layer(scope), retry: false })
  const realPerson = layer.data ? (layer.data.item.realPersonMode ?? layer.data.inherited.realPersonMode) : false
  const availability = useRealPersonAvailability(realPerson)
  const loaded = Boolean(layer.data)
  useEffect(() => {
    setAvailable(loaded)
    return () => { setAvailable(false); setOpen(false) }
  }, [loaded, setAvailable, setOpen])
  if (!layer.data) return null
  const broken = realPerson && availability.data?.available === false

  const button = (
    <Button
      aria-label={m.canvas_generation_settings_open()}
      className="h-8 gap-1.5 rounded-lg px-2 text-xs font-medium text-foreground-secondary hover:bg-accent hover:text-foreground"
      onClick={() => setOpen(true)}
      size="sm"
      type="button"
      variant="ghost"
    >
      <SlidersHorizontal aria-hidden className="size-3.5" />
      <span className="max-sm:sr-only">{m.canvas_generation_settings()}</span>
      {realPerson ? (
        <span className={cn(
          'inline-flex h-5 items-center gap-1 rounded-sm px-1.5',
          broken ? 'bg-warning/10 text-warning' : 'bg-muted text-foreground-secondary',
        )}>
          <ScanFace aria-hidden className="size-3" />
          {m.real_person_badge()}
        </span>
      ) : null}
    </Button>
  )

  return (
    <>
      {before}
      {broken ? <HoverTooltip label={m.real_person_canvas_unavailable()}>{button}</HoverTooltip> : button}
      <Sheet onOpenChange={setOpen} open={open}>
        <SheetContent className="gap-0 overflow-y-auto bg-surface-container-lowest data-[side=right]:w-full data-[side=right]:sm:max-w-xl" side="right">
          <SheetHeader className="sr-only">
            <SheetTitle>{m.generation_layer_canvas_title()}</SheetTitle>
            <SheetDescription>{m.generation_layer_canvas_description()}</SheetDescription>
          </SheetHeader>
          <div className="grid gap-5 px-5 pt-6 pb-8">
            <GenerationLayerEditor
              description={m.generation_layer_canvas_description()}
              scope={scope}
              title={m.generation_layer_canvas_title()}
            />
            <WorkspaceModelDefaults scope={scope} />
            {projectId ? (
              <Link
                className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2.5 text-xs text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground"
                params={{ projectId }}
                search={{ stage: 'models' }}
                to="/studio/$projectId"
              >
                <span>{m.canvas_generation_settings_series()}</span>
                <ArrowRight aria-hidden className="size-3.5 shrink-0" />
              </Link>
            ) : null}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
