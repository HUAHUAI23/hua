import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, Pencil } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Spinner } from '@mina/ui/components/spinner'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import type { WorkspacePanelProps } from '../../../agent-session/domain/panel-registry'
import { ChatMarkdown } from '../../../chat-core/components/ChatMarkdown'
import { getStoryDocument } from '../../../series-studio/api/story-documents.client'
import { leaveFor, PanelFrame } from './PanelFrame'
import { AskAgent } from './shared'

/** A document body is cached per version: a version already read is never fetched again. */
export const useDocumentBody = (document: { id: string; version: number } | undefined) => useQuery({
  enabled: Boolean(document), queryKey: ['agents', 'production', 'document', document?.id, document?.version], staleTime: Infinity,
  queryFn: async ({ signal }) => (await getStoryDocument(document!.id, signal)).item.content,
})

/** The script as it is now, the brief it was written from folded above it, and a way to change it. */
export function ScriptPanel({ session, onAsk, onConfirmBrief }: WorkspacePanelProps) {
  const m = useMessages()
  const [briefOpen, setBriefOpen] = useState(false)
  const brief = session.brief
  const hasBrief = Boolean(brief.items.length || brief.assumptions.length)
  return <PanelFrame session={session} empty={m.agent_production_script_empty()}>{view => <div className="grid gap-5">
    {hasBrief ? <section aria-label={m.agent_production_brief()} className="grid gap-2">
      <button type="button" aria-expanded={briefOpen} onClick={() => setBriefOpen(open => !open)}
        className="flex min-h-8 items-center gap-1.5 rounded-md text-left text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        <ChevronDown aria-hidden="true" className={cn('size-3.5 flex-none transition-transform', briefOpen ? undefined : '-rotate-90')} />
        <span className="font-medium">{m.agent_production_brief()}</span>
        {!briefOpen ? <span className="min-w-0 truncate">{brief.items.map(item => item.value).join(' · ')}</span> : null}
      </button>
      {briefOpen ? <div className="grid gap-2 rounded-lg bg-background p-3 shadow-xs">
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-caption leading-6">
          {brief.items.map(item => <div key={item.label} className="contents"><dt className="text-muted-foreground">{item.label}</dt>
            <dd className={cn('m-0', item.from === 'agent' ? 'text-foreground-secondary' : 'text-foreground')} title={item.quote ? m.agent_production_brief_quote({ text: item.quote }) : undefined}>
              {item.value}{item.from === 'agent' || item.from === 'reference' ? <span className="ml-1.5 text-xs text-muted-foreground">{item.from === 'agent' ? m.agent_production_brief_reading() : m.agent_production_brief_from_reference()}</span> : null}
              <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                {item.author === 'person' ? <span>{m.agent_execution_editor()}</span> : null}
                {item.quoteSource ? <span>{item.quoteSource.kind === 'decision' ? m.agent_execution_source_decision() : m.agent_execution_source_message()}</span>
                  : !item.confirmedBy && item.from === 'person' ? <span>{m.agent_execution_no_source()}</span> : null}
                {item.confirmedBy ? <span className="text-success">{m.agent_execution_confirmed()}</span>
                  : onConfirmBrief ? <Button type="button" size="xs" variant="link" className="h-auto p-0 text-xs"
                    onClick={() => void onConfirmBrief({ label: item.label, value: item.value })}>{m.agent_execution_confirm_brief()}</Button> : null}
              </div>
              {item.quote && item.quoteSource ? <blockquote className="m-0 mt-1 border-l border-border pl-2 text-xs text-muted-foreground">{item.quote}</blockquote> : null}
            </dd></div>)}
        </dl>
        {brief.assumptions.length ? <ul className="m-0 grid list-none gap-0.5 p-0 text-xs leading-5 text-foreground-secondary">
          {brief.assumptions.map(assumption => <li key={assumption}>{m.agent_production_assumed({ text: assumption })}</li>)}
        </ul> : null}
      </div> : null}
    </section> : null}
    <ScriptBody document={view.overview.script} edit={<Button asChild size="xs" variant="ghost" className="text-muted-foreground">
      <Link to="/studio/$projectId/$episodeId" params={{ projectId: view.workspace.projectId, episodeId: view.workspace.episodeId }} onClick={leaveFor(session.id, view.workspace)}><Pencil />{m.agent_production_edit()}</Link>
    </Button>} />
    {view.overview.script ? <AskAgent placeholder={m.agent_production_ask_script()} selection={[{ kind: 'script', id: view.overview.script.id, label: m.agent_production_artifact_script() }]} onAsk={onAsk} /> : null}
  </div>}</PanelFrame>
}

function ScriptBody({ document, edit }: { document: { id: string; version: number } | undefined; edit: React.ReactNode }) {
  const m = useMessages()
  const body = useDocumentBody(document)
  if (!document) return <p className="m-0 text-sm text-muted-foreground">{m.agent_production_script_empty()}</p>
  return <section className="grid gap-3">
    <div className="flex min-h-7 items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground tabular-nums">v{document.version}</span>
      {edit}
    </div>
    {body.isPending ? <Spinner className="size-4 text-muted-foreground" /> : <ChatMarkdown text={body.data ?? ''} className="text-caption leading-7" />}
  </section>
}
