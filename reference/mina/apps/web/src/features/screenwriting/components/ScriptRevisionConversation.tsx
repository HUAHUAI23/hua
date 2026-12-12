import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Streamdown } from 'streamdown'
import { useI18n, useMessages } from '../../../app/i18n-provider'
import { agentMarkdownSecurityProps } from '../../chat-core/domain/agent-markdown-security'
import { screenwritingClient } from '../api/screenwriting.client'
import { screenwritingKeys } from '../api/keys'
import { ScriptMessageAttachments } from './ScriptMessageAttachments'

export function ScriptRevisionConversation({ scriptId, stepRunId }: { scriptId: string; stepRunId: string }) {
  const m = useMessages(), { locale } = useI18n()
  const conversation = useQuery({ queryKey: [...screenwritingKeys.script(scriptId), 'conversation', stepRunId],
    queryFn: () => screenwritingClient.stages.conversation(scriptId, stepRunId) })
  const messages = (conversation.data?.items ?? []).filter(message => message.role === 'user' && message.body.type === 'text'
    || message.role === 'agent' && (message.body.type === 'text' || message.body.type === 'step_report'))
  return <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" data-script-revision-conversation>
    <p className="mb-4 text-xs leading-5 text-muted-foreground">{m.script_review_conversation_hint()}</p>
    {conversation.isPending ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 motion-safe:animate-spin" />{m.script_review_conversation_loading()}</p>
      : conversation.isError ? <div role="alert" className="grid justify-items-start gap-2 text-sm"><p>{m.script_review_conversation_error()}</p><Button variant="outline" onClick={() => void conversation.refetch()}>{m.projects_retry()}</Button></div>
      : <div className="mx-auto grid max-w-3xl gap-5">
        {!messages.some(message => message.role === 'user') ? <p className="text-xs text-muted-foreground">{m.script_review_no_user_message()}</p> : null}
        {messages.map(message => {
          const text = message.body.type === 'text' ? message.body.text : message.body.type === 'step_report' ? message.body.sections.filter(section => section.id === 'assistant_reply').map(section => section.content).join('\n\n') : ''
          const attachments = message.body.type === 'text' ? message.body.attachments ?? [] : []
          if (!text && !attachments.length) return null
          return <article key={message.id} className="min-w-0 space-y-2">
            <header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs"><span className="font-medium">{message.role === 'user' ? m.script_review_user_message() : m.script_review_ai_reply()}</span><time className="text-muted-foreground" dateTime={message.createdAt}>{new Date(message.createdAt).toLocaleString(locale)}</time></header>
            {attachments.length ? <ScriptMessageAttachments items={attachments} scriptId={scriptId} messageId={message.id} /> : null}
            {message.role === 'user' ? <p className="whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2.5 text-sm leading-6">{text}</p> : <div className="break-words text-sm leading-7"><Streamdown {...agentMarkdownSecurityProps} mode="static">{text}</Streamdown></div>}
          </article>
        })}
        {!messages.some(message => message.role === 'agent' && (message.body.type === 'text' && message.body.text.trim() || message.body.type === 'step_report' && message.body.sections.some(section => section.id === 'assistant_reply' && section.content.trim()))) ? <p className="text-xs text-muted-foreground">{m.script_review_no_ai_reply()}</p> : null}
      </div>}
  </div>
}
