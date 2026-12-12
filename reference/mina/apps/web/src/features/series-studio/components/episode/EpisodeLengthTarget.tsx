import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { DurationField, formatDurationText } from '../../../../components/form/DurationField'
import { studioKeys } from '../../api/studio-keys'
import { useEpisodeMutations } from '../../hooks/use-episodes'

const PRESETS = [60, 120, 180, 300]
const MIN_SECONDS = 15
const MAX_SECONDS = 120 * 60
const DEFAULT_SECONDS = 180

interface EpisodeLengthTargetProps {
  disabled?: boolean | undefined
  episodeId: string
  projectId: string
  /** Each shot's stated length; a shot without one counts as nothing. */
  shotSeconds: readonly (number | undefined)[]
  targetSeconds?: number | undefined
}

/**
 * How long the storyboard runs against what this episode is meant to run.
 * A difference is shown, never enforced: the target is a fact the storyboard
 * writer reads, and the person decides what to do about a gap.
 */
export function EpisodeLengthTarget({ disabled, episodeId, projectId, shotSeconds, targetSeconds }: EpisodeLengthTargetProps) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const { update } = useEpisodeMutations(projectId)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(targetSeconds ?? DEFAULT_SECONDS)
  useEffect(() => { if (open) setDraft(targetSeconds ?? DEFAULT_SECONDS) }, [open, targetSeconds])
  const total = shotSeconds.reduce<number>((sum, seconds) => sum + (seconds ?? 0), 0)
  const save = async (next: number | null) => {
    await update.mutateAsync({ episodeId, input: { durationTargetSeconds: next } })
    await queryClient.invalidateQueries({ queryKey: studioKeys.episode(episodeId) })
    setOpen(false)
  }
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
      <span>{m.series_studio_storyboard_length_total({ count: shotSeconds.length, total: formatDurationText(total, m) })}</span>
      <span aria-hidden>·</span>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            className={cn('h-6 px-1.5 text-xs font-normal tabular-nums', targetSeconds && total !== targetSeconds ? 'text-warning' : 'text-muted-foreground')}
            disabled={disabled}
            size="xs"
            variant="ghost"
          >
            {targetSeconds
              ? m.series_studio_storyboard_length_target({ target: formatDurationText(targetSeconds, m) })
              : m.series_studio_storyboard_length_target_unset()}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="grid w-72 gap-3">
          <p className="m-0 text-caption font-medium text-foreground">{m.series_studio_storyboard_length_target_label()}</p>
          <DurationField
            ariaLabel={m.series_studio_storyboard_length_target_label()}
            maxSeconds={MAX_SECONDS}
            minSeconds={MIN_SECONDS}
            onChange={setDraft}
            presets={PRESETS}
            value={draft}
          />
          <div className="flex items-center justify-end gap-2">
            {targetSeconds ? (
              <Button disabled={update.isPending} onClick={() => void save(null)} size="sm" variant="ghost">
                {m.series_studio_storyboard_length_target_clear()}
              </Button>
            ) : null}
            <Button disabled={update.isPending} onClick={() => void save(draft)} size="sm">
              {m.series_studio_storyboard_length_target_save()}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </span>
  )
}
