import { useChatThreadRealtimeConnected } from '../../../chat-core/domain/chat-realtime'
import { roomKey } from '../../../agent-session/domain/session-refresh'
import { useSessionController } from '../../../agent-session/components/session-context'
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Button } from '@mina/ui/components/button'
import { readyForFirstHandoff, RoomResponseSchema, type EditingRoom, type roomCommand } from '@mina/contracts/modules/production/edit-protocol'
import type { z } from 'zod'
import { toast } from 'sonner'
import { apiClient } from '../../../../lib/api-client'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { useMessages } from '../../../../app/i18n-provider'
import { useProductionView } from '../production-view'
import { timecode } from './timeline'
export async function submit(id: string, command: z.input<typeof roomCommand>, signal?: AbortSignal) {
  const result = await apiClient.api.agents.sessions[':sessionId'].editroom.$post(
    {
      param: { sessionId: id },
      json: { requestId: crypto.randomUUID(), command },
    },
    signal ? { init: { signal } } : undefined,
  )
  if (!result.ok) throw new Error(String(result.status))
  return RoomResponseSchema.parse(await result.json())
}

export function roomStatus(m: ReturnType<typeof useMessages>, state: string) {
  const labels: Record<string, string> = {
    working: m.agent_status_running(),
    paused: m.agent_status_paused(),
    completed: m.agent_status_done(),
    blocked: m.agent_status_blocked(),
    stalled: m.agent_status_stalled(),
    reconciling: m.agent_status_reconciling(),
    pending: m.agent_studio_pending(),
    confirmed: m.agent_studio_approved(),
    returned: m.agent_studio_returned(),
    declined: m.agent_studio_declined(),
    cancelled: m.agent_studio_cancelled(),
    running: m.agent_status_running(),
    failed: m.agent_studio_failed(),
    partial: m.agent_studio_partial(),
    fulfilled: m.agent_studio_fulfilled(),
    succeeded: m.agent_studio_fulfilled(),
    proposed: m.agent_room_pending(),
    committed: m.agent_gate_approved(),
    rejected: m.agent_studio_declined(),
    expired: m.agent_room_closed(),
    superseded: m.agent_room_closed(),
  }
  return labels[state] ?? state
}
export function attention(room: EditingRoom) {
  return room.pickups.filter(
    (p) =>
      p.state === 'pending' || (p.state === 'confirmed' && (p.plans.some((plan) => plan.gate) || (!!p.question && !p.reply))),
  ).length
}
export function RoomLink({ sessionId, compact = false }: { sessionId: string; compact?: boolean }) {
  const m = useMessages(),
    navigate = useNavigate(),
    client = useQueryClient()
  const queryKey = roomKey(sessionId)
  const query = useRoom(sessionId, true)
  const { room, history } = useRoomHistory(query.data, sessionId, true)
  const view = useProductionView(sessionId, !compact || !room)
  const edit = view.data?.overview.edit
  const footage = room?.events.filter((e) => e.action === 'footage').flatMap((e) => e.outputs?.filter((o) => o.media) ?? []) ?? []
  const handoff = useMutation({
    mutationKey: queryKey,
    mutationFn: () => submit(sessionId, { action: 'handoff' }),
    onSuccess: async (r) => {
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, r)
      void client.invalidateQueries({ queryKey })
    },
    onError: (error) => {
      if (!room && error.message === '409') {
        void view.refetch()
        toast.error(m.agent_studio_wait_videos())
      } else toast.error(m.agent_action_failed())
    },
  })
  if (!room && (query.isPending || query.isError || view.isError || !readyForFirstHandoff(view.data?.overview.shots ?? []))) {
    if (compact) return null
    if (query.isError || view.isError) return <span role="alert">{m.agent_action_failed()}</span>
    return <p className="text-sm text-muted-foreground">{query.isPending || view.isPending ? m.agent_studio_wait() : m.agent_studio_wait_videos()}</p>
  }
  const count = room ? attention(room) : 0
  const open = (
    <Button
      variant={compact ? 'outline' : 'default'}
      size="sm"
      disabled={handoff.isPending || query.isPending}
      onClick={async () => {
        const r = room ?? (await handoff.mutateAsync().catch(() => null))
        if (r) await navigate({ to: '/editroom/$roomId', params: { roomId: r.editorId } })
      }}
    >
      {handoff.isPending
        ? m.agent_studio_wait()
        : room
          ? compact
            ? m.agent_room_title()
            : m.agent_room_open()
          : m.agent_studio_handoff()}
      {count > 0 && <b className="rounded-full bg-destructive px-1.5 text-destructive-foreground">{count}</b>}
    </Button>
  )
  if (compact) return open
  const deliveries = room?.events.filter((e) => e.output).reverse() ?? []
  return (
    <article className="grid min-w-0 gap-2 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>{m.agent_room_title()}</strong>
        {open}
      </div>
      {query.isError && <span role="alert">{m.agent_action_failed()}</span>}
      {room && (
        <>
          <div role="status">
            {m.agent_studio_received()} ×{room.handoffs} ·{' '}
            {room.paused ? m.agent_status_paused() : room.exporting ? m.agent_studio_exporting() : roomStatus(m, room.workStatus)}{' '}
            · {m.agent_room_pending()} {count}
          </div>
          <div>
            {m.agent_room_brief()} v{room.document.version} · {m.agent_room_source()} {room.sourceCount ?? room.sources.length} · {m.agent_room_all()}{' '}
            {room.mediaCount ?? room.media.length} · {m.agent_jobs_running({ count: room.activeJobs })}
          </div>
          {footage.length > 0 && (
            <span>
              {m.agent_studio_new()} · {footage.length}
            </span>
          )}
          {edit && (
            <span>
              {m.agent_edit_title()} v{edit.version} · {timecode(edit.durationMs)} · {m.agent_studio_new()} {edit.unusedNewTakes}
            </span>
          )}
          <details>
            <summary>{m.agent_room_brief()}</summary>
            <p className="max-h-56 overflow-auto whitespace-pre-wrap">{room.document.text}</p>
            <Button size="sm" variant="outline" disabled={handoff.isPending} onClick={() => handoff.mutate()}>
              {m.agent_studio_sync()}
            </Button>
          </details>
          {room.pickups.map((p) => (
            <div className="rounded border p-2" key={p.id}>
              {p.title || p.request} · {roomStatus(m, p.state)}{' '}
              {p.batches.map((j) => (
                <span key={j.id}>
                  {roomStatus(m, j.status)} {j.done}/{j.total}
                </span>
              ))}
            </div>
          ))}
          {room.events
            .filter((e) => e.action === 'export' && !e.output)
            .map((e) => (
              <span key={e.job}>
                {m.agent_studio_report()} · {m.agent_status_failed()}
              </span>
            ))}
          {history}
          {deliveries.map((e, i) => (
            <details key={e.job} open={i === 0}>
              <summary>
                {m.agent_studio_report()} · v{e.output!.source.version} · {timecode(Number(e.output!.duration))}
              </summary>
              <video controls preload="none" className="max-h-64 w-full" src={mediaObjectContentUrl(e.output!.media)} />
              <a download href={mediaObjectContentUrl(e.output!.media)}>
                {m.agent_studio_download()}
              </a>
            </details>
          ))}
        </>
      )}
    </article>
  )
}

