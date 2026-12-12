/** Renders an editable story document with outline, review, and isolated selection chat. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ListTree, Loader2, Send } from 'lucide-react'
import type { ChatDocumentOutlineEntry } from '@mina/contracts/modules/chat'
import type { StoryDocumentFormat, StoryDocumentType } from '@mina/contracts/modules/series/story-document'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Popover, PopoverAnchor, PopoverContent } from '@mina/ui/components/popover'

import { useMessages } from '../../../../app/i18n-provider'
import { editorLabels } from '../../../../lib/editor-labels'
import type { ScriptEditorHandle, ScriptSelectionContext } from '@mina/editor'
import { ScriptEditor } from '../../../../components/ScriptEditor'
import { AgentMessageCard } from '../../../workflow-canvas/agent-chat/components/AgentMessageCard'
import type { AgentChatSurface } from '../../../workflow-canvas/agent-chat/domain/chat-surface'
import { resolveScriptOutline } from '../../domain/script-outline'
import { createChatMessage } from '../../../workflow-canvas/agent-chat/api/chat-client'
import { chatKeys } from '../../../workflow-canvas/agent-chat/api/chat-keys'
import { useStudioThread } from '../../hooks/use-studio-thread'
import { rebaseSelection } from '../../domain/selection-rebase'
import { useStageRunActivity } from '../../hooks/use-stage-run-activity'
import { DocumentReviewWorkspace } from './DocumentReviewWorkspace'

interface DocumentPanelDocument {
  content: string
  docType?: StoryDocumentType
  finalizedVersion?: number | undefined
  format?: StoryDocumentFormat
  id?: string
  title?: string
  version: number
}

interface DocumentPanelProps {
  /** Panel-level controls (expand, close) shown beside the meta row. */
  actions?: React.ReactNode
  document: DocumentPanelDocument | undefined
  emptyState?: React.ReactNode
  heading: string
  /**
   * Replaces the heading when the panel shows one of several documents.
   * The control names the current document, so rendering it beside a
   * heading would print that name twice.
   */
  headingControl?: ReactNode
  /** A chain run is producing a new version; the editor stays read-only. */
  isGenerating?: boolean
  isFinalizing?: boolean
  /** What the run is doing, shown instead of a bare "generating". */
  generatingLabel?: string
  isSaving?: boolean
  isSelectionSubmitting?: boolean
  /** Reports the active local selection; it does not retarget the stage composer. */
  onSelectionChange?(selection: { end: number; start: number } | undefined): void
  /** Offers the outline rail; long scripts are unusable without it. */
  showOutline?: boolean
  /** Sends one local instruction whose write scope is exactly this selected range. */
  onSubmitSelectionInstruction?(
    instruction: string,
    selection: { end: number; start: number; version: number },
    threadId: string,
  ): Promise<void>
  /** Project scope for the selection-only conversation thread. */
  selectionProjectId?: string
  /** Shows the accepted version and whether the draft moved past it. */
  showFinalizeState?: boolean
  onReload?(): void
  onFinalize?(): void
  onSave?(content: string, expectedVersion: number): void | Promise<{ version: number }>
  onDirtyChange?(dirty: boolean): void
  /** AI-authored structure; the client only resolves its exact anchors. */
  outline?: readonly ChatDocumentOutlineEntry[]
  readOnly?: boolean
  readOnlyLabel?: string
  saveConflict?: boolean
  showVersion?: boolean
}

const panelClassName = 'flex h-full min-h-0 flex-col'
const headerClassName = 'flex h-11 flex-none items-center gap-2 border-b border-border px-3'
const headingClassName = 'min-w-0 truncate text-sm font-semibold text-foreground'
const versionClassName = 'flex-none rounded-full border border-border px-2 py-0.5 font-mono text-micro tabular-nums text-foreground-secondary'
const metaClassName = 'ml-auto flex flex-none items-center gap-1.5 text-xs text-muted-foreground'
// A script is read in long passes, so the editor is a reading column,
// not a form field: no frame of its own inside the panel's frame. The
// editor fills the panel (its toolbar spans it, it owns the one scroll)
// and only the text is capped where prose stops being comfortable.
const editorShellClassName = 'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
const editorTextClassName = 'mx-auto max-w-[56rem]'
/** The key that opens the selection assistant, written the way this platform writes it. */
const assistantShortcutLabel = typeof navigator !== 'undefined' && /Mac|iPad|iPhone/.test(navigator.userAgent)
  ? '⌘J'
  : 'Ctrl J'
