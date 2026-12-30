import { useMemo } from 'react'
import { useMutation, useQueries, useQuery } from '@tanstack/react-query'
import { shotVisualResolver } from '@mina/contracts/modules/series/episode-asset'
import { useEpisodeAssets } from './use-episode-assets'
import { styleDigest } from '@mina/contracts/modules/series/shot-compile-inputs'
import { assetStyleRevision, type AssetScope } from '@mina/contracts/modules/story-assets'

import { taskKeys } from '../../workflow-canvas/api/workflow-keys'
import { getTask } from '../../workflow-canvas/api/workflow-queries'
import { useCanvasStore } from '../../workflow-canvas/store/canvas-store'
import { outputTaskIdOf, useNodeRuntimeStore } from '../../workflow-canvas/store/node-runtime-store'
import { useWorkflowRuntimeStore } from '../../workflow-canvas/store/workflow-runtime-store'
import { isActiveTaskStatus } from '@mina/contracts/modules/tasks'
import { exportEpisodeMedia } from '../api/episodes.client'
import {
  joinStoryboardShots,
  markContinuedFromEarlierVersion,
  markWaitingContinuations,
  storyboardExportItems,
  type ShotRow,
  type StoryboardJoinResult,
} from '../domain/storyboard-join'
import { useStoryDocument } from './use-story-document'
import { listStoryAssets } from '../../story-assets/api/story-assets.client'
import { storyAssetKeys } from '../../story-assets/api/story-assets-keys'
import { styleProfileKeys } from '../../agent-settings/api/style-profile-keys'
import { getProjectStyleProfile } from '../api/style-profile.client'
import { generationProfileKeys } from '../../agent-settings/api/generation-profile-keys'
import { getGenerationProfileLayer } from '../../agent-settings/api/agent-settings.client'

/**
 * The episode's shots as the studio reads them: the storyboard document
 * joined to the canvas nodes by stable shot id, so document edits,
 * canvas edits and run facts all land in one list without a third
 * store. Both the shot table and the shot-video stage read this.
 */
