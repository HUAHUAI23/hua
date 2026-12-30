import { useState, type ReactNode } from 'react'
import { ArrowUp, Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'
import { toast } from 'sonner'

import { useI18n } from '../../../../app/i18n-provider'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'

export type Tone = 'done' | 'working' | 'attention' | 'failed' | 'idle'

const toneClassName: Record<Tone, string> = {
  done: 'bg-success', working: 'bg-primary animate-pulse motion-reduce:animate-none', attention: 'bg-warning', failed: 'bg-destructive', idle: 'bg-foreground-faint',
}

/** A state as a dot and one word; colour only where something needs a look. */
export function StatusDot({ tone, label, className }: { tone: Tone; label: string; className?: string }) {
  return <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground', className)}>
    <span aria-hidden="true" className={cn('size-1.5 flex-none rounded-full', toneClassName[tone])} />
    <span className="min-w-0 truncate">{label}</span>
  </span>
}

/** A section of a detail view: a quiet label, then its content; no rules between sections. */
export function Section({ title, aside, children, className }: { title: ReactNode; aside?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cn('grid min-w-0 gap-2', className)}>
    <div className="flex min-h-6 items-center gap-2">
      <h3 className="m-0 min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">{title}</h3>
      {aside}
    </div>
    {children}
  </section>
}

/**
 * Asks the agent about the item in view, as a message written while pointing at it. Where it is
 * placed says which layer the change belongs to, so the agent need not guess.
 */
export function AskAgent({ placeholder, selection, onAsk, compose, autoFocus, onSent }: {
  placeholder: string
  selection: ReadonlyArray<{ kind: string; id: string; label?: string }>
  onAsk: WorkspacePanelProps['onAsk']
  /** Turns the person's words into the message sent. */
  compose?(text: string): string
  autoFocus?: boolean
  onSent?(): void
}) {
  const { messages: m } = useI18n()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const send = async () => {
    const words = text.trim()
    if (!words || sending) return
    setSending(true)
    const sent = await onAsk({ text: compose ? compose(words) : words, selection })
    setSending(false)
    if (sent) { setText(''); toast.success(m.agent_production_ask_sent()); onSent?.() }
  }
  return <div className="grid gap-2 rounded-lg bg-muted/70 p-2">
    <div className="flex items-end gap-1.5">
      <Textarea value={text} rows={1} aria-label={placeholder} placeholder={placeholder} autoFocus={autoFocus}
        className="max-h-32 min-h-8 flex-1 resize-none border-0 bg-transparent px-1.5 py-1 text-sm shadow-none focus-visible:ring-0"
        onChange={event => setText(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } }} />
      <Button size="icon-sm" aria-label={m.agent_production_ask_send()} disabled={!text.trim() || sending} onClick={() => void send()} className="flex-none rounded-full">
        {sending ? <Loader2 className="animate-spin" /> : <ArrowUp />}
      </Button>
    </div>
  </div>
}

export { DirectAction } from '../../../agent-session/components/DirectAction'
