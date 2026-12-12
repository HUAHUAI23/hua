import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Eye, MoreHorizontal, Shrink } from 'lucide-react'
import type { FreeChatLane, LaneCarry } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { formatTokens } from '../domain/format'
import { laneTitle } from '../domain/lane-label'
import { useConversationController } from './conversation-context'

export const carryDescription = (carry: LaneCarry, lanes: FreeChatLane[], m: WebMessages): string => {
  const source = (id: string) => { const lane = lanes.find(item => item.id === id); return lane ? laneTitle(lane, m.free_chat_lane_word()) : '—' }
  if (carry.mode === 'none') return m.free_chat_carry_desc_none()
  if (carry.mode === 'inherit') return m.free_chat_carry_desc_inherit({ lane: source(carry.sourceLaneId) })
  if (carry.mode === 'recent') return m.free_chat_carry_desc_recent({ lane: source(carry.sourceLaneId), count: carry.turns })
  return m.free_chat_carry_desc_custom({ count: carry.sources.length })
}

/** Details have their own control so the lane title consistently toggles its messages. */
export function LaneDetailsMenu({ lane }: { lane: FreeChatLane }) {
  const m = useMessages()
  const [open, setOpen] = useState(false)
  const [viewing, setViewing] = useState(false)
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-xs" className="flex-none text-muted-foreground" aria-label={m.free_chat_lane_details()}>
          <MoreHorizontal aria-hidden="true" className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-0">
        <LaneDetails lane={lane} onClose={() => setOpen(false)} onViewCarry={() => { setOpen(false); setViewing(true) }} />
      </PopoverContent>
    </Popover>
    {viewing ? <CarryContentDialog lane={lane} onClose={() => setViewing(false)} /> : null}
  </>
}

function LaneDetails({ lane, onClose, onViewCarry }: { lane: FreeChatLane; onClose(): void; onViewCarry(): void }) {
  const m = useMessages()
  const c = useConversationController()
  const [pending, setPending] = useState(false)
  const referenceTokens = lane.references.reduce((total, reference) => total + reference.tokenEstimate, 0)
  return <div className="grid gap-3 p-3 text-sm">
    <div className="grid gap-0.5">
      <p className="font-medium">{laneTitle(lane, m.free_chat_lane_word())}</p>
      <p className="text-xs text-muted-foreground">{lane.preset ? m.free_chat_lane_preset_revision({ name: lane.preset.name, revision: lane.preset.revision }) : m.free_chat_no_preset()}</p>
    </div>
    {lane.preset?.outdated ? <div className="grid gap-1.5 rounded-md bg-muted px-2.5 py-2 text-xs text-foreground-secondary">
      <p>{m.free_chat_lane_outdated()}</p>
      <Button size="xs" variant="outline" className="justify-self-start" onClick={() => {
        onClose()
        c.openNewLane({ presetId: lane.preset!.id, carry: { mode: 'inherit', sourceLaneId: lane.id } })
      }}><ArrowUpRight />{m.free_chat_lane_upgrade()}</Button>
    </div> : null}
    {lane.preset?.deleted ? <p className="text-xs text-muted-foreground">{m.free_chat_lane_preset_deleted()}</p> : null}
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
      <dt className="text-muted-foreground">{m.free_chat_lane_carry_label()}</dt>
      <dd>{carryDescription(lane.carry, c.lanes, m)}{lane.compress ? ` · ${m.free_chat_lane_compressed()}` : ''}</dd>
      {lane.references.length ? <>
        <dt className="text-muted-foreground">{m.free_chat_lane_references_label()}</dt>
        <dd className="tabular-nums">{m.free_chat_lane_references_value({ count: lane.references.length, tokens: formatTokens(referenceTokens) })}</dd>
      </> : null}
      <dt className="text-muted-foreground">{m.free_chat_lane_compaction_label()}</dt>
      <dd>{lane.compaction?.status === 'active' ? m.free_chat_lane_compaction_value({ count: lane.compaction.foldedTurns }) : m.free_chat_lane_compaction_none()}</dd>
    </dl>
    <div className="grid gap-px border-t border-border pt-2">
      {lane.references.length ? <MenuButton icon={<Eye />} onClick={onViewCarry}>{m.free_chat_lane_view_carry()}</MenuButton> : null}
      {lane.compaction?.status === 'active' ? <MenuButton icon={<Eye />} onClick={() => { onClose(); c.showCompaction(lane.id) }}>{m.free_chat_lane_view_compaction()}</MenuButton> : null}
      <MenuButton icon={pending ? <Spinner className="size-4" /> : <Shrink />} disabled={pending || c.running} onClick={() => {
        setPending(true)
        void freeChatClient.lanes.compactNow(c.id, lane.id).then(onClose).catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))).finally(() => setPending(false))
      }}>{m.free_chat_compact_now()}</MenuButton>
      <MenuButton icon={<Eye />} onClick={() => { onClose(); c.setViewLane(lane.id) }}>{m.free_chat_lane_view_only()}</MenuButton>
    </div>
  </div>
}

function MenuButton({ icon, children, onClick, disabled = false }: { icon: React.ReactNode; children: React.ReactNode; onClick(): void; disabled?: boolean }) {
  return <button type="button" disabled={disabled} onClick={onClick}
    className="flex h-8 items-center gap-2 rounded-sm px-2 text-left text-sm hover:bg-accent disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:text-muted-foreground">
    {icon}{children}
  </button>
}

/** The frozen reference blocks a lane started with, exactly as the model reads them. */
function CarryContentDialog({ lane, onClose }: { lane: FreeChatLane; onClose(): void }) {
  const m = useMessages()
  const c = useConversationController()
  const detail = useQuery({ queryKey: freeChatKeys.carry(c.id, lane.id), queryFn: () => freeChatClient.lanes.carry(c.id, lane.id) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent closeLabel={m.common_cancel()} className="max-h-[min(44rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{m.free_chat_lane_view_carry()}</DialogTitle>
        <DialogDescription>{m.free_chat_lane_view_carry_hint()}</DialogDescription>
      </DialogHeader>
      <div className="grid min-h-0 gap-3 overflow-y-auto">
        {detail.isLoading ? <Spinner className="size-4 text-muted-foreground" /> : null}
        {detail.data?.references.map(reference => <section key={reference.position} className="grid gap-1.5">
          <p className="text-xs font-medium text-foreground-secondary">{reference.sourceLabel} · {reference.kind === 'summary' ? m.free_chat_mark_summary() : m.free_chat_mark_reference()}</p>
          <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 font-sans text-xs leading-5 whitespace-pre-wrap text-foreground-secondary">{reference.content}</pre>
        </section>)}
      </div>
    </DialogContent>
  </Dialog>
}