const selectionSurface: AgentChatSurface = {
  attachments: 'none',
  kind: 'stage',
  showChainPicker: false,
  showThreadHistory: false,
}

function SelectionContextBar({ count, text }: { count: number; text: string }) {
  const m = useMessages()
  return (
    <div className="grid gap-1.5 border-y border-border bg-muted px-3 py-2.5">
      <span className="text-micro font-medium text-muted-foreground">
        {m.series_studio_scope_selection({ count })}
      </span>
      <p className="line-clamp-3 whitespace-pre-wrap text-caption leading-5 text-foreground-secondary">
        <mark className="rounded-xs bg-primary/15 text-foreground">{text}</mark>
      </p>
    </div>
  )
}

function SelectionChatComposer({
  disabled,
  readOnly = false,
  onSubmit,
}: {
  disabled: boolean
  readOnly?: boolean
  onSubmit(text: string): Promise<void>
}) {
  const m = useMessages()
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const [text, setText] = useState('')
  const submit = async () => {
    const value = text.trim()
    if (!value || disabled || pending) return
    setError(false)
    setPending(true)
    try {
      await onSubmit(value)
      setText('')
    } catch {
      setError(true)
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="grid h-full min-h-32 grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-md border border-input bg-background transition-colors focus-within:ring-2 focus-within:ring-(--ring-soft)">
      <Textarea
        aria-label={readOnly ? m.editor_assistant_question() : m.series_studio_selection_instruction_placeholder()}
        autoFocus
        className="max-h-40 min-h-16 resize-none rounded-none border-0 bg-transparent px-3 py-2.5 text-caption leading-6 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          }
        }}
        placeholder={readOnly ? m.editor_assistant_question() : m.series_studio_selection_instruction_placeholder()}
        value={text}
      />
      <footer className="flex min-h-9 items-center justify-between gap-2 border-t border-border px-2">
        <span className="min-w-0 truncate text-micro text-destructive" role={error ? 'alert' : undefined}>
          {error ? m.series_studio_selection_send_failed() : ''}
        </span>
        <Button
          aria-label={m.series_studio_selection_send()}
          className="size-7"
          disabled={disabled || pending || !text.trim()}
          onClick={() => void submit()}
          size="icon-sm"
          type="button"
        >
          {pending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
        </Button>
      </footer>
    </div>
  )
}

type SelectionPopoverSide = 'bottom' | 'left' | 'right' | 'top'

interface SelectionPopoverPosition {
  left: number
  side: SelectionPopoverSide
  top: number
}

export const resolveSelectionPopoverSide = (input: {
  desiredWidth: number
  left: number
  top: number
  viewportHeight: number
  viewportWidth: number
}): SelectionPopoverSide => {
  const sideGap = 18
  const spaceLeft = input.left - sideGap
  const spaceRight = input.viewportWidth - input.left - sideGap
  if (spaceLeft >= input.desiredWidth || spaceRight >= input.desiredWidth) {
    return spaceLeft >= input.desiredWidth && spaceLeft >= spaceRight ? 'left' : 'right'
  }
  return input.top >= input.viewportHeight - input.top ? 'top' : 'bottom'
}

/**
 * One story document: the current version, editable in place. Chain
 * runs land new versions server-side, so the editor is read-only while
 * one is streaming and reloads from the server afterwards.
 */
