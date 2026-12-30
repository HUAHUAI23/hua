import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { editDurationMs } from '@mina/contracts/modules/production/edit-protocol'
import { editingClient, editingKeys } from './api/editing-client'
import { useMessages } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { mediaObjectContentUrl } from '../../../lib/media-url'
import type { ReviewPreviewProps } from '../../agent-session/domain/panel-registry'
import { useStoryAssets } from '../../story-assets/hooks/use-story-assets'
import { workflowKeys } from '../../workflow-canvas/api/workflow-keys'
import { getWorkflow } from '../../workflow-canvas/api/workflow-queries'
import { ImagePlanStatus } from './panels/ImagePlan'
import { PRODUCTION_PACK, useProductionView, type ProductionShot } from './production-view'

/**
 * What a production review shows (docs/design/agent-plaza/14 §4): for assets, the main image of
 * each state the work changed, as it is now; for a written artifact, its version.
 */
export function ProductionReviewPreview({ session, artifact, reviewKey, changes }: ReviewPreviewProps) {
  const m = useMessages()
  const view = useProductionView(session.id, PRODUCTION_PACK in session.workspaces && ['assets', 'shots', 'style', 'edit'].includes(artifact.kind))
  const projectId = view.data?.workspace.projectId
  const assets = useStoryAssets({ type: 'project', id: projectId ?? '' }, { enabled: Boolean(projectId && artifact.kind === 'assets' && artifact.refs?.length) })
  const states = useMemo(() => (artifact.refs ?? []).flatMap(ref => {
    for (const asset of assets.data ?? []) {
      const variant = asset.variants.find(item => item.refKey === ref)
      if (!variant) continue
      const images = asset.images.filter(image => image.variantId === variant.id)
      const main = images.find(image => image.isPrimary) ?? images[0]
      return [{ ref, label: variant.isDefault ? asset.name : `${asset.name} · ${variant.title}`, mediaObjectId: main?.mediaObjectId }]
    }
    return []
  }), [artifact.refs, assets.data])
  const overview = view.data?.overview
  if (artifact.kind === 'edit') return <EditReview session={session} artifact={artifact}
    missing={overview?.edit?.missing.length ?? 0} changed={overview?.edit?.recentChanges} />
  if (artifact.kind === 'shots' && view.data) {
    const { shots } = view.data.overview
    const refs = shots.flatMap(s => s.bound ?? [])
    return <div className="grid gap-1 text-xs leading-5 text-foreground-secondary tabular-nums">
      {reviewKey === 'compilation' ? <>
        <span>{m.agent_review_compile_counts({ total: shots.length, compiled: shots.filter(s => s.target && s.status !== 'not_compiled').length,
          missing: refs.filter(ref => ref.missing).length, stale: shots.filter(s => s.stale).length })}</span>
        <span>{m.agent_review_reference_count({ count: refs.filter(ref => !ref.missing).length })}</span>
        <span>{m.agent_review_compilation_note()}</span>
        <CompiledShots workflowId={view.data.workspace.workflowId} shots={shots} />
      </> : <span>{m.agent_review_video_counts({ total: shots.length, rendered: shots.filter(s => s.videoMediaObjectId).length })}</span>}
    </div>
  }
  if (artifact.kind !== 'assets') return artifact.version !== undefined
    ? <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.agent_review_version({ version: artifact.version })}</p> : null
  const variants = overview?.assets.flatMap(asset => asset.states) ?? []
  return <>
    {overview ? <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.agent_review_asset_counts({
      assets: overview.assets.length, states: variants.length, covered: variants.filter(state => state.images).length,
    })}</p> : null}
    {changes?.total ? <div className="grid gap-1 text-xs text-foreground-secondary">
      <span>{m.agent_review_changed_count({ changed: changes.total, unchanged: changes.unchanged })}</span>
      <ul className="m-0 grid max-h-36 list-none gap-1 overflow-y-auto p-0">
        {changes.items.map(item => <li key={item.ref} className="[overflow-wrap:anywhere]">
          <span className="font-medium">{item.type === 'added' ? m.agent_review_added() : item.type === 'removed' ? m.agent_review_removed() : m.agent_review_modified()}</span>
          {' '}{item.previous ? item.previous + ' → ' : ''}{item.label}
          {item.fields?.map(field => <span key={field}> · {({
            description: m.agent_review_field_description, appearance: m.agent_review_field_appearance,
            identity: m.agent_review_field_identity, voices: m.agent_review_field_voices,
          } as Record<string, () => string>)[field]?.() ?? field}</span>)}
          {item.parts?.length ? <span> · {m.agent_review_field_states()} {item.parts.join(' / ')}</span> : null}
          {item.retainsMedia ? <span className="text-muted-foreground"> · {m.agent_review_affected_images()}</span> : null}
        </li>)}
      </ul>
    </div> : null}
    {overview?.imagePlan && reviewKey === 'assets' ? <ImagePlanStatus plan={overview.imagePlan} /> : null}
    {states.length ? <ul className="m-0 flex list-none flex-wrap gap-2 p-0" aria-label={m.agent_review_changed()}>
    {states.map(state => <li key={state.ref} className="grid w-24 gap-1">
      <span className="block aspect-square overflow-hidden rounded-md bg-muted">
        {state.mediaObjectId ? <MediaImage alt={state.label} className="size-full object-cover"
          source={{ media: { mediaObjectId: state.mediaObjectId, url: mediaObjectContentUrl(state.mediaObjectId) }, type: 'media' }} /> : null}
      </span>
      <span className="truncate text-[11px] leading-4 text-foreground-secondary" title={state.label}>{state.label}</span>
    </li>)}
    </ul> : null}
  </>
}

