import * as uiMessages from '@mina/i18n/messages'
import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ChatNodeFormProposalPart } from '@mina/contracts/modules/chat'
import { replaceStoryboardShot } from '@mina/contracts/modules/series/storyboard-edit'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'
import { Button } from '@mina/ui/components/button'
import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { getStoryDocument, saveStoryDocument } from '../../../series-studio/api/story-documents.client'
import { refreshStudioExceptBodies } from '../../../series-studio/api/studio-keys'
import { useCanvasStore } from '../../store/canvas-store'
import { canEditActiveCanvas, useCanvasCanEdit } from '../../store/canvas-permissions-store'
import { useNodeFormProposalController } from './node-form-proposal-context'
import { boundShotVideoNode } from '@mina/contracts/modules/canvas/shot-bindings'

/** Bound prose and prompt cannot be accepted, edited or undone separately. */
export function BoundShotProposalCard({ part }: { part: ChatNodeFormProposalPart }) {
  const { locale } = useI18n()
  const zh = locale === 'zh-Hans'
  const controller = useNodeFormProposalController()
  const latestController = useRef(controller)
  latestController.current = controller
  const canEdit = useCanvasCanEdit()
  const queryClient = useQueryClient()
  const nodes = useCanvasStore(state => state.nodes)
  const shotBindings = useCanvasStore(state => state.shotBindings)
  const [status, setStatus] = useState<'pending' | 'saving' | 'applied' | 'dismissed'>('pending')
  const [error, setError] = useState<string>()
  const saving = useRef(false)
  const revision = part.storyboardRevision!
  const staleText = uiMessages.ui_the_shot_or_node_changed_regenerate_this_suggestion({}, { locale: zh ? "zh-Hans" : "en" })
  const node = boundShotVideoNode(nodes, shotBindings, { documentId: revision.documentId, shotId: revision.shotId })
  const safe = controller?.snapshot.nodeId === revision.nodeId && controller.snapshot.workflowId === revision.workflowId
    && controller.snapshot.baseHash === part.baseHash && node?.id === revision.nodeId
    && storyboardNodeFingerprint(node) === revision.fingerprint && canEdit
  const apply = async () => {
    if (!safe || saving.current || status !== 'pending') return
    saving.current = true
    setStatus('saving')
    setError(undefined)
    try {
      const { item: document } = await getStoryDocument(revision.documentId)
      const shot = parseStoryboardProtocol(document.content).value.find(entry => entry.shotId === revision.shotId)
      if (document.version !== revision.baseVersion || !shot || shot.body !== revision.beforeBody) throw new Error(staleText)
      const replacement = replaceStoryboardShot(document.content, revision.shotId, {
        body: revision.body, ...(shot.title ? { title: shot.title } : {}),
        ...(shot.duration?.kind === 'seconds' ? { durationSeconds: shot.duration.seconds } : {}),
      })
      if (!replacement.ok) throw new Error(staleText)
      const current = useCanvasStore.getState()
      const latest = current.nodes.find(entry => entry.id === revision.nodeId)
      if (current.workflowId !== revision.workflowId || !canEditActiveCanvas()
        || latestController.current?.snapshot.nodeId !== revision.nodeId
        || latestController.current.snapshot.baseHash !== part.baseHash
        || !latest || storyboardNodeFingerprint(latest) !== revision.fingerprint) throw new Error(staleText)
      await saveStoryDocument(revision.documentId, {
        content: replacement.content, expectedVersion: revision.baseVersion, storyboardRevision: revision,
      })
      // The committed canvas is delivered by Yjs; no second client write can
      // race the server transaction or create a prompt-only undo operation.
      setStatus('applied')
      void refreshStudioExceptBodies(queryClient)
    } catch (cause) {
      setError(getErrorMessage(cause, staleText))
      setStatus('pending')
    } finally { saving.current = false }
  }
  return <section role="group" aria-label={uiMessages.ui_storyboard_and_prompt_suggestion({}, { locale: zh ? "zh-Hans" : "en" })} className="grid gap-3 rounded-md border border-border p-3 text-xs">
    <strong>{part.summary}</strong>
    <p className="text-muted-foreground">{uiMessages.ui_applying_saves_the_storyboard_and_prompt_together_existing_video({}, { locale: zh ? "zh-Hans" : "en" })}</p>
    <div className="grid gap-1"><strong>{uiMessages.ui_storyboard({}, { locale: zh ? "zh-Hans" : "en" })}</strong>
      <del className="max-h-32 overflow-auto whitespace-pre-wrap text-muted-foreground">{revision.beforeBody}</del>
      <p className="max-h-48 overflow-auto whitespace-pre-wrap">{revision.body}</p>
    </div>
    <div className="grid gap-1"><strong>{uiMessages.series_studio_style_video_prompt({}, { locale: zh ? "zh-Hans" : "en" })}</strong>
      <p className="max-h-48 overflow-auto whitespace-pre-wrap">{revision.prompt}</p>
    </div>
    {error ? <p role="alert" className="text-destructive">{error}</p> : null}
    {status === 'applied' ? <p role="status">{uiMessages.ui_storyboard_and_prompt_saved_together({}, { locale: zh ? "zh-Hans" : "en" })}</p>
      : status === 'dismissed' ? <p>{uiMessages.node_form_ai_dismissed({}, { locale: zh ? "zh-Hans" : "en" })}</p>
        : <div className="flex flex-wrap gap-2">
          <Button type="button" size="xs" disabled={!safe || status === 'saving'} onClick={() => void apply()}>
            {status === 'saving' ? (uiMessages.series_studio_script_saving({}, { locale: zh ? "zh-Hans" : "en" })) : (uiMessages.ui_apply_storyboard_and_prompt({}, { locale: zh ? "zh-Hans" : "en" }))}
          </Button>
          <Button type="button" size="xs" variant="outline" disabled={status === 'saving'} onClick={() => setStatus('dismissed')}>{uiMessages.ui_dismiss({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
          {!safe || error ? <div className="grid gap-1"><p>{staleText}</p>
            <Button type="button" size="xs" variant="outline" disabled={!controller || controller.regenerating || status === 'saving'} onClick={() => controller?.regenerate()}>{uiMessages.ui_regenerate_suggestion({}, { locale: zh ? "zh-Hans" : "en" })}</Button>
          </div> : null}
        </div>}
  </section>
}
