import { useState } from 'react'
import { ArrowUp, Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { useMessages } from '../../../../app/i18n-provider'

export function SplitRevisionComposer({ batchId, disabled, onSend }: { batchId: string; disabled: boolean; onSend(text: string): Promise<void> }) {
  const m = useMessages()
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const text = drafts[batchId] ?? ''
  const submit = async () => {
    if (!text.trim() || disabled || sending) return
    const submittedBatchId = batchId, submittedText = text
    setSending(true)
    try { await onSend(text.trim()); setDrafts(values => values[submittedBatchId] === submittedText ? { ...values, [submittedBatchId]: '' } : values) }
    catch { /* The page shows the request error, keeping the instruction here for retry. */ }
    finally { setSending(false) }
  }
  return <div className="rounded-md border border-border focus-within:ring-2 focus-within:ring-primary/20">
    <Textarea aria-label={m.studio_split_adjust_placeholder()} placeholder={m.studio_split_adjust_placeholder()} className="min-h-20 resize-none border-0 bg-transparent shadow-none focus-visible:ring-0" value={text} onChange={event => setDrafts(values => ({ ...values, [batchId]: event.target.value }))}
      onKeyDown={event => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void submit() } }} />
    <div className="flex items-center justify-between gap-2 px-3 pb-2"><span className="text-xs text-muted-foreground">{m.studio_split_adjust_scope()}</span><Button aria-label={m.studio_split_adjust_send()} size="icon-sm" disabled={disabled || sending || !text.trim()} onClick={() => void submit()}>{sending ? <Loader2 aria-hidden className="animate-spin" /> : <ArrowUp aria-hidden />}</Button></div>
  </div>
}
