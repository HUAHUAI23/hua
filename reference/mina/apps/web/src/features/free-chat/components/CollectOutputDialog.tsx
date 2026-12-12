import { useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ChatMessage } from '@mina/contracts/modules/chat'
import { FREE_CHAT_LIMITS } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { messageText } from '../domain/timeline'
import { useConversationController } from './conversation-context'

/** A heading or the first line, trimmed to a usable name. */
export const suggestOutputName = (text: string): string => {
  const heading = /^#{1,4}\s+(.+)$/m.exec(text)?.[1]
  const line = (heading ?? text.split('\n').find(item => item.trim()) ?? '').replace(/[*_`>#]/g, '').trim()
  return line.slice(0, 40)
}

/** Collect an answer (or a part of it) as a named output (docs/design/free-chat/04 §4.5). */
export function CollectOutputDialog({ message, excerpt }: { message: ChatMessage; excerpt: string | undefined }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const original = excerpt ?? messageText(message)
  const [name, setName] = useState(() => suggestOutputName(original))
  const [content, setContent] = useState(original)
  const [error, setError] = useState<string>()
  const [pending, setPending] = useState(false)
  const taken = (c.conversation?.outputs ?? []).some(output => output.name.toLowerCase() === name.trim().toLowerCase())

  const save = async () => {
    if (!name.trim() || !content.trim() || pending) return
    setPending(true)
    setError(undefined)
    try {
      await freeChatClient.outputs.collect(c.id, { name: name.trim(), sourceMessageId: message.id, ...(content.trim() !== messageText(message) ? { content: content.trim() } : {}) })
      await client.invalidateQueries({ queryKey: freeChatKeys.conversation(c.id) })
      c.closeCollect()
    } catch (cause) {
      setError(cause instanceof ApiClientError && cause.code === 'FREE_CHAT_OUTPUT_NAME_TAKEN' ? m.free_chat_output_name_taken() : getErrorMessage(cause, m.free_chat_action_failed()))
    } finally { setPending(false) }
  }

  return <Dialog open onOpenChange={open => { if (!open && !pending) c.closeCollect() }}>
    <DialogContent closeLabel={m.common_cancel()} className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{m.free_chat_collect_title()}</DialogTitle>
        <DialogDescription>{m.free_chat_collect_hint()}</DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={event => { event.preventDefault(); void save() }}>
        <div className="grid gap-1.5">
          <Label htmlFor="output-name">{m.free_chat_output_name()}</Label>
          <Input id="output-name" autoFocus value={name} maxLength={FREE_CHAT_LIMITS.outputNameChars} onFocus={event => event.currentTarget.select()}
            aria-invalid={taken || undefined} onChange={event => setName(event.target.value)} />
          {taken ? <p className="text-xs text-destructive">{m.free_chat_output_name_taken()}</p> : <p className="text-xs text-muted-foreground">{m.free_chat_output_name_hint()}</p>}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="output-content">{m.free_chat_output_content()}</Label>
          <Textarea id="output-content" value={content} onChange={event => setContent(event.target.value)}
            className="h-60 resize-none overflow-y-auto text-sm leading-6 [field-sizing:fixed]" />
          <p className="text-xs text-muted-foreground tabular-nums">{m.free_chat_chars({ count: content.length })}</p>
        </div>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={c.closeCollect}>{m.common_cancel()}</Button>
          <Button type="submit" disabled={pending || !name.trim() || !content.trim() || taken}>{m.free_chat_collect_save()}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
