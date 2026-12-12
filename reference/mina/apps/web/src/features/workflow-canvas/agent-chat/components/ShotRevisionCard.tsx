import * as uiMessages from '@mina/i18n/messages'
import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronRight, Crosshair, Loader2 } from 'lucide-react'
import type { ChatDocumentPart } from '@mina/contracts/modules/chat'
import { parseStoryboardProtocol } from '@mina/contracts/modules/series/storyboard-protocol'
import { Button } from '@mina/ui/components/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { cn } from '@mina/ui/lib/utils'
import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { createChatMessage } from '../api/chat-client'
import { videoShotFailureReason } from '../domain/chat-error-message'
import { MediaImage } from '../../../../components/media/MediaImage'
import { useCanvasStore } from '../../store/canvas-store'
import { useAgentChatUiStore } from '../store/agent-chat-ui-store'
import { focusCanvasNode } from '../../react-flow/canvas-viewport-focus'
import { useMediaPreviewStore } from '../../media/media-preview-store'
import { storyboardNodeFingerprint } from '@mina/contracts/modules/series/storyboard-video-sync'
import { boundShotVideoNode } from '@mina/contracts/modules/canvas/shot-bindings'
import { getWorkflow } from '../../api/workflow-queries'

export function ShotRevisionCard({ part, threadId, episodeId }: { part: ChatDocumentPart; threadId?: string; episodeId?: string }) {
  const { locale } = useI18n()
  const m = useMessages()
  const zh = locale === 'zh-Hans'
  const contentId = useId()
  const [expanded, setExpanded] = useState<string>()
  const nodes = useCanvasStore(state => state.nodes)
  const shotBindings = useCanvasStore(state => state.shotBindings)
  const workflowId = useCanvasStore(state => state.workflowId)
  const openShot = useAgentChatUiStore(state => state.openShotNode)
  const previews = useMediaPreviewStore(state => state.previewByNodeId)
  const shots = parseStoryboardProtocol(part.text).value
  const sync = part.videoSync!
  const sameCanvas = workflowId === sync.workflowId
  const missingNodes = sameCanvas && sync.items.some(item => item.identity?.kind === 'shot'
    && !boundShotVideoNode(nodes, shotBindings, { documentId: sync.documentId, shotId: item.identity.shotId }))
  // The server landed these nodes; a canvas that has not received them asks
  // the server to resync its room, which re-broadcasts the write to every replica.
  const resyncRequested = useRef(false)
  useEffect(() => {
    if (!missingNodes || resyncRequested.current || part.landing?.kind !== 'committed') return
    resyncRequested.current = true
    void getWorkflow(sync.workflowId).catch(() => undefined)
  }, [missingNodes, part.landing?.kind, sync.workflowId])
  // Shots that did not compile were left as they were; running them again is an ordinary targeted
  // run, so its result lands like any other and nothing here changes once it is submitted.
  const failures = part.videoFailures ?? []
  const retryIds = failures.flatMap(failure => failure.shotId ? [failure.shotId] : [])
  const [retryState, setRetryState] = useState<'idle' | 'pending' | 'submitted' | 'failed'>('idle')
  const retry = () => {
    if (!threadId || !episodeId || retryIds.length === 0) return
    setRetryState('pending')
    void createChatMessage(threadId, {
      chainKey: 'production.storyboard_to_video',
      clientMessageId: `shot-retry:${sync.planId}:${crypto.randomUUID()}`,
      documentTarget: { docType: 'storyboard', episodeId },
      parts: [{ type: 'text', text: m.chat_video_shots_retry_prompt({ titles: failures.map(failure => String(failure.shot).padStart(2, '0')).join('、') }) }],
      runIntent: { mode: 'fill_gaps', targetIds: retryIds },
    }).then(() => setRetryState('submitted')).catch(() => setRetryState('failed'))
  }
  return <section className="grid w-full min-w-0 gap-1 text-xs" aria-label={uiMessages.ui_shot_results({}, { locale: zh ? "zh-Hans" : "en" })}>
    <header className="flex min-w-0 items-center gap-2 border-b border-border pb-2 text-foreground-secondary">
      <Check className="size-3.5 shrink-0 text-foreground-quaternary" aria-hidden />
      <span className="font-medium">{uiMessages.series_studio_episode_tab_video({}, { locale: zh ? "zh-Hans" : "en" })}</span>
      <span className="ml-auto text-micro tabular-nums text-foreground-quaternary">{failures.length
        ? m.chat_video_shots_landed({ landed: sync.items.length, total: sync.items.length + failures.length })
        : uiMessages.ui_shots({ value1: sync.items.length }, { locale: zh ? "zh-Hans" : "en" })}</span>
    </header>
    <ul className="min-w-0 divide-y divide-border/60">
      {sync.items.map((item, index) => {
        const shotId = item.identity?.kind === 'shot' ? item.identity.shotId : undefined
        const shot = shots.find(entry => entry.shotId === shotId)
        const node = sameCanvas && shotId ? boundShotVideoNode(nodes, shotBindings, { documentId: sync.documentId, shotId }) : undefined
        const before = sync.expectedBindings.find(binding => binding.shotId === shotId)
        const created = !before?.nodeId
        const unchanged = node && part.landing?.kind === 'committed' && part.landing.fromVersion === part.landing.toVersion
          && storyboardNodeFingerprint(node) === before?.fingerprint
        const poster = node ? previews[node.id]?.poster : undefined
        const number = String(shot?.index ?? index + 1).padStart(2, '0')
        const posterFallback = <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-surface-container-low font-mono text-xs tabular-nums text-foreground-tertiary" aria-hidden>{number}</span>
        const label = uiMessages.ui_shot({ value1: number }, { locale: zh ? "zh-Hans" : "en" })
        const isOpen = expanded === item.key
        const panelId = `${contentId}-${index}`
        const status = node ? (unchanged ? (uiMessages.ui_no_changes_needed({}, { locale: zh ? "zh-Hans" : "en" })) : created ? (uiMessages.ui_video_node_added({}, { locale: zh ? "zh-Hans" : "en" }))
            : (uiMessages.ui_storyboard_and_prompt_updated({}, { locale: zh ? "zh-Hans" : "en" })))
          : (uiMessages.ui_node_removed_or_on_another_canvas({}, { locale: zh ? "zh-Hans" : "en" }))
        return <li className="min-w-0 py-1" key={item.key}>
          <div className="flex min-w-0 items-center gap-1">
            <button type="button" aria-expanded={isOpen} aria-controls={panelId}
              aria-label={`${label}${shot?.title ? ` · ${shot.title}` : ''}`}
              className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md px-1 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={() => setExpanded(isOpen ? undefined : item.key)}>
              <MediaImage alt="" className="h-8 w-11 shrink-0 rounded-sm object-cover" decoding="async" draggable={false}
                source={{ type: 'media', media: poster }} fallback={posterFallback} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="truncate font-medium text-foreground-secondary">{shot?.title || label}</span>
                <span className="truncate text-micro leading-4 text-foreground-quaternary" title={status}>{status}</span>
              </span>
              {shot?.duration?.kind === 'seconds' ? <span className="shrink-0 text-micro tabular-nums text-foreground-quaternary">{shot.duration.seconds}s</span> : null}
              <ChevronRight className={cn('size-3.5 shrink-0 text-foreground-quaternary transition-transform', isOpen && 'rotate-90')} aria-hidden />
            </button>
            <Button className="shrink-0 text-foreground-quaternary hover:text-foreground" variant="ghost" size="icon-sm" disabled={!node}
              aria-label={`${uiMessages.ui_locate_video_node({}, { locale: zh ? "zh-Hans" : "en" })} · ${label}`} title={uiMessages.ui_locate_video_node({}, { locale: zh ? "zh-Hans" : "en" })}
              onClick={() => { if (node) { if (openShot) openShot(node.id); else focusCanvasNode(node.id) } }}>
              <Crosshair className="size-3.5" aria-hidden />
            </Button>
          </div>
          {isOpen ? <div id={panelId} className="min-w-0 pb-3 pl-1 pt-1">
            <Tabs defaultValue={shot ? 'storyboard' : 'prompt'} className="min-w-0 flex-col gap-2">
              <TabsList className="h-7" aria-label={uiMessages.ui_shot_content({}, { locale: zh ? "zh-Hans" : "en" })}>
                {shot ? <TabsTrigger className="px-2 text-xs" value="storyboard">{uiMessages.ui_storyboard({}, { locale: zh ? "zh-Hans" : "en" })}</TabsTrigger> : null}
                <TabsTrigger className="px-2 text-xs" value="prompt">{uiMessages.series_studio_style_video_prompt({}, { locale: zh ? "zh-Hans" : "en" })}</TabsTrigger>
              </TabsList>
              {shot ? <TabsContent className="max-h-64 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-surface-container-low p-3 text-xs leading-6 text-foreground-secondary" value="storyboard">{shot.body}</TabsContent> : null}
              <TabsContent className="max-h-64 overflow-y-auto overscroll-contain whitespace-pre-wrap break-words rounded-md bg-surface-container-low p-3 text-xs leading-6 text-foreground-secondary" value="prompt">{item.nodes.find(entry => entry.nodeType === 'video_generation')?.prompt}</TabsContent>
            </Tabs>
          </div> : null}
        </li>
      })}
    </ul>
    {failures.length ? <div className="grid min-w-0 gap-1 border-t border-border pt-2" data-testid="shot-failures">
      <div className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 flex-1 truncate font-medium text-destructive" title={m.chat_video_shots_failed_hint()}>{m.chat_video_shots_failed({ count: failures.length })}</span>
        {threadId && episodeId && retryIds.length ? (retryState === 'submitted'
          ? <span className="flex-none text-foreground-quaternary">{m.workflow_canvas_agent_plan_retry_submitted()}</span>
          : <Button className="h-7 flex-none px-2 text-xs" disabled={retryState === 'pending'} onClick={retry} size="xs" title={m.chat_video_shots_failed_hint()} type="button" variant="outline">
              {retryState === 'pending' ? <Loader2 aria-hidden className="size-3 animate-spin" /> : null}
              {m.workflow_canvas_agent_plan_retry_failed({ count: retryIds.length })}
            </Button>) : null}
      </div>
      <ul className="min-w-0 divide-y divide-border/60">
        {failures.map(failure => <li className="min-w-0 whitespace-pre-wrap break-words px-1 py-1.5 leading-5 text-foreground-secondary" key={failure.shotId ?? failure.shot}>
          {m.chat_video_shot_failure({ shot: failure.shot, reason: videoShotFailureReason(failure, m) })}
        </li>)}
      </ul>
      {retryState === 'failed' ? <p className="text-destructive" role="alert">{m.workflow_canvas_agent_plan_retry_error()}</p> : null}
    </div> : null}
  </section>
}