export function DocumentPanel({
  actions,
  document,
  emptyState,
  generatingLabel,
  heading,
  headingControl,
  isGenerating,
  isFinalizing,
  isSaving,
  isSelectionSubmitting,
  onReload,
  onFinalize,
  onSave,
  onDirtyChange,
  onSelectionChange,
  onSubmitSelectionInstruction,
  outline: outlineMetadata = [],
  readOnly,
  readOnlyLabel,
  saveConflict,
  selectionProjectId,
  showFinalizeState,
  showOutline,
  showVersion = true,
}: DocumentPanelProps) {
  const m = useMessages()
  const queryClient = useQueryClient()
  const [askPending, setAskPending] = useState(false)
  const [selectionMode, setSelectionMode] = useState<'ask' | 'edit'>('edit')
  const selectionReadOnly = Boolean(readOnly || isGenerating || !onSubmitSelectionInstruction)
  const askOnly = selectionReadOnly || selectionMode === 'ask'
  const [draft, setDraft] = useState(document?.content ?? '')
  const [editedVersion, setEditedVersion] = useState(document?.version)
  /** The server copy this draft was last loaded from, and the draft itself, as refs
   *  so the version-follow guard reads them without re-running on every keystroke. */
  const syncedContentRef = useRef(document?.content ?? '')
  const draftRef = useRef(draft)
  draftRef.current = draft
  const editorRef = useRef<ScriptEditorHandle | null>(null)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [selectedCount, setSelectedCount] = useState(0)
  const [selectedRange, setSelectedRange] = useState<{ end: number; start: number }>()
  const [selectionPosition, setSelectionPosition] = useState<SelectionPopoverPosition>({ left: 0, side: 'left', top: 0 })
  const [selectionPopoverOpen, setSelectionPopoverOpen] = useState(false)
  const [selectionSession, setSelectionSession] = useState(0)
  const [selectionThreadId, setSelectionThreadId] = useState<string>()
  const selectionSessions = useRef(new Map<number, { documentId: string; start: number; end: number; text: string; threadId: string }>())
  const resumeThread = useRef<string | undefined>(undefined)
  const selectionWorking = useStageRunActivity(selectionThreadId)
  const selectionSessionKeyRef = useRef<string | undefined>(undefined)
  const selectionSessionGenerationRef = useRef(0)
  const selectionController = useStudioThread(
    { ...(selectionProjectId ? { projectId: selectionProjectId } : {}), purpose: 'document_selection' },
    Boolean(selectionProjectId && selectionPopoverOpen && selectedRange),
  )
  const outline = useMemo(
    () => (showOutline ? resolveScriptOutline(document?.content ?? '', outlineMetadata) : []),
    [document?.content, outlineMetadata, showOutline],
  )
  const dirty = draft !== (document?.content ?? '')
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  const selectedText = selectedRange ? draft.slice(selectedRange.start, selectedRange.end) : ''
  const selectedTextPreview = selectedText.length > 600 ? `${selectedText.slice(0, 600)}…` : selectedText
  const selectionSessionKey = selectionPopoverOpen && selectedRange && document
    ? `${document.id ?? 'document'}:${selectionSession}`
    : undefined
  const startSelectionSession = useCallback(() => {
    const generation = selectionSessionGenerationRef.current + 1
    selectionSessionGenerationRef.current = generation
    if (resumeThread.current) {
      selectionController.selectThread(resumeThread.current)
      setSelectionThreadId(resumeThread.current)
      resumeThread.current = undefined
      return
    }
    setSelectionThreadId(undefined)
    void selectionController.createThreadAsync()
      .then((thread) => {
        if (selectionSessionGenerationRef.current === generation) setSelectionThreadId(thread.id)
      })
      .catch(() => undefined)
  }, [selectionController])
  const selectionSessionController = useMemo(() => ({
    ...selectionController,
    activeThread: selectionController.activeThread?.id === selectionThreadId
      ? selectionController.activeThread
      : undefined,
    isLoading: selectionController.isLoading || Boolean(selectionSessionKey && !selectionThreadId && !selectionController.error),
    retry: startSelectionSession,
  }), [selectionController, selectionSessionKey, selectionThreadId, startSelectionSession])

  useEffect(() => {
    if (selectionPopoverOpen && selectedRange && selectionThreadId && document?.id) {
      selectionSessions.current.set(selectionSession, { documentId: document.id, ...selectedRange, text: selectedText, threadId: selectionThreadId })
    }
  }, [document?.id, selectedRange, selectedText, selectionSession, selectionThreadId, selectionPopoverOpen])

  const clearSelection = useCallback(() => {
    const editor = editorRef.current
    setSelectedCount(0)
    setSelectedRange(undefined)
    setSelectionPopoverOpen(false)
    onSelectionChange?.(undefined)
    window.requestAnimationFrame(() => editor?.focus())
  }, [onSelectionChange])

  /**
   * 编辑器把选区换算成整篇文档的字符偏移——制片工作台的改写范围就是按这个坐标传给
   * 服务端的，所以这里只做记录，不再自己量。
   */
  const reportSelection = useCallback((next: ScriptSelectionContext | undefined) => {
    if (!next) {
      if (selectionPopoverOpen) return
      setSelectedCount(0)
      setSelectedRange(undefined)
      setSelectionPopoverOpen(false)
      onSelectionChange?.(undefined)
      return
    }
    setSelectedCount(next.text.length)
    setSelectedRange({ end: next.documentEnd, start: next.documentStart })
    onSelectionChange?.({ end: next.documentEnd, start: next.documentStart })
  }, [onSelectionChange, selectionPopoverOpen])

  /** 选中之后由工具条按钮或 ⌘J 打开助手，选中本身只是给出入口。 */
  const openSelectionAssistant = useCallback((next: ScriptSelectionContext) => {
    const dom = window.getSelection()
    const rect = dom?.rangeCount ? dom.getRangeAt(0).getBoundingClientRect() : undefined
    if (rect && (rect.top || rect.left)) {
      const left = Math.min(window.innerWidth - 24, Math.max(24, rect.left + rect.width / 2))
      const top = Math.min(window.innerHeight - 24, Math.max(24, rect.top))
      setSelectionPosition({
        left,
        side: resolveSelectionPopoverSide({
          desiredWidth: Math.min(720, window.innerWidth - 24),
          left,
          top,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
        }),
        top,
      })
    }
    reportSelection(next)
    const previous = [...selectionSessions.current.entries()].find(([, session]) => session.documentId === document?.id && session.start === next.documentStart && session.end === next.documentEnd && session.text === next.text)
    resumeThread.current = previous?.[1].threadId
    setSelectionSession(previous?.[0] ?? Math.max(0, ...selectionSessions.current.keys(), selectionSession) + 1)
    setSelectionPopoverOpen(true)
  }, [document?.id, selectionSession, reportSelection])

  /** 大纲跳转：把文档偏移交给编辑器，由它滚到对应的块。 */
  const jumpTo = useCallback((offset: number) => {
    editorRef.current?.scrollToOffset(offset)
    setSelectedCount(0)
    setSelectedRange(undefined)
    setSelectionPopoverOpen(false)
    onSelectionChange?.(undefined)
  }, [onSelectionChange])

  useEffect(() => () => onSelectionChange?.(undefined), [onSelectionChange])

  // A selection opens a fresh durable conversation. This keeps another
  // passage or episode from inheriting messages written for an old range.
  useEffect(() => {
    if (!selectionSessionKey) {
      selectionSessionKeyRef.current = undefined
      selectionSessionGenerationRef.current += 1
      setSelectionThreadId(undefined)
      return
    }
    if (selectionSessionKeyRef.current === selectionSessionKey) return
    selectionSessionKeyRef.current = selectionSessionKey
    startSelectionSession()
  }, [selectionSessionKey, startSelectionSession])

  /**
   * A new server version arrives from a save, a refetch or a generation run.
   * Adopting it unconditionally replaced whatever was being typed at that
   * moment, so the draft only follows the server while it has no local edits
   * of its own; a draft that already matches the incoming content is just this
   * panel's own save coming back.
   */
  useEffect(() => {
    if (!document) {
      setDraft('')
      syncedContentRef.current = ''
      setEditedVersion(undefined)
      setSelectedCount(0)
      setSelectedRange(undefined)
      setSelectionPopoverOpen(false)
      return
    }
    if (editedVersion === document.version) return
    if (draftRef.current === document.content) {
      syncedContentRef.current = document.content
      setEditedVersion(document.version)
      return
    }
    if (draftRef.current !== syncedContentRef.current) return
    if (selectionPopoverOpen && selectedRange) {
      const nextRange = rebaseSelection(syncedContentRef.current, document.content, selectedRange)
      setSelectedRange(nextRange)
      setSelectedCount(nextRange.end - nextRange.start)
    }
    setDraft(document.content)
    syncedContentRef.current = document.content
    setEditedVersion(document.version)
  }, [document, editedVersion, selectedRange, selectionPopoverOpen])

  if (!document) {
    return (
      <div className={panelClassName}>
        {isGenerating ? (
          <div className="flex flex-1 items-center justify-center gap-2 p-6 text-sm text-muted-foreground">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            {generatingLabel ?? m.series_studio_script_generating()}
          </div>
        ) : emptyState}
      </div>
    )
  }

  return (
    <div className={panelClassName}>
      <header className={headerClassName}>
        {headingControl ?? <h2 className={headingClassName}>{heading}</h2>}
        {showVersion ? (
          <span className={versionClassName}>v{document.version}</span>
        ) : null}
        {readOnly ? (
          <span className="flex-none rounded-full bg-muted px-2 py-0.5 text-micro text-foreground-secondary">
            {readOnlyLabel ?? m.series_studio_script_batch_readonly()}
          </span>
        ) : null}
        <div className={metaClassName}>
          {isGenerating ? (
            <span className="flex items-center gap-1 text-primary">
              <Loader2 aria-hidden="true" className="size-3 animate-spin" />
              {generatingLabel ?? m.series_studio_script_generating()}
            </span>
          ) : null}
          {showOutline && outline.length > 0 ? (
            <Button
              aria-pressed={outlineOpen}
              onClick={() => setOutlineOpen((open) => !open)}
              size="icon-sm"
              title={m.series_studio_outline_toggle({ count: outline.filter((entry) => entry.level === 'episode').length })}
              variant={outlineOpen ? 'secondary' : 'ghost'}
            >
              <ListTree aria-hidden="true" />
            </Button>
          ) : null}
          {document.id && document.docType && document.format ? (
            <DocumentReviewWorkspace
              document={{
                content: document.content,
                docType: document.docType,
                format: document.format,
                id: document.id,
                title: document.title ?? heading,
                version: document.version,
              }}
              hasUnsavedDraft={dirty}
            />
          ) : null}
          {showFinalizeState && document.finalizedVersion ? (
            <span className={document.version > document.finalizedVersion
              ? 'rounded-sm bg-muted px-1.5 py-0.5 text-xs text-warning'
              : 'rounded-sm bg-muted px-1.5 py-0.5 text-xs text-success'}>
              {document.version > document.finalizedVersion
                ? m.series_studio_script_drifted({ version: document.finalizedVersion })
                : m.series_studio_script_finalized({ version: document.finalizedVersion })}
            </span>
          ) : null}
          {onFinalize && (!document.finalizedVersion || document.version > document.finalizedVersion) ? (
            <Button
              disabled={isFinalizing || isGenerating || readOnly}
              onClick={onFinalize}
              size="sm"
              variant="outline"
            >
              {isFinalizing ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
              {m.series_studio_document_finalize()}
            </Button>
          ) : null}
          {dirty && onSave ? (
            <Button
              disabled={isSaving || isGenerating}
              onClick={() => { void Promise.resolve(onSave(draft, editedVersion ?? document.version)).catch(() => undefined) }}
              size="sm"
              variant="outline"
            >
              {isSaving ? m.series_studio_script_saving() : m.series_studio_document_save()}
            </Button>
          ) : null}
          {actions}
        </div>
      </header>
      {saveConflict ? (
        <div className="flex flex-none items-center justify-between gap-2 border-b border-border bg-muted px-3 py-2 text-xs text-foreground-secondary">
          <span>{m.series_studio_document_conflict()}</span>
          <Button onClick={onReload} size="sm" variant="ghost">
            {m.series_studio_document_reload()}
          </Button>
        </div>
      ) : null}
      <div className="flex min-h-0 flex-1">
        {outlineOpen && outline.length > 0 ? (
          <nav className="min-h-0 w-56 flex-none overflow-y-auto border-r border-border bg-surface-container-lowest p-1.5">
            {outline.map((entry) => (
              <button
                className={entry.level === 'episode'
                  ? 'block w-full truncate rounded-sm px-2 py-1 text-left text-caption font-medium text-foreground hover:bg-accent'
                  : 'block w-full truncate rounded-sm py-1 pl-5 pr-2 text-left text-xs text-muted-foreground hover:bg-accent'}
                key={`${entry.level}-${entry.offset}`}
                onClick={() => jumpTo(entry.offset)}
                type="button"
              >
                {entry.title}
              </button>
            ))}
          </nav>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">
          <div className={editorShellClassName}>
            <ScriptEditor
              assistantOpen={selectionPopoverOpen}
              ariaLabel={heading}
              className={editorTextClassName}
              content={draft}
              placeholder={m.editor_empty_block()}
              labels={{ ...editorLabels(m), ...(askOnly ? { assistant: m.editor_assistant_ask() } : {}) }}
              onChange={(next) => {
                if (next === draftRef.current) return
                setDraft(next)
                setSelectedCount(0)
                setSelectedRange(undefined)
                setSelectionPopoverOpen(false)
                onSelectionChange?.(undefined)
              }}
              {...(selectionProjectId ? { onRequestAssistant: openSelectionAssistant } : {})}
              onSelectionChange={reportSelection}
              readOnly={Boolean(readOnly || isGenerating || askPending || selectionWorking || isSaving)}
              ref={editorRef}
              shortcutLabel={assistantShortcutLabel}
            />
          </div>
        </div>
      </div>
      <Popover
        modal={false}
        onOpenChange={(open) => {
          if (open) setSelectionPopoverOpen(true)
          else clearSelection()
        }}
        open={Boolean(selectionProjectId) && selectionPopoverOpen}
      >
        <PopoverAnchor asChild>
          <span
            aria-hidden="true"
            className="pointer-events-none fixed z-40 size-px"
            style={{ left: selectionPosition.left, top: selectionPosition.top }}
          />
        </PopoverAnchor>
        <PopoverContent
          align="center"
          avoidCollisions
          className="overflow-hidden border border-border bg-background p-0 shadow-floating"
          collisionPadding={12}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          side={selectionPosition.side}
          sideOffset={12}
          sticky="always"
          style={{
            height: 'min(800px, calc(100dvh - 24px), var(--radix-popover-content-available-height))',
            width: 'min(720px, calc(100vw - 24px), var(--radix-popover-content-available-width))',
          }}
        >
          <AgentMessageCard
            closable
            composer={(
              <SelectionChatComposer
                readOnly={askOnly}
                disabled={Boolean(isSelectionSubmitting || askPending || isSaving || selectionWorking || !selectionThreadId || (!askOnly && selectedCount === 0))}
                onSubmit={async (instruction) => {
                  if (!selectedRange || !selectionThreadId) return
                  if (askOnly) {
                    setAskPending(true)
                    try {
                      await createChatMessage(selectionThreadId, {
                        chainKey: 'conversation.general', clientMessageId: crypto.randomUUID(),
                        parts: [{ type: 'text', text: `Discuss the quoted passage and answer the writer's question in their language. This is a read-only conversation.\n${JSON.stringify({ passage: selectedText, question: instruction })}` }],
                      })
                      await queryClient.invalidateQueries({ queryKey: chatKeys.messages(selectionThreadId) })
                    } finally { setAskPending(false) }
                  } else {
                    setAskPending(true)
                    try {
                      const content = draftRef.current
                      const range = { ...selectedRange }
                      let version = editedVersion ?? document.version
                      if (content !== document.content) {
                        const saved = await onSave?.(content, version)
                        if (!saved) throw new Error('The current draft could not be saved.')
                        version = saved.version
                      }
                      await onSubmitSelectionInstruction?.(instruction, { ...range, version }, selectionThreadId)
                      await queryClient.invalidateQueries({ queryKey: chatKeys.messages(selectionThreadId) })
                    } finally { setAskPending(false) }
                  }
                }}
              />
            )}
            contextBar={<>
              <SelectionContextBar count={selectedCount} text={selectedTextPreview} />
              {!selectionReadOnly ? <div className="flex gap-1 border-b border-border px-3 py-1.5">
                <Button size="sm" variant={selectionMode === 'ask' ? 'secondary' : 'ghost'} disabled={askPending || selectionWorking} onClick={() => setSelectionMode('ask')}>{m.script_workbench_selection_mode_ask()}</Button>
                <Button size="sm" variant={selectionMode === 'edit' ? 'secondary' : 'ghost'} disabled={askPending || selectionWorking} onClick={() => setSelectionMode('edit')}>{m.script_workbench_selection_mode_edit()}</Button>
              </div> : null}
            </>}
            controller={selectionSessionController}
            emptyState={(
              <div className="grid max-w-sm gap-2 text-center">
                <h3 className="text-sm font-semibold">{m.series_studio_selection_empty_title()}</h3>
                <p className="text-caption leading-5 text-muted-foreground">
                  {m.series_studio_selection_empty_body()}
                </p>
              </div>
            )}
            onClose={clearSelection}
            surface={selectionSurface}
            title={m.series_studio_selection_assistant_title()}
          />
        </PopoverContent>
      </Popover>
    </div>
  )
}