export function useRoom(sessionId: string, overview = false) {
  const live = useChatThreadRealtimeConnected(useSessionController().session?.threadId)
  return useQuery({
    queryKey: roomKey(sessionId),
    queryFn: async ({ signal }) => {
      try {
        return await submit(sessionId, { action: 'read', ...(overview ? { overview } : {}) }, signal)
      } catch (error) {
        if (error instanceof Error && error.message === '404') return null
        throw error
      }
    },
    retry: 1,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: (query) => (live && !query.state.error ? false : 15000),
  })
}

// Keep the initial room query bounded. Older receipts are immutable and loaded only on demand.
export function useRoomHistory(head: EditingRoom | null | undefined, sessionId: string, overview = false) {
  const m = useMessages()
  const before = head?.nextEventBefore
  const older = useInfiniteQuery({
    queryKey: ['room-history', sessionId, before, overview],
    initialPageParam: before ?? 0,
    enabled: false,
    queryFn: async ({ pageParam, signal }) => {
      const page = await submit(sessionId, { action: 'read', overview, eventBefore: pageParam }, signal)
      return { events: page.events, next: page.nextEventBefore }
    },
    getNextPageParam: page => page.next,
    retry: 1,
  })
  const room = head && older.data ? { ...head,
    events: [...older.data.pages].reverse().flatMap(page => page.events).concat(head.events) } : head
  const history = before && (!older.data || older.hasNextPage) ? (
    <Button size="xs" variant="outline" disabled={older.isFetching} onClick={() => void older.fetchNextPage()}>
      {older.isError ? m.agent_action_failed() : m.agent_edit_load_more()}
    </Button>
  ) : null
  return { room, history }
}
