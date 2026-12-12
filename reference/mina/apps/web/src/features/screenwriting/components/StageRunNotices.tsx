import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import type { ScriptStageSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'

import { useMessages } from '../../../app/i18n-provider'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { StatusDot } from './revision-ui'

type AutoWriteState = NonNullable<ScriptStageSummary['autoWrite']>

export const autoWritePauseLabel = (m: ReturnType<typeof useMessages>, reason: string | undefined) => ({
  failed: m.script_auto_write_reason_failed(), validation: m.script_auto_write_reason_validation(),
  upstream: m.script_auto_write_reason_upstream(), blocked: m.script_auto_write_reason_blocked(), stopped: m.script_auto_write_reason_stopped(),
} as Record<string, string>)[reason ?? ''] ?? m.script_auto_write_reason_blocked()

/** One line under the step rail for whatever runs on its own: auto-continue, or auto-write and its pauses. */
export function StageRunNotices({ scriptId, summary }: {
  scriptId: string
  summary: ScriptStageSummary | undefined
}) {
  const m = useMessages()
  const client = useQueryClient()
  const stage = summary?.stage ?? 0
  const refresh = () => client.invalidateQueries({ queryKey: screenwritingKeys.overview(scriptId) })
  const stop = useMutation({ mutationFn: () => screenwritingClient.stages.stopAutoContinue(scriptId, stage), onSuccess: refresh })
  const stopWrite = useMutation({ mutationFn: () => screenwritingClient.stages.stopAutoWrite(scriptId, stage), onSuccess: refresh })
  const resume = useMutation({ mutationFn: (state: AutoWriteState) => screenwritingClient.stages.startAutoWrite(scriptId, stage, { toEpisode: state.toEpisode }), onSuccess: refresh })

  const autoWrite = summary?.autoWrite
  if (autoWrite) {
    const episode = autoWrite.failure?.episodeNumber ?? summary?.cursorFrom ?? autoWrite.from
    const error = stopWrite.error ?? resume.error
    if (autoWrite.status === 'running') return <div role="status" className="flex min-h-9 flex-none items-center gap-2 border-b border-border px-3 py-1 text-xs">
      <Loader2 aria-hidden="true" className="size-3.5 flex-none text-muted-foreground motion-safe:animate-spin" />
      <span className="min-w-0 flex-1 truncate tabular-nums">
        {autoWrite.retries
          ? m.script_auto_write_retrying({ episode, attempt: autoWrite.retries })
          : m.script_auto_write_running({ from: autoWrite.from, to: autoWrite.toEpisode, episode: summary?.cursorFrom ?? autoWrite.from })}
      </span>
      {error ? <span role="alert" className="truncate text-destructive">{error.message}</span> : null}
      <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-foreground" disabled={stopWrite.isPending} onClick={() => stopWrite.mutate()}>{m.script_auto_write_stop()}</Button>
    </div>
    return <div role="status" className="flex min-h-9 flex-none items-center gap-2 border-b border-border px-3 py-1 text-xs">
      <StatusDot tone={autoWrite.pauseReason === 'failed' ? 'failed' : 'attention'} className="mx-1" />
      <span className="min-w-0 flex-1 truncate tabular-nums" {...(autoWrite.failure?.code ? { title: autoWrite.failure.code } : {})}>
        {m.script_auto_write_paused({ episode, reason: autoWritePauseLabel(m, autoWrite.pauseReason) })}
      </span>
      {error ? <span role="alert" className="truncate text-destructive">{error.message}</span> : null}
      <Button size="xs" variant="ghost" className="text-muted-foreground hover:text-foreground" disabled={stopWrite.isPending || resume.isPending} onClick={() => stopWrite.mutate()}>{m.script_auto_write_end()}</Button>
      <Button size="xs" variant="outline" disabled={resume.isPending || stopWrite.isPending} onClick={() => resume.mutate(autoWrite)}>{m.script_auto_write_continue()}</Button>
    </div>
  }
  if (!(summary?.autoContinue && summary.status === 'running')) return null
  return <div className="grid flex-none gap-2 border-b border-border px-3 py-2 text-xs leading-5">
    <div role="status" className="flex flex-wrap items-center gap-2">
      <Loader2 aria-hidden="true" className="size-3.5 text-muted-foreground motion-safe:animate-spin" />
      <span className="min-w-0 flex-1">{m.script_auto_continue_active()}</span>
      <span className="text-muted-foreground max-md:hidden">{m.script_auto_continue_stop_hint()}</span>
      <Button size="xs" variant="outline" disabled={stop.isPending} onClick={() => stop.mutate()}>{m.script_auto_continue_stop()}</Button>
    </div>
  </div>
}
