import { useEffect, useMemo } from 'react'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'

import { useMessages } from '../../../app/i18n-provider'
import { documentShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import { useCanvasStore } from '../../workflow-canvas/store/canvas-store'
import { getWorkflowYjsRuntimeForWorkflow } from '../../workflow-canvas/sync/yjs/workflow-yjs-store'

export const useStoryboardCanvasOrder = (document: StoryDocument | undefined, workflowId: string | undefined) => {
  const m = useMessages()
  const shots = useMemo(() => {
    const parsed = parseStoryboardProtocol(document?.content ?? '')
    return parsed.ok ? parsed.value.flatMap(shot => shot.shotId ? [{
      shotId: shot.shotId,
      title: `${m.series_studio_shot_detail_title({ index: shot.index })}${shot.title ? `: ${shot.title}` : ''}`,
    }] : []) : []
  }, [document?.content, m])
  // Coordinates and prompts are deliberately excluded: ordinary canvas edits
  // must not snap a manually arranged section back to the storyboard layout.
  const bindings = useCanvasStore(state => {
    const nodeById = new Map(state.nodes.map(node => [node.id, node]))
    const bound = document ? [...documentShotBindings(state.shotBindings, document.id)].flatMap(([shotId, binding]) =>
      [binding.video, binding.group].flatMap(id => {
        const node = id ? nodeById.get(id) : undefined
        return node ? [[node.id, node.parentId, shotId, node.data.title]] : []
      })) : []
    return JSON.stringify([state.workflowId, bound.sort((a, b) => String(a[0]).localeCompare(String(b[0])))])
  })
  const shotOrder = JSON.stringify(shots)
  useEffect(() => {
    const canvas = useCanvasStore.getState()
    if (!document || !workflowId || canvas.workflowId !== workflowId || !getWorkflowYjsRuntimeForWorkflow(workflowId)) return
    const currentShots = JSON.parse(shotOrder) as typeof shots
    if (currentShots.length) canvas.syncStoryboardOrder({ documentId: document.id, shots: currentShots })
  }, [bindings, document?.id, shotOrder, workflowId])
}
