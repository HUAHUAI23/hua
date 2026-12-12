import { FileText } from 'lucide-react'
import type { ScriptEpisode, ScriptSessionMessageBody, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { useScriptProposal } from '../hooks/use-screenwriting'

/** A revision draft announced in the conversation; the decision itself lives on the manuscript. */
export function RevisionMessageCard({ body, documents, episodes, active, onOpen }: {
  body: Extract<ScriptSessionMessageBody, { type: 'revision' }>
  documents: readonly ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
  active: boolean
  onOpen(documentId: string, proposalId: string): void
}) {
  const m = useMessages()
  const document = documents.find(item => item.id === body.documentId)
  const proposal = useScriptProposal(body.documentId, body.proposalId)
  const status = proposal.data?.status
  const upstream = body.upstream?.[0]
  return <Button variant="ghost" aria-current={active ? 'true' : undefined} onClick={() => onOpen(body.documentId, body.proposalId)}
    className={cn('grid h-auto w-full min-w-0 justify-stretch gap-1 whitespace-normal border-border-subtle bg-card px-3 py-2.5 text-left font-normal', active && 'bg-accent')}>
    <span className="flex min-w-0 items-center gap-2.5">
      <FileText aria-hidden="true" className="size-4 flex-none text-foreground-quaternary" />
      <span className="min-w-0 flex-1 truncate text-caption font-medium">
        {body.purpose === 'sync' ? m.script_revision_message_sync() : m.script_revision_message_amend()}
        {document ? <span className="font-normal text-muted-foreground"> · {scriptDocumentLabel(m, document, episodes)}</span> : null}
      </span>
      <span className="flex-none text-xs text-muted-foreground">
        {status === 'applied' ? m.script_revision_message_settled_applied() : status === 'rejected' ? m.script_revision_message_settled_rejected() : m.script_revision_view_changes()}
      </span>
    </span>
    <span className="flex min-w-0 items-center gap-2 pl-6.5 text-xs text-muted-foreground">
      <span className={cn('flex-none', body.changes ? 'text-foreground-secondary' : '')}>{body.changes ? m.script_revision_message_changes({ count: body.changes }) : m.script_revision_message_none()}</span>
      {upstream ? <span className="min-w-0 truncate">· {m.script_revision_message_upstream({ title: upstream.title, from: upstream.fromVersion, to: upstream.toVersion })}</span> : null}
    </span>
  </Button>
}
