/** The current style stays beside a durable conversation and per-save change history. */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { History, Check, Loader2, Copy } from 'lucide-react'
import type { AssetScope } from '@mina/contracts/modules/story-assets'
import type { StyleProfile } from '@mina/contracts/modules/agent/style-profile'
import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import type { AgentChatThreadController } from '../../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import type { AgentMessageRenderer } from '../../../workflow-canvas/agent-chat/components/AgentMessageList'
import { AgentDocumentProgress } from '../../../workflow-canvas/agent-chat/components/AgentDocumentProgress'
import { AgentMessageCard } from '../../../workflow-canvas/agent-chat/components/AgentMessageCard'
import { useStyleProfile } from '../../hooks/use-style-profile'
import { useStageAction } from '../../hooks/use-stage-action'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'
import { useStyleSelectionSession } from '../../hooks/use-style-selection-session'
import { rebaseSelection } from '../../domain/selection-rebase'
import { StudioStageLayout, type StudioPane } from '../StudioStageLayout'
import { draftFrom, StyleProfileEditor, useStyleProfileDraft, type StyleSelection } from './StyleProfileEditor'
import { StyleHistoryDialog } from './StyleHistoryDialog'
import { styleFieldLabels } from './style-labels'
import { styleDocumentText, type StyleDocumentView } from '../../domain/style-document'
import { StyleChatComposer } from './StyleChatComposer'
import { StyleSelectionDialog } from './StyleSelectionDialog'
import { StyleTemplatePicker } from './StyleTemplatePicker'

