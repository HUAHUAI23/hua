import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, AtSign, FilePlus2, FileText, MessagesSquare, Pencil, SearchX } from 'lucide-react'
import { formatRelativeTime } from '@mina/i18n'
import type { FreeChatAccountOutput, FreeChatOutputSummary } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@mina/ui/components/sheet'
import { useIsMobile } from '@mina/ui/hooks/use-mobile'
import { cn } from '@mina/ui/lib/utils'
import { Spinner } from '@mina/ui/components/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { ListSearchField } from '../../../components/search/ListSearchField'
import { useAccountOutputs } from '../api/use-free-chat'
import { outputExcerpt } from '../domain/output-document'
import { laneTitle } from '../domain/lane-label'
import { useConversationController } from './conversation-context'
import { FloatingPanel, FloatingPanelHeader } from './FloatingPanel'
import { originLabel, OtherOutputDocument, OutputDocument } from './OutputDocument'
import { PanelEmpty } from './PanelEmpty'

type Selection = { kind: 'here' | 'other'; id: string }

/**
 * The conversation's outputs (docs/design/free-chat/04 §4.5) in a floating card that stays open
 * while the conversation goes on: a list to reference or open, and each output as a document
 * (`OutputDocument`). The second tab reads other conversations' outputs, to reference as a copy.
 */
export function OutputsPanel() {
  const m = useMessages()
  const c = useConversationController()
  const [tab, setTab] = useState<'here' | 'other'>('here')
  const [selected, setSelected] = useState<Selection>()
  useEffect(() => { setSelected(c.selectedOutputId ? { kind: 'here', id: c.selectedOutputId } : undefined); if (c.selectedOutputId) setTab('here') }, [c.selectedOutputId, c.outputsOpen])
  const outputs = c.conversation?.outputs ?? []
  const mobile = useIsMobile()
  const [q, setQ] = useState('')
  const visible = [...outputs].reverse().filter(output => `${output.name} ${output.preview}`.toLocaleLowerCase().includes(q.toLocaleLowerCase()))
  if (!c.outputsOpen) return null
  const header = {
    title: m.free_chat_outputs(),
    closeLabel: m.free_chat_outputs_close(),
    onClose: c.closeOutputs,
    ...(selected ? { leading: <Button aria-label={m.free_chat_back()} size="icon-sm" variant="ghost" className="-ml-1.5 text-muted-foreground hover:text-foreground" onClick={() => setSelected(undefined)}><ArrowLeft /></Button> } : {}),
  }
  const content = selected?.kind === 'here' ? <OutputDocument key={selected.id} outputId={selected.id} onBack={() => setSelected(undefined)} />
    : selected?.kind === 'other' ? <OtherOutputDocument key={selected.id} outputId={selected.id} />
    : <Tabs value={tab} onValueChange={value => setTab(value as 'here' | 'other')} className="min-h-0 flex-1 gap-0">
      <div className="px-3 pb-2">
        <TabsList className="w-full">
          <TabsTrigger value="here">{m.free_chat_mention_here()}{outputs.length ? <span className="text-xs text-muted-foreground tabular-nums">{outputs.length}</span> : null}</TabsTrigger>
          <TabsTrigger value="other">{m.free_chat_mention_other()}</TabsTrigger>
        </TabsList>
      </div>
      <TabsContent value="here" className="flex min-h-0 flex-1 flex-col">
        {outputs.length ? <div className="px-3 pb-2"><ListSearchField fill className="w-full" label={m.free_chat_outputs_search()} placeholder={m.free_chat_outputs_search()} value={q} onChange={setQ} /></div> : null}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3">
          {visible.length ? <ul className="grid content-start gap-px">{visible.map(output => <OutputRow key={output.id} output={output} onOpen={() => setSelected({ kind: 'here', id: output.id })} />)}</ul>
            : outputs.length ? <NoMatch onClear={() => setQ('')} />
            : <PanelEmpty icon={<FileText />} title={m.free_chat_outputs_empty_title()} description={m.free_chat_outputs_empty_hint()}
              steps={[
                { icon: <FilePlus2 />, text: m.free_chat_outputs_step_collect() },
                { icon: <Pencil />, text: m.free_chat_outputs_step_edit() },
                { icon: <AtSign />, text: m.free_chat_outputs_step_reference() },
              ]}
              action={<Button variant="ghost" onClick={() => setTab('other')}
                className="h-auto gap-1 rounded-sm px-1 py-0.5 text-xs font-normal text-foreground-secondary hover:bg-transparent hover:text-foreground">
                {m.free_chat_outputs_browse_other()}<ArrowRight className="size-3.5" />
              </Button>} />}
        </div>
      </TabsContent>
      <TabsContent value="other" className="flex min-h-0 flex-1 flex-col"><OtherOutputs onOpen={id => setSelected({ kind: 'other', id })} /></TabsContent>
    </Tabs>
  return mobile ? <Sheet open onOpenChange={open => { if (!open) c.closeOutputs() }}>
    <SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-none">
      <SheetTitle className="sr-only">{m.free_chat_outputs()}</SheetTitle><SheetDescription className="sr-only">{m.free_chat_outputs_hint()}</SheetDescription>
      <FloatingPanelHeader {...header} />
      {content}
    </SheetContent>
  </Sheet> : <FloatingPanel label={m.free_chat_outputs()} {...header}
    className={cn('min-w-80 transition-[width] duration-150 motion-reduce:transition-none', selected ? 'w-[min(46%,38rem)]' : 'w-96 max-w-[42%]')}>
    {content}
  </FloatingPanel>
}

