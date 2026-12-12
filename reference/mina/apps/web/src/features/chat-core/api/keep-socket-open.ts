import { RealtimeReconnectDelay, realtimeTerminalCloseCodes } from '../../../lib/realtime-reconnect'
import { wsAuthProtocols } from '../../auth/ws-auth'

/** A socket that reconnects with jittered backoff and stops on terminal close codes. */
export const keepSocketOpen = (url: () => string, protocol: string, handlers: {
  message(data: string, socket: WebSocket): void
  closed?(code: number): void
}) => {
  let socket: WebSocket | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  const backoff = new RealtimeReconnectDelay()
  const connect = () => {
    if (disposed) return
    const next = new WebSocket(url(), wsAuthProtocols(protocol))
    socket = next
    next.onopen = () => backoff.opened()
    next.onmessage = event => { if (!disposed && socket === next && typeof event.data === 'string') handlers.message(event.data, next) }
    next.onclose = event => {
      if (disposed || socket !== next) return
      handlers.closed?.(event.code)
      if (!realtimeTerminalCloseCodes.has(event.code)) timer = setTimeout(connect, backoff.next())
    }
    next.onerror = () => next.close()
  }
  connect()
  return () => {
    disposed = true
    clearTimeout(timer)
    const active = socket
    if (!active) return
    active.onclose = null; active.onmessage = null; active.onerror = null
    if (active.readyState === WebSocket.CONNECTING) active.addEventListener('open', () => active.close(), { once: true })
    else active.close()
  }
}

