import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Shrink, Undo2 } from 'lucide-react'
import type { FreeChatConversation, FreeChatLane } from '@mina/contracts/modules/free-chat'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Spinner } from '@mina/ui/components/spinner'
import { toast } from 'sonner'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { ChatMarkdown } from '../../chat-core/components/ChatMarkdown'
import { freeChatClient } from '../api/free-chat-client'
import { freeChatKeys } from '../api/free-chat-keys'
import { laneTitle } from '../domain/lane-label'
import { EditSummaryDialog } from './CompressionCard'
import { useConversationController } from './conversation-context'

/** Where the rolling summary took over: everything above it reaches the model as that summary. */
export function CompactionMarker({ lane }: { lane: FreeChatLane }) {
  const m = useMessages()
  const c = useConversationController()
  if (!lane.compaction) return null
  return <div className="flex items-center gap-3 py-1">
    <span className="h-px flex-1 border-t border-dashed border-border" />
    <button type="button" onClick={() => c.showCompaction(lane.id)}
      className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
      <Shrink aria-hidden="true" className="size-3.5" />
      {m.free_chat_compaction_marker({ lane: laneTitle(lane, m.free_chat_lane_word()), count: lane.compaction.foldedTurns, version: lane.compaction.seq })}
    </button>
    <span className="h-px flex-1 border-t border-dashed border-border" />
  </div>
}

/** The lane's current rolling summary: read it, rewrite it, or undo the last compaction. */
export function CompactionDialog({ laneId }: { laneId: string }) {
  const m = useMessages()
  const c = useConversationController()
  const client = useQueryClient()
  const lane = c.laneById(laneId)
  const seq = lane?.compaction?.seq
  const detail = useQuery({ enabled: Boolean(seq), queryKey: [...freeChatKeys.compactions(c.id, laneId), seq], queryFn: () => freeChatClient.lanes.compaction(c.id, laneId, seq!) })
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState(false)
  const close = () => c.showCompaction(undefined)
  const refresh = () => client.invalidateQueries({ queryKey: freeChatKeys.conversation(c.id) })
  if (editing && detail.data?.summary !== undefined) return <EditSummaryDialog title={m.free_chat_compaction_edit_title()} initial={detail.data.summary}
    onClose={() => setEditing(false)} onSave={async value => { await freeChatClient.lanes.editCompaction(c.id, laneId, value); await refresh(); close() }} />
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent closeLabel={m.common_cancel()} className="max-h-[min(44rem,calc(100dvh-2rem))] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{m.free_chat_compaction_title()}</DialogTitle>
        <DialogDescription>{lane?.compaction ? m.free_chat_compaction_hint({ count: lane.compaction.foldedTurns }) : null}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 overflow-y-auto rounded-md bg-muted px-4 py-3">
        {detail.isLoading ? <Spinner className="size-4 text-muted-foreground" /> : detail.data?.summary ? <ChatMarkdown text={detail.data.summary} /> : null}
      </div>
      <DialogFooter className="sm:justify-between">
        <Button variant="ghost" disabled={pending} onClick={() => {
          setPending(true)
          void freeChatClient.lanes.revertCompaction(c.id, laneId)
            .then(async () => {
              client.setQueryData<FreeChatConversation>(freeChatKeys.conversation(c.id), current => current ? { ...current,
                lanes: current.lanes.map(item => item.id === laneId ? (({ compaction: _compaction, ...rest }) => rest)(item) : item) } : current)
              await refresh(); close(); toast.success(m.free_chat_compaction_reverted())
            })
            .catch(error => toast.error(getErrorMessage(error, m.free_chat_action_failed()))).finally(() => setPending(false))
        }}><Undo2 />{m.free_chat_compaction_revert()}</Button>
        <div className="flex gap-2">
          <Button variant="outline" disabled={pending || !detail.data} onClick={() => setEditing(true)}>{m.free_chat_edit()}</Button>
          <Button onClick={close}>{m.free_chat_done()}</Button>
        </div>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
