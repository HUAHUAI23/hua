import { useEffect,useRef,useState } from 'react'
import { Loader2,PanelRightClose,Send } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@mina/ui/components/dialog'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { DocumentDiffViewer } from '../../documents/components/DocumentDiffViewer'
import { useMessages } from '../../../app/i18n-provider'

export interface SelectionConversationMessage {
  id: string
  role: 'assistant' | 'user'
  text: string
  change?: { before: string; after: string; fromVersion: number; toVersion: number }
}

interface SelectionAssistantCardProps {
  busy: boolean
  readOnly?: boolean
  disabled: boolean
  messages: SelectionConversationMessage[]
  onClose(): void
  onSubmit(instruction: string, mode: 'ask' | 'edit'): Promise<void>
  selectedText: string
}

/** A document-local conversation surface whose only write scope is one selected passage. */
export function SelectionAssistantCard({
  busy,
  readOnly = false,
  disabled,
  messages,
  onClose,
  onSubmit,
  selectedText,
}: SelectionAssistantCardProps) {
  const m = useMessages()
  const [draft, setDraft] = useState('')
  const [mode, setMode] = useState<'ask' | 'edit'>('edit')
  const [error, setError] = useState(false)
  const [pending, setPending] = useState(false)
  const transcriptRef = useRef<HTMLDivElement | null>(null)
  const preview = selectedText.length > 600 ? `${selectedText.slice(0, 600)}…` : selectedText

  useEffect(() => {
    const transcript = transcriptRef.current
    if (transcript) transcript.scrollTop = transcript.scrollHeight
  }, [busy, messages])

  const submit = async () => {
    const instruction = draft.trim()
    if (!instruction || busy || pending || disabled) return
    setError(false)
    setPending(true)
    try {
      await onSubmit(instruction, readOnly ? 'ask' : mode)
      setDraft('')
    } catch {
      setError(true)
    } finally { setPending(false) }
  }

  return (
    <section className="grid h-full min-h-0 grid-rows-[44px_auto_minmax(0,1fr)_auto] overflow-hidden bg-background text-foreground">
      <header className="flex min-w-0 items-center justify-between gap-1 px-2">
        <strong className="min-w-0 truncate px-2 text-sm font-semibold">
          {m.script_workbench_selection_assistant_title()}
        </strong>
        <Button
          aria-label={m.script_workbench_selection_close()}
          onClick={onClose}
          size="icon-sm"
          title={m.script_workbench_selection_close()}
          variant="ghost"
        >
          <PanelRightClose aria-hidden="true" />
        </Button>
      </header>

      <div className="grid gap-1.5 border-y border-border bg-muted px-3 py-2.5">
        <span className="text-micro font-medium text-muted-foreground">
          {m.script_workbench_selection_scope({ count: selectedText.length })}
        </span>
        <p className="line-clamp-3 whitespace-pre-wrap text-caption leading-5 text-foreground-secondary">
          <mark className="rounded-xs bg-primary/15 text-foreground">{preview}</mark>
        </p>
      </div>

      <div className="min-h-0 overflow-y-auto px-3 py-3" ref={transcriptRef}>
        {messages.length === 0 ? (
          <div className="grid h-full place-content-center gap-2 px-5 text-center">
            <h3 className="text-sm font-semibold">{m.script_workbench_selection_empty_title()}</h3>
            <p className="text-caption leading-5 text-muted-foreground">
              {m.script_workbench_selection_empty_body()}
            </p>
          </div>
        ) : (
          <div className="grid gap-3">
            {messages.map((message) => (
              <div
                className={message.role === 'user'
                  ? 'ml-8 rounded-md bg-muted px-3 py-2 text-caption leading-6 text-foreground'
                  : 'mr-8 rounded-md border border-border bg-card px-3 py-2 text-caption leading-6 text-foreground'}
                key={message.id}
              >
                <p className="whitespace-pre-wrap">{message.text}</p>
                {message.change ? <SelectionChangeDetails change={message.change} /> : null}
              </div>
            ))}
            {busy ? (
              <div className="mr-8 flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-caption text-muted-foreground">
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                {m.script_workbench_selection_working()}
              </div>
            ) : null}
          </div>
        )}
      </div>

      <div className="border-t border-border p-2">
        {!readOnly && <div className="mb-2 flex gap-1">
          {(['edit', 'ask'] as const).map(value => <Button key={value} size="sm" type="button"
            variant={mode === value ? 'secondary' : 'ghost'} aria-pressed={mode === value}
            disabled={busy || disabled} onClick={() => setMode(value)}>
            {value === 'edit' ? m.script_workbench_selection_mode_edit() : m.script_workbench_selection_mode_ask()}
          </Button>)}
        </div>}
        <div className="grid min-h-28 grid-rows-[minmax(0,1fr)_auto] overflow-hidden rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-(--ring-soft)">
          <Textarea
            aria-label={readOnly || mode === 'ask' ? m.editor_assistant_question() : m.script_workbench_selection_instruction_placeholder()}
            autoFocus
            className="max-h-36 min-h-16 resize-none rounded-none border-0 bg-transparent px-3 py-2.5 text-caption leading-6 shadow-none focus-visible:ring-0"
            disabled={busy || disabled}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                void submit()
              }
            }}
            placeholder={disabled
              ? m.script_workbench_selection_waiting_for_save()
              : readOnly ? m.editor_assistant_question() : m.script_workbench_selection_instruction_placeholder()}
            value={draft}
          />
          <footer className="flex min-h-9 items-center justify-between gap-2 border-t border-border px-2">
            <span className="min-w-0 truncate text-micro text-destructive" role={error ? 'alert' : undefined}>
              {error ? m.script_workbench_selection_send_failed() : ''}
            </span>
            <Button
              aria-label={m.script_workbench_selection_send()}
              className="size-7"
              disabled={busy || pending || disabled || !draft.trim()}
              onClick={() => void submit()}
              size="icon-sm"
              type="button"
            >
              {busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
            </Button>
          </footer>
        </div>
      </div>
    </section>
  )
}

function SelectionChangeDetails({ change }: { change: NonNullable<SelectionConversationMessage['change']> }) {
  const m = useMessages()
  const diff = computeDocumentDiff(change)
  return <Dialog><DialogTrigger asChild>
    <Button className="mt-2 gap-2" size="sm" variant="outline"><span className="text-success">+{diff.stats.addedLines}</span><span className="text-destructive">−{diff.stats.deletedLines}</span>{m.script_workbench_view_changes()}</Button>
  </DialogTrigger><DialogContent aria-describedby={undefined} className="flex h-[min(760px,calc(100dvh-24px))] min-h-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
    <DialogHeader className="shrink-0 border-b border-border px-5 py-3"><DialogTitle>{m.script_workbench_view_changes()}</DialogTitle></DialogHeader>
    <div className="min-h-0 flex-1 overflow-auto"><DocumentDiffViewer diff={diff} beforeContent={change.before} afterContent={change.after} /></div>
  </DialogContent></Dialog>
}
