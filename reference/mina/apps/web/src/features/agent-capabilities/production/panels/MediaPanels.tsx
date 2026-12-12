import { useQueryClient } from '@tanstack/react-query'
import { CompositionTimelineSchema, MediaCompositionResponseSchema } from '@mina/contracts/modules/media/composition'
import type { NodeOutputResource } from '@mina/contracts/modules/tasks'
import { Download, Film, RefreshCw } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../../app/i18n-provider'
import { MediaVideo } from '../../../../components/media/MediaVideo'
import { apiClient } from '../../../../lib/api-client'
import { getErrorMessage, readJson } from '../../../../lib/http'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { agentKeys } from '../../../agent-plaza/api/agent-keys'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { PRODUCTION_PACK, type ProductionView } from '../production-view'
import { PanelFrame } from './PanelFrame'

const videoResource = (mediaObjectId: string): NodeOutputResource => ({ id: mediaObjectId, kind: 'video', role: 'generated_video', index: 0, url: `mina://media/${mediaObjectId}`, mediaObjectId })

/** `9:16` → a CSS aspect ratio; a frame not yet set reads as landscape. */
const aspectOf = (aspect: string | undefined): string => {
  const [w, h] = (aspect ?? '16:9').split(':').map(Number)
  return w && h ? `${w} / ${h}` : '16 / 9'
}

/** The recorded reason a final cut failed, in the person's words; older cuts without one keep the plain line. */
const failedText = (m: ReturnType<typeof useMessages>, code: string | undefined): string => {
  if (!code) return m.agent_production_final_failed()
  const reason = {
    MEDIA_COMPOSITION_DOWNLOAD_FAILED: m.agent_production_final_reason_download,
    MEDIA_COMPOSITION_ENCODE_FAILED: m.agent_production_final_reason_encode,
    MEDIA_COMPOSITION_UPLOAD_FAILED: m.agent_production_final_reason_upload,
    MEDIA_COMPOSITION_TIMED_OUT: m.agent_production_final_reason_timeout,
    MEDIA_COMPOSITION_OUT_OF_MEMORY: m.agent_production_final_reason_memory,
    MEDIA_COMPOSITION_NO_DISK: m.agent_production_final_reason_disk,
    MEDIA_COMPOSITION_WORKER_LOST: m.agent_production_final_reason_lost,
  }[code] ?? m.agent_production_final_reason_unknown
  return m.agent_production_final_failed_reason({ reason: reason() })
}

/** The finished video: play it, download it, or join the current shot videos again. */
export function FinalCutPanel({ session }: WorkspacePanelProps) {
  const m = useMessages()
  const client = useQueryClient()
  const recompose = (view: ProductionView) => {
    const clips = view.overview.shots.flatMap(shot => shot.videoMediaObjectId ? [{ mediaObjectId: shot.videoMediaObjectId, label: `#${shot.index}` }] : [])
    const timeline = CompositionTimelineSchema.safeParse({ clips })
    if (!timeline.success) { toast.error(m.agent_production_final_no_clips()); return }
    void apiClient.api['media-compositions'].$post({ json: { ownerRef: `episode:${view.workspace.episodeId}`, workflowId: view.workspace.workflowId, timeline: timeline.data, clientRequestId: crypto.randomUUID() } })
      .then(response => readJson(response, MediaCompositionResponseSchema))
      .then(() => client.invalidateQueries({ queryKey: agentKeys.workspace(session.id, PRODUCTION_PACK) }))
      .catch(error => toast.error(getErrorMessage(error, m.agent_action_failed())))
  }
  return <PanelFrame session={session} empty={m.agent_production_final_empty()}>{view => {
    const final = view.overview.finalCut
    const working = final?.status === 'queued' || final?.status === 'running'
    const ready = final?.status === 'succeeded' && final.mediaObjectId
    return <div className="grid gap-4">
      <div className="mx-auto grid w-full max-w-md place-items-center overflow-hidden rounded-lg bg-background shadow-xs" style={{ aspectRatio: aspectOf(view.overview.video?.aspect) }}>
        {ready ? <MediaVideo controls preload="metadata" resource={videoResource(final.mediaObjectId!)} className="size-full object-contain" />
          : working ? <Spinner className="size-5 text-muted-foreground" />
            : <span className="grid justify-items-center gap-2 px-6 text-center text-sm text-muted-foreground"><Film aria-hidden="true" className="size-5 text-foreground-faint" />{final?.status === 'failed' ? failedText(m, final.errorCode) : m.agent_production_final_empty()}</span>}
      </div>
      <div className="mx-auto flex w-full max-w-md flex-wrap items-center gap-1.5">
        {final ? <span className="text-xs text-muted-foreground tabular-nums">{m.agent_production_final_clips({ count: final.clips })}</span> : null}
        <span className="flex-1" />
        <Button size="sm" variant="ghost" disabled={working || !view.overview.shots.some(shot => shot.videoMediaObjectId)} onClick={() => recompose(view)}><RefreshCw />{m.agent_production_final_recompose()}</Button>
        {ready ? <Button asChild size="sm"><a href={mediaObjectContentUrl(final.mediaObjectId!)} download><Download />{m.agent_production_final_download()}</a></Button> : null}
      </div>
    </div>
  }}</PanelFrame>
}