export function StyleStage({ controller, scope, busy = false, beforeLeaveRef, onSelectionBusyChange }: { controller: AgentChatThreadController; scope: AssetScope; busy?: boolean; beforeLeaveRef?: RefObject<(() => Promise<void>) | undefined>; onSelectionBusyChange?(busy: boolean): void }) {
  const m = useMessages(), client = useQueryClient()
  const [pane, setPane] = useState<StudioPane>('result')
  const selectionSession = useStyleSelectionSession(scope)
  const { selection, rebase: rebaseSession } = selectionSession
  const style = useStyleProfile(scope, controller.activeThread?.id, selectionSession.threadId)
  const editor = useStyleProfileDraft(style.profile)
  const action = useStageAction({ projectId: scope.id, threadId: controller.activeThread?.id })
  const [historyOpen, setHistoryOpen] = useState(false), [historyVersion, setHistoryVersion] = useState<number>()
  const [view, setView] = useState<StyleDocumentView>('formatted')
  const [copyState, setCopyState] = useState<'idle' | 'done' | 'error'>('idle')
  const [selectionSubmitting, setSelectionSubmitting] = useState(false)
  const selectionWorking = useStageRunActivity(selectionSession.threadId)
  const selectionBusy = selectionSubmitting || selectionWorking
  useEffect(() => {
    onSelectionBusyChange?.(selectionBusy)
    return () => onSelectionBusyChange?.(false)
  }, [onSelectionBusyChange, selectionBusy])
  const [saveError, setSaveError] = useState(false)
  const pendingSave = useRef<Promise<StyleProfile | undefined> | undefined>(undefined)
  const latest = useRef({ editor, profile: style.profile })
  latest.current = { editor, profile: style.profile }
  const failedDraft = useRef<string | undefined>(undefined)
  useEffect(() => setCopyState('idle'), [editor.draft])
  const labels = styleFieldLabels(m)
  const working = busy || action.isRunning || selectionBusy
  const ensureSaved = async (): Promise<StyleProfile | undefined> => {
    while (pendingSave.current) await pendingSave.current
    const { editor: current, profile } = latest.current
    if (!current.dirty) return profile
    if (!current.valid || !current.request || !current.draft) throw new Error(m.studio_style_save_conflict())
    const draft = current.draft
    const save = style.save.mutateAsync(current.request).then(response => {
      const saved = response.item
      if (!saved) throw new Error(m.studio_style_save_conflict())
      const newest = latest.current.editor
      latest.current = { profile: saved, editor: { ...newest,
        dirty: JSON.stringify(newest.draft) !== JSON.stringify(draft),
        request: newest.request ? { ...newest.request, expectedVersion: saved.version ?? 1 } : undefined,
      } }
      current.settle(saved, draft); setSaveError(false); failedDraft.current = undefined
      void client.invalidateQueries({ queryKey: ['style-history', scope.type, scope.id] })
      return saved
    }).catch(error => { failedDraft.current = JSON.stringify(draft); setSaveError(true); throw error })
    pendingSave.current = save
    try { return await save } finally { if (pendingSave.current === save) pendingSave.current = undefined }
  }
  const saveRef = useRef(ensureSaved); saveRef.current = ensureSaved
  useEffect(() => {
    if (!beforeLeaveRef) return
    beforeLeaveRef.current = async () => { await saveRef.current() }
    return () => { beforeLeaveRef.current = undefined }
  }, [beforeLeaveRef])
  useEffect(() => {
    if (!editor.dirty || !editor.valid || working || JSON.stringify(editor.draft) === failedDraft.current) return
    const timer = setTimeout(() => { void saveRef.current().catch(() => {}) }, 700)
    return () => clearTimeout(timer)
  }, [editor.dirty, editor.valid, editor.draft, working])
  useEffect(() => {
    if (!style.profile) return
    rebaseSession(style.profile)
  }, [style.profile, rebaseSession])
  const openHistory = (version?: number) => { setHistoryVersion(version); setHistoryOpen(true) }
  const renderMessage: AgentMessageRenderer = (message, timeline) => {
    if (message.role === 'assistant' && timeline && (message.status === 'streaming' || message.status === 'retrying')) return <AgentDocumentProgress message={message} timeline={timeline} />
    const change = message.parts.find(part => part.type === 'style_change')
    if (message.role !== 'assistant') return undefined
    if (!change) {
      const text = message.parts.filter(part => part.type === 'text').map(part => part.text).join('\n')
      if (text.length < 400 || !text.includes('```')) return undefined
      return <details className="rounded-md border border-border px-4 py-3 text-sm" data-testid="style-legacy-response">
        <summary className="cursor-pointer font-medium">{m.studio_style_previous_reply()}</summary>
        <p className="mt-3 whitespace-pre-wrap break-words leading-6 text-muted-foreground">{text.replace(/```[^\n]*\n/g, '').replace(/```/g, '')}</p>
      </details>
    }
    return <section data-testid="style-change-card" className="grid gap-3 rounded-md border border-border p-4">
      <div className="flex items-center gap-2 text-sm font-medium"><Check className="size-4 text-success" aria-hidden /><span>{change.changed.length ? change.changed.map(field => labels[field]).join('、') : m.studio_style_no_changes()}</span><span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">v{change.fromVersion} → v{change.toVersion}</span></div>
      {message.parts.filter(part => part.type === 'text').map((part, index) => <p key={index} className="whitespace-pre-wrap text-sm leading-6">{part.text}</p>)}
      {change.changed.length ? <Button className="justify-self-start" size="sm" variant="outline" onClick={() => openHistory(change.toVersion)}>{m.studio_view_turn_changes()}</Button> : null}
    </section>
  }
  const send = async (text: string, selected?: StyleSelection, attachments?: CreateChatMessageInput['parts']) => {
    if (selected) setSelectionSubmitting(true)
    try {
      await ensureSaved()
      if (selected) {
        if (!selectionSession.threadId) throw new Error(m.studio_style_save_conflict())
        // A completed chat message can arrive before the profile refresh finishes.
        const response = await style.refresh(), saved = response.data
        if (response.isError || !saved) throw new Error(m.studio_style_save_conflict())
        const value = draftFrom(saved)[selected.field]
        const range = rebaseSelection(selected.value, value, selected)
        if (range.end <= range.start) throw new Error(m.chat_error_style_selection_stale())
        await action.runAsync({ chainKey: 'style.bind', threadId: selectionSession.threadId, text, ...(attachments ? { attachments } : {}), runIntent: { mode: 'style_selection', field: selected.field, ...range,
          text: value.slice(range.start, range.end), version: saved.version ?? 1, action: selectionSession.mode } })
      } else await action.runAsync({ chainKey: 'style.bind', text, ...(attachments ? { attachments } : {}) })
    } finally { if (selected) setSelectionSubmitting(false) }
  }
  const canSend = Boolean(controller.activeThread?.id) && !working
  const copyDocument = async () => {
    if (!editor.draft) return
    try { await navigator.clipboard.writeText(styleDocumentText(editor.draft, labels)); setCopyState('done') }
    catch { setCopyState('error') }
  }
  return <>
  <StudioStageLayout pane={pane} onPaneChange={setPane} resultLabel={m.studio_style_tab()} conversation={
    <AgentMessageCard closable={false} controller={controller} fixedChainKey="style.bind" onClose={() => {}} surface="stage" title={m.studio_style_assistant()} renderMessage={renderMessage}
      composerBefore={<StyleTemplatePicker projectId={scope.id} {...(editor.draft?.summary ? { currentSummary: editor.draft.summary } : {})} onBeforeApply={async () => (await ensureSaved())?.version} onApplied={() => { void style.refresh() }} />}
      composer={<StyleChatComposer allowAttachments disabled={!canSend} onSend={(text, attachments) => send(text, undefined, attachments)} />}
      headerMeta={m.studio_style_chat_scope()}
      emptyState={<div className="space-y-2 py-2 text-sm leading-6"><p className="font-medium">{m.studio_style_chat_title()}</p><p className="text-muted-foreground">{m.studio_style_chat_hint()}</p><p className="rounded-md bg-muted px-3 py-2 text-caption text-muted-foreground">{m.studio_style_chat_example()}</p></div>} />
  }>
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <section className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col overflow-hidden rounded-md border border-border bg-background">
        <header className="flex min-h-12 flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <h2 className="min-w-0 flex-1 text-sm font-semibold">{m.studio_style_document_title()}</h2>
          {style.profile ? <><span className="text-xs text-muted-foreground" role="status">{style.save.isPending ? m.studio_style_saving() : editor.dirty ? m.studio_style_unsaved() : m.studio_style_saved()}</span>
            <Button size="sm" variant="ghost" aria-label={m.studio_style_history()} onClick={() => openHistory()}><History aria-hidden />{m.studio_style_versions()}<span className="font-mono text-xs text-muted-foreground">v{style.profile.version ?? 1}</span></Button></> : null}
        </header>
        {style.profile ? <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
          <div role="group" aria-label={m.studio_style_view()} className="flex items-center gap-0.5 rounded-md bg-muted/60 p-0.5">
            <Button size="xs" variant={view === 'formatted' ? 'secondary' : 'ghost'} aria-pressed={view === 'formatted'} onClick={() => setView('formatted')}>{m.studio_style_formatted()}</Button>
            <Button size="xs" variant={view === 'combined' ? 'secondary' : 'ghost'} aria-pressed={view === 'combined'} onClick={() => setView('combined')}>{m.studio_style_combined()}</Button>
          </div>
          <Button className="ml-auto" size="xs" variant="ghost" onClick={() => void copyDocument()}><Copy aria-hidden className="size-3.5" />{copyState === 'done' ? m.studio_style_copied() : m.studio_style_copy()}</Button>
          {copyState === 'error' ? <span role="alert" className="text-xs text-destructive">{m.studio_style_copy_failed()}</span> : null}
        </div> : null}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
          {style.isLoading ? <p className="py-6 text-sm text-muted-foreground">{m.series_studio_style_loading()}</p>
            : style.profile && editor.draft ? <><p className="py-3 text-xs leading-5 text-muted-foreground">{m.studio_style_fixed_structure_hint()}</p>
              <StyleProfileEditor disabled={working} draft={editor.draft} update={editor.update} view={view} activeField={selectionSession.open ? selection?.field : undefined} onAssist={selectionSession.start} /></>
            : <div className="mx-auto max-w-md py-16 text-center">{working ? <Loader2 aria-hidden className="mx-auto mb-3 size-5 animate-spin text-muted-foreground" /> : null}<h3 className="text-base font-medium">{working ? m.studio_style_generating() : m.series_studio_style_empty_title()}</h3><p className="mt-3 text-sm leading-6 text-muted-foreground">{working ? m.studio_style_generating_hint() : m.studio_style_start_hint()}</p></div>}
          {saveError ? <div className="mt-3 text-xs text-destructive" role="alert"><p>{m.studio_style_save_conflict()}</p><Button variant="outline" size="sm" disabled={style.save.isPending} onClick={() => void ensureSaved().catch(() => {})}>{m.studio_retry()}</Button></div> : null}
        </div>
      </section>
    </main>
  </StudioStageLayout>
  <StyleSelectionDialog open={selectionSession.open} onOpenChange={selectionSession.setOpen} selection={selection} mode={selectionSession.mode} onModeChange={selectionSession.setMode}
    disabled={working} controller={selectionSession.controller} renderMessage={renderMessage} historyOpen={historyOpen} sessionId={selectionSession.sessionId}
    onSend={(text, attachments) => send(text, selection, attachments)} />
  <StyleHistoryDialog
    disabled={editor.dirty || style.save.isPending}
    scope={scope}
    open={historyOpen}
    {...(style.profile?.version !== undefined ? { currentVersion: style.profile.version } : {})}
    {...(historyVersion !== undefined ? { version: historyVersion } : {})}
    onOpenChange={setHistoryOpen}
    onRestored={() => { void style.refresh(); setHistoryOpen(false) }}
  />
  </>
}