function NoMatch({ onClear }: { onClear(): void }) {
  const m = useMessages()
  return <PanelEmpty icon={<SearchX />} title={m.free_chat_outputs_other_no_match()}
    action={<Button size="sm" variant="ghost" onClick={onClear}>{m.free_chat_search_clear()}</Button>} />
}

/** Outputs of the account's other conversations, newest first, searchable by name. */
function OtherOutputs({ onOpen }: { onOpen(id: string): void }) {
  const m = useMessages()
  const c = useConversationController()
  const [q, setQ] = useState('')
  const list = useAccountOutputs(q, c.id, true, 50, c.conversation?.projectId)
  const items = list.data ?? []
  const searching = Boolean(q.trim())
  return <>
    {items.length || searching ? <div className="grid flex-none gap-1.5 px-3 pb-2">
      <ListSearchField fill className="w-full" label={m.free_chat_outputs_search()} placeholder={m.free_chat_outputs_search()} value={q} onChange={setQ} />
      <p className="px-1 text-xs leading-5 text-muted-foreground">{m.free_chat_outputs_other_hint()}</p>
    </div> : null}
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1.5 pb-3">
      {list.isPending ? <div className="flex justify-center py-10"><Spinner className="size-4 text-muted-foreground" /></div>
        : items.length ? <ul className="grid gap-px">{items.map(output => <OtherOutputRow key={output.id} output={output} onOpen={() => onOpen(output.id)} />)}</ul>
        : searching ? <NoMatch onClear={() => setQ('')} />
        : <PanelEmpty icon={<MessagesSquare />} title={m.free_chat_outputs_other_empty_title()} description={m.free_chat_outputs_other_empty_hint()} />}
    </div>
  </>
}

function OtherOutputRow({ output, onOpen }: { output: FreeChatAccountOutput; onOpen(): void }) {
  const m = useMessages()
  const c = useConversationController()
  const conversationTitle = output.conversationTitle ?? m.free_chat_untitled()
  return <OutputDocumentRow output={output} source={conversationTitle} onOpen={onOpen}
    onReference={() => { c.reference({ ...output, conversationTitle }); c.closeOutputs() }} />
}

function OutputRow({ output, onOpen }: { output: FreeChatOutputSummary; onOpen(): void }) {
  const m = useMessages()
  const c = useConversationController()
  const lane = c.laneById(output.sourceLaneId)
  const source = output.origin ? originLabel(output.origin, m) : lane ? laneTitle(lane, m.free_chat_lane_word()) : undefined
  return <OutputDocumentRow output={output} source={source} onOpen={onOpen} onReference={() => { c.reference(output); c.closeOutputs() }} />
}

/** One document row: name, a two-line excerpt and one line of facts; reference sits outside the open button. */
function OutputDocumentRow({ output, source, onOpen, onReference }: {
  output: FreeChatOutputSummary
  source: string | undefined
  onOpen(): void
  onReference(): void
}) {
  const m = useMessages()
  const { locale } = useI18n()
  return <li className="group/row relative">
    <Button variant="ghost" onClick={onOpen} className="h-auto w-full items-start justify-start gap-2.5 px-2.5 py-2.5 pr-10 text-left font-normal whitespace-normal">
      <FileText aria-hidden="true" className="mt-0.5 size-4 flex-none text-muted-foreground" />
      <span className="grid min-w-0 flex-1 gap-0.5">
        <span className="truncate text-sm leading-5 font-medium">{output.name}</span>
        <span className="line-clamp-2 text-xs leading-5 text-muted-foreground">{outputExcerpt(output.preview)}</span>
        <span className="mt-0.5 truncate text-xs leading-5 text-foreground-quaternary tabular-nums">
          {[source, m.free_chat_chars({ count: output.charCount }), formatRelativeTime(output.updatedAt, locale)].filter(Boolean).join(' · ')}
        </span>
      </span>
    </Button>
    <Button size="icon-sm" variant="ghost" title={m.free_chat_reference()} aria-label={`${m.free_chat_reference()} ${output.name}`} onClick={onReference}
      className="absolute top-2 right-1.5 text-muted-foreground hover:text-foreground sm:opacity-0 sm:group-focus-within/row:opacity-100 sm:group-hover/row:opacity-100"><AtSign /></Button>
  </li>
}
