import type { StoryboardContinuation } from '@mina/contracts/modules/series/storyboard-protocol'
import { useCallback, useRef, useState } from 'react'
import {
  insertStoryboardShot,
  removeStoryboardShots,
  replaceStoryboardShot,
  type StoryboardEditResult,
} from '@mina/contracts/modules/series/storyboard-edit'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useGenerationProfileTaskDefaults } from '../../workflow-canvas/api/use-generation-profile-defaults'
import { focusCanvasNode } from '../../workflow-canvas/react-flow/canvas-viewport-focus'
import { useCanvasStore } from '../../workflow-canvas/store/canvas-store'
import { getWorkflowYjsRuntimeForWorkflow } from '../../workflow-canvas/sync/yjs/workflow-yjs-store'
import { storyboardIssueText } from '../domain/storyboard-issue'
import type { ShotRow } from '../domain/storyboard-join'
import type { useStoryDocument } from './use-story-document'

interface StoryboardEditsInput {
  document: ReturnType<typeof useStoryDocument>
  /** Needed to give a hand-made node its section; the shot stage is that section. */
  episodeId: string
  rows: readonly ShotRow[]
  workflowId: string
}

/**
 * Row operations on the shot table, written as edits to the storyboard text.
 *
 * The document is the only place a shot exists — the table is a projection of
 * it — so adding or deleting a row has to rewrite the document and save it
 * through the same optimistic-concurrency path a hand edit uses. Deleting a
 * shot can also take the canvas node that produces it, because leaving that
 * node behind is how a section fills up with videos no row points at.
 */
export const useStoryboardEdits = ({ document, episodeId, rows, workflowId }: StoryboardEditsInput) => {
  const m = useMessages()
  const taskDefaults = useGenerationProfileTaskDefaults({ workflowId })
  const [editError, setEditError] = useState<string>()
  const savingRef = useRef(false)

  const version = document.document?.version

  const apply = useCallback(async (result: StoryboardEditResult): Promise<boolean> => {
    if (version === undefined || savingRef.current) {
      return false
    }
    if (!result.ok) {
      // The edit module refuses anything that would not parse, so this is the
      // one place the table can fail — and it says why instead of half-saving.
      setEditError(m.series_studio_shot_edit_failed({
        reason: result.errors.map((error) => storyboardIssueText(error, m)).join('; '),
      }))
      return false
    }
    setEditError(undefined)
    savingRef.current = true
    try {
      await document.save.mutateAsync({ content: result.content, expectedVersion: version })
      return true
    } catch (error) {
      setEditError(getErrorMessage(error, m.series_studio_flow_action_failed()))
      return false
    } finally {
      savingRef.current = false
    }
  }, [document.save, m, version])

  const removeShots = useCallback(async (shotIds: readonly string[]) => {
    const content = document.document?.content
    if (!content || shotIds.length === 0) {
      return false
    }
    return apply(removeStoryboardShots(content, shotIds))
  }, [apply, document.document?.content])

  /** Returns the new shot's id, so the caller can open it for writing. */
  const insertShot = useCallback(async (afterShotId?: string): Promise<string | undefined> => {
    if (savingRef.current || document.isLoading) return undefined
    const content = document.document?.content
    const result = insertStoryboardShot(content ?? '', {
      ...(afterShotId ? { afterShotId } : {}),
      draft: { body: '' },
    })
    if (content === undefined && result.ok) {
      savingRef.current = true
      setEditError(undefined)
      try {
        await document.create.mutateAsync({ content: result.content, title: m.series_studio_episode_tab_storyboard() })
        return result.shotId
      } catch (error) {
        setEditError(getErrorMessage(error, m.series_studio_flow_action_failed()))
        return undefined
      } finally {
        savingRef.current = false
      }
    }
    return await apply(result) ? result.shotId : undefined
  }, [apply, document.create, document.document?.content, document.isLoading, m])

  /** Write one shot by hand: its prose, its duration, its title. */
  const updateShot = useCallback(async (
    shotId: string,
    draft: { body: string; durationSeconds?: number; title?: string; continues?: StoryboardContinuation | null },
  ) => {
    const content = document.document?.content
    return content === undefined ? false : apply(replaceStoryboardShot(content, shotId, draft))
  }, [apply, document.document?.content])

  /**
   * Give a shot its video node without compiling it.
   *
   * Compiling a shot is a model call: it reads the shot's prose and writes the
   * video prompt. Someone who already knows the shot they want does not need
   * that — they need the node, bound to this shot so the row and the canvas
   * agree, with a form they fill in themselves.
   */
  const createShotNode = useCallback((shotId: string, draft?: { body: string; durationSeconds?: number; title?: string }) => {
    const documentId = document.document?.id
    if (!documentId) {
      return undefined
    }
    const canvas = useCanvasStore.getState()
    const row = rows.find((row) => row.shotId === shotId)
    if (!row) return undefined
    const source = draft ?? row
    const defaults = taskDefaults('video_generation')
    if (canvas.workflowId !== workflowId || !getWorkflowYjsRuntimeForWorkflow(workflowId)) {
      setEditError(m.workflow_canvas_loading())
      return undefined
    }
    setEditError(undefined)
    const sectionNodeId = canvas.ensureSectionGroup(
      { episodeId, kind: 'episode_shots' },
      m.workflow_canvas_section_episode_shots(),
    )
    const nodeId = canvas.ensureShotVideoNode({
      parentId: sectionNodeId,
      shotRef: { documentId, shotId },
      task: {
        ...defaults,
        prompt: source.body,
        params: { ...defaults.params,
          ...(source.durationSeconds ? { durationSeconds: source.durationSeconds } : {}) },
      },
      title: m.series_studio_shot_detail_title({ index: row.index }),
    })
    requestAnimationFrame(() => focusCanvasNode(nodeId))
    return nodeId
  }, [document.document?.id, episodeId, m, rows, taskDefaults, workflowId])

  /** Make a candidate node this shot's video; the previous one stays on the canvas, unbound. */
  const adoptCandidateNode = useCallback((shotId: string, nodeId: string) => {
    const documentId = document.document?.id
    const canvas = useCanvasStore.getState()
    if (!documentId || canvas.workflowId !== workflowId || !getWorkflowYjsRuntimeForWorkflow(workflowId)) {
      setEditError(m.workflow_canvas_loading())
      return
    }
    setEditError(undefined)
    canvas.bindShotVideoNode({ documentId, shotId }, nodeId)
    requestAnimationFrame(() => focusCanvasNode(nodeId))
  }, [document.document?.id, m, workflowId])

  /** Video nodes that would be left behind by deleting these shots. */
  const boundVideoCount = useCallback((shotIds: readonly string[]): number => {
    const doomed = new Set(shotIds)
    return rows.filter((row) => row.shotId && doomed.has(row.shotId) && row.boundNodeId).length
  }, [rows])

  return {
    boundVideoCount,
    createShotNode,
    editError,
    insertShot,
    isSaving: document.save.isPending || document.create.isPending,
    removeShots,
    updateShot,
    adoptCandidateNode,
  }
}