/** Read the shared canvas only on expansion. No editor, execution plan or live
 * document connection is needed for this inspection. */
function CompiledShots({ workflowId, shots }: { workflowId: string; shots: ProductionShot[] }) {
  const m = useMessages()
  const [expanded, setExpanded] = useState(false)
  const workflow = useQuery({ queryKey: workflowKeys.detail(workflowId), queryFn: () => getWorkflow(workflowId),
    enabled: expanded && shots.some(shot => shot.node), staleTime: 0, retry: false })
  const nodes = useMemo(() => new Map(workflow.data?.item.nodes.map(node => [node.id, node.data])), [workflow.data])
  const indices = new Map(shots.map(shot => [shot.id, shot.index]))
  return <details onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary className="cursor-pointer">{m.agent_review_shot_parameters()}</summary>
    {expanded && <ol className="m-0 grid max-h-44 list-none gap-2 overflow-y-auto py-1 pl-0">
      {shots.map(shot => {
        const node = shot.node ? nodes.get(shot.node) : undefined
        const task = node?.nodeType === 'video_generation' ? node.config.task : undefined
        const params = task?.params
        const seconds = typeof params?.durationSeconds === 'number' && params.durationSeconds > 0 ? params.durationSeconds : shot.seconds
        const settings = [task?.model, params?.ratio ?? params?.aspectRatio, params?.resolution]
          .filter((value): value is string => typeof value === 'string' && Boolean(value))
        return <li key={shot.id} className="min-w-0 [overflow-wrap:anywhere]">
          <span className="font-medium">#{shot.index} {shot.title} · {seconds ?? '–'}s</span>
          {shot.continues ? <span> · {m.agent_production_shot_continues({ index: String(indices.get(shot.continues.shot) ?? shot.continues.shot) })}</span> : null}
          {shot.promptEdited ? <span> · {m.agent_production_shot_prompt_edited()}</span> : null}
          {shot.stale ? <span className="text-warning"> · {m.agent_review_shot_stale()}</span> : null}
          {settings.length ? <div>{settings.join(' · ')}</div> : null}
          {shot.bound?.length ? <div>{shot.bound.map(ref => ref.ref + (ref.missing ? ' ×' : '')).join(' · ')}</div> : null}
          {shot.node && <div className="whitespace-pre-wrap">{workflow.isFetching ? m.agent_execution_waiting()
            : workflow.isError ? m.agent_review_not_checked() : task?.prompt || m.agent_production_shot_prompt_missing()}</div>}
        </li>
      })}
    </ol>}
  </details>
}

function EditReview({ session, artifact, missing, changed }: ReviewPreviewProps & { missing: number; changed: number | undefined }) {
  const m = useMessages()
  const query = useQuery({ queryKey: editingKeys.edit(session.id), retry: false, queryFn: ({ signal }) => editingClient.get(session.id, signal) })
  const current = query.data?.current
  if (!current) return <span className="text-xs text-muted-foreground">{query.isPending ? m.agent_execution_waiting() : m.agent_review_not_checked()}</span>
  if (current.documentId !== artifact.id || current.hash !== artifact.hash || current.version !== artifact.version) {
    return <span className="text-xs text-warning">{m.api_error_agent_review_changed()}</span>
  }
  const { clips } = current.edit
  return <div className="grid min-w-0 gap-1 text-xs leading-5 text-foreground-secondary tabular-nums">
    <span>{m.agent_review_edit_overview({ version: current.version, count: clips.length, seconds: editDurationMs(current.edit) / 1000 })}</span>
    {changed !== undefined ? <span>{m.agent_edit_clip_change()} · {changed}</span> : null}
    {missing ? <span role="alert" className="text-warning">{m.agent_review_edit_missing({ count: missing })}</span> : null}
    <details>
      <summary className="cursor-pointer">{m.agent_edit_timeline()}</summary>
      <ol className="m-0 grid max-h-40 list-none gap-1 overflow-y-auto p-0">
        {clips.map((clip, index) => <li key={clip.id} className="[overflow-wrap:anywhere]">
          {m.agent_edit_clip({ index: index + 1 })} · {clip.shotId ?? clip.take.mediaObjectId} · {m.agent_review_cut_range({ start: clip.in / 1000, end: clip.out / 1000 })} · {clip.audio === 'mute' ? m.agent_edit_muted() : m.agent_edit_sound()}
          {clip.speed && clip.speed !== 1 ? ` · ${clip.speed}×` : ''}{clip.note ? ' · ' + clip.note : ''}
        </li>)}
      </ol>
    </details>
  </div>
}