export const useEpisodeShotJoin = (scope: AssetScope, episodeId: string): StoryboardJoinResult => {
  const document = useStoryDocument(scope, 'storyboard', episodeId)
  const nodes = useCanvasStore((state) => state.nodes)
  const shotBindings = useCanvasStore((state) => state.shotBindings)
  const runtimeByNodeId = useNodeRuntimeStore((state) => state.byNodeId)
  const workflowId = useCanvasStore((state) => state.workflowId)
  // Shot continuity as this canvas resolves it: whether continuation lines are compiled at all.
  const layer = useQuery({ enabled: Boolean(workflowId), queryKey: generationProfileKeys.layer({ type: 'workflow', id: workflowId }),
    queryFn: () => getGenerationProfileLayer({ type: 'workflow', id: workflowId }), staleTime: 30_000 })
  const continuity = layer.data ? layer.data.item.shotContinuity ?? layer.data.inherited.shotContinuity : undefined
  // The same cached reads the asset board and style settings use: a shot compiled before its
  // reference image or the style changed reads as out of date here as it does for the agent.
  const assets = useQuery({ queryKey: storyAssetKeys.scope(scope), queryFn: async () => (await listStoryAssets(scope)).items, staleTime: 30_000 })
  const style = useQuery({ queryKey: styleProfileKeys.scope(scope), queryFn: async () => (await getProjectStyleProfile(scope)).item ?? null, staleTime: 30_000 })
  const links = useEpisodeAssets(episodeId)
  const resolve = useMemo(() => assets.data && style.data !== undefined && links.data
    ? shotVisualResolver(assets.data, assetStyleRevision(style.data?.image), new Map(links.data.map(link => [link.asset.id, link.usages ?? []])))
    : undefined, [assets.data, style.data, links.data])
  const joined = useMemo(() => joinStoryboardShots({
    documentId: document.document?.id,
    nodes,
    runtimeByNodeId,
    shotBindings,
    storyboardText: document.document?.content ?? '',
    ...(assets.data ? { assets: assets.data } : {}),
    ...(style.data !== undefined ? { style: styleDigest(style.data) } : {}),
    ...(continuity !== undefined ? { continuity } : {}),
    ...(resolve ? { bindingChanged: (ref: string, media: string, shotId: string) => {
      const current = resolve(shotId, ref)
      return !current ? 'unknown' as const : current.media === media ? 'same' as const : 'changed' as const
    } } : {}),
  }), [resolve, assets.data, continuity, document.document?.content, document.document?.id, nodes, runtimeByNodeId, shotBindings, style.data])
  // A continuation's video against the continued shot's version on show now (docs/design/agent-plaza/37 §7).
  const continuationTaskIds = useMemo(() => [...new Set(joined.rows.flatMap(row =>
    row.continues && row.state === 'succeeded' && row.latestTaskId ? [row.latestTaskId] : []))], [joined.rows])
  const continuationTasks = useQueries({ queries: continuationTaskIds.map(taskId => ({
    queryFn: () => getTask(taskId), queryKey: taskKeys.detail(taskId), staleTime: 10_000 })) })
  const taskData = continuationTasks.map(query => query.data?.item)
  const taskSignature = taskData.map(task => task?.id ?? '').join(',')
  const pendingNodeIds = useWorkflowRuntimeStore((state) => state.pendingNodeIds)
  const runningNodeIds = useWorkflowRuntimeStore((state) => state.runningNodeIds)
  return useMemo(() => {
    const tasks = new Map(taskData.flatMap(task => task ? [[task.id, task] as const] : []))
    const marked = continuationTaskIds.length ? markContinuedFromEarlierVersion(joined.rows, { nodes,
      outputTaskOf: nodeId => outputTaskIdOf(runtimeByNodeId[nodeId]),
      taskById: taskId => tasks.get(taskId) }) : joined.rows
    const rows = pendingNodeIds.length ? markWaitingContinuations(marked, {
      pendingInRun: nodeId => pendingNodeIds.includes(nodeId),
      rendering: nodeId => runningNodeIds.includes(nodeId) || isActiveTaskStatus(runtimeByNodeId[nodeId]?.status),
    }) : marked
    return rows === joined.rows ? joined : { ...joined, rows }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- taskSignature stands for the loaded tasks
  }, [joined, continuationTaskIds.length, taskSignature, nodes, runtimeByNodeId, pendingNodeIds, runningNodeIds])
}

/**
 * Packaging the finished shot videos in storyboard order. The order is
 * computed here rather than stored: it follows the document, which the
 * conversation keeps revising.
 */
export const useShotVideoExport = (episodeId: string, rows: readonly ShotRow[]) => {
  const taskIds = useMemo(() => [...new Set(rows.flatMap((row) =>
    row.state === 'succeeded' && row.latestTaskId ? [row.latestTaskId] : []))], [rows])
  const taskQueries = useQueries({
    queries: taskIds.map((taskId) => ({
      queryFn: () => getTask(taskId),
      queryKey: taskKeys.detail(taskId),
      staleTime: 10_000,
    })),
  })
  const items = useMemo(() => storyboardExportItems(
    rows,
    Object.fromEntries(taskIds.map((taskId, index) => [taskId, taskQueries[index]?.data?.item.output])),
  ), [rows, taskIds, taskQueries])
  const mutation = useMutation({
    mutationFn: () => exportEpisodeMedia(episodeId, { items }),
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob)
      const anchor = window.document.createElement('a')
      anchor.href = url
      anchor.download = `episode-${episodeId}-shots.zip`
      anchor.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    },
  })

  return {
    isPending: mutation.isPending,
    isPreparing: taskQueries.some((query) => query.isPending),
    items,
    run: () => mutation.mutate(),
  }
}
