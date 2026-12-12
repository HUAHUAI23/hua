import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { resetScriptHistoryCache } from './history-cache'
import { ScriptLiveTextSchema, ScriptRunEventSchema, SCRIPT_LIVE_TEXT_PHASE, type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import { RealtimeReconnectDelay, realtimeTerminalCloseCodes } from '../../../lib/realtime-reconnect'
import { screenwritingKeys } from '../api/keys'
import { scriptEventsWebSocketUrl } from '../api/screenwriting.client'
import { mergeScriptProgressEvents } from '../domain/model-progress-events'
import { scriptReplayReset } from '../domain/event-replay'
import { refreshScriptTargets, SCRIPT_RECONNECT_TARGETS, scriptRefreshTargets } from '../domain/script-refresh'
import { markScriptRealtime } from '../domain/script-realtime'
import { useScriptLiveTextStore } from '../store/live-text'

/** Bounded live history, batched refreshes and durable cursor replay after reconnect. */
export function useScriptEvents(scriptId: string) {
  const queryClient = useQueryClient()
  const [events, setEvents] = useState<ScriptRunEvent[]>([])
  useEffect(() => {
    setEvents([])
    let sequence = 0
    let streamEpoch: string | undefined
    let replayFloor = 0
    let socket: WebSocket | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    let pending: ScriptRunEvent[] = []
    let castChanged = false
    let stopped = false
    let live = false
    let opened = false
    const backoff = new RealtimeReconnectDelay()
    const flush = () => {
      flushTimer = undefined
      if (stopped || !pending.length) return
      const batch = pending
      pending = []
      setEvents(current => mergeScriptProgressEvents(current, batch))
      // Each event names what it changed; a batch refreshes the union once, never the whole script.
      const targets = batch.flatMap(scriptRefreshTargets)
      if (targets.length) void refreshScriptTargets(queryClient, scriptId, targets)
      if (castChanged) void queryClient.invalidateQueries({ queryKey: ['screenwriting', scriptId, 'cast'] })
      castChanged = false
    }
    const connect = () => {
      if (stopped) return
      const next = new WebSocket(scriptEventsWebSocketUrl(scriptId, sequence, streamEpoch, replayFloor))
      socket = next
      next.onopen = () => {
        if (stopped || socket !== next) return
        backoff.opened()
        if (!live) { live = true; markScriptRealtime(scriptId, true) }
        // The first open follows the mount's own reads, and replay covers events since the cursor.
        // Only a reconnect re-reads, since a gap may predate what replay still holds.
        if (opened) void refreshScriptTargets(queryClient, scriptId, SCRIPT_RECONNECT_TARGETS)
        opened = true
      }
      next.onmessage = message => {
        if (stopped || socket !== next) return
        try {
          const parsed = ScriptRunEventSchema.safeParse(JSON.parse(String(message.data)))
          if (!parsed.success) return
          const event = parsed.data
          if (event.scriptId !== scriptId) return
          if (event.type === 'stream.reset') {
            const reset = scriptReplayReset(event)
            if (!reset) return
            streamEpoch = reset.epoch; replayFloor = reset.floor; sequence = reset.sequence
            clearTimeout(flushTimer); flushTimer = undefined
            pending = []; castChanged = false
            setEvents(mergeScriptProgressEvents([], reset.events))
            void resetScriptHistoryCache(queryClient, scriptId)
            // A replay gap: the durable state may differ anywhere, so this is the one full refresh.
            void queryClient.invalidateQueries({ queryKey: screenwritingKeys.script(scriptId) })
            void queryClient.invalidateQueries({ queryKey: ['screenwriting', scriptId, 'cast'] })
            return
          }
          // Manuscript text being written goes to its own store: it changes several times a
          // second and is no part of the process history.
          if (event.type === 'stream.progress' && event.payload.phase === SCRIPT_LIVE_TEXT_PHASE) {
            const text = ScriptLiveTextSchema.safeParse(event.payload)
            if (text.success) useScriptLiveTextStore.getState().apply(text.data)
            return
          }
          if (event.type !== 'stream.progress') {
            if (event.sequence <= sequence) return
            sequence = event.sequence
          }
          pending.push(event)
          if (pending.length > 300) pending.shift()
          castChanged ||= typeof event.payload.phase === 'string' && event.payload.phase.startsWith('cast_')
          flushTimer ??= setTimeout(flush, 100)
        } catch { /* Malformed packets never replace durable REST state. */ }
      }
      next.onclose = event => {
        if (stopped || socket !== next) return
        socket = undefined
        if (live) { live = false; markScriptRealtime(scriptId, false) }
        clearTimeout(flushTimer); flush()
        if (event.code === 1009) void refreshScriptTargets(queryClient, scriptId, SCRIPT_RECONNECT_TARGETS)
        if (!realtimeTerminalCloseCodes.has(event.code)) retry = setTimeout(connect, backoff.next())
      }
      next.onerror = () => next.close()
    }
    connect()
    return () => {
      stopped = true
      useScriptLiveTextStore.getState().clear()
      if (live) { live = false; markScriptRealtime(scriptId, false) }
      clearTimeout(retry); clearTimeout(flushTimer)
      pending = []
      if (socket?.readyState === WebSocket.CONNECTING) {
        const active = socket
        active.addEventListener('open', () => active.close(), { once: true })
      } else socket?.close()
    }
  }, [queryClient, scriptId])
  return events
}
