// Local transport microbenchmark: real Bun/Hono WebSockets + the production chat event bus.
// Omits authentication, REST, database and AI. Client and server share a process/machine.
// Run: bun scripts/performance/websocket-microbench.ts
import { Hono } from '../../apps/api/node_modules/hono/dist/index.js'
import { upgradeWebSocket, websocket } from '../../apps/api/node_modules/hono/dist/adapter/bun/index.js'
import { InMemoryChatEventBus } from '../../apps/api/src/modules/chat/chat-event-bus'
import type { ChatEvent } from '@mina/contracts/modules/chat'
import { mkdir } from 'node:fs/promises'

const count = 1000, ticks = 40, intervalMs = 50
const bus = new InMemoryChatEventBus()
let connected = 0
const app = new Hono().get('/:thread', upgradeWebSocket(c => {
  let unsubscribe: (() => void) | undefined
  return {
    onOpen: (_event, ws) => {
      connected++
      unsubscribe = bus.subscribe(c.req.param('thread')!, event => { if(ws.readyState===1) ws.send(JSON.stringify(event)) })
    },
    onClose: () => { connected--; unsubscribe?.() },
  }
}))
const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch, websocket })
const clients: WebSocket[] = []
let received = 0, receivedBytes = 0, unexpectedClose = 0, latencies: number[] = []
let finished = false
const percentile = (xs: number[], p: number) => [...xs].sort((a,b)=>a-b)[Math.min(xs.length-1,Math.floor(xs.length*p))] ?? 0
const delay = (ms: number) => new Promise<void>(r=>setTimeout(r,ms))
const out: Record<string, unknown> = { observedAt: new Date().toISOString(), bun: Bun.version,
  scope: '1000 local loopback sockets, synthetic streams, same-process clients; excludes auth, DB, AI, proxy, TLS and browsers', ticks, intervalMs }
try {
  const began = performance.now()
  await Promise.all(Array.from({length:count},(_,i)=>new Promise<void>((resolve,reject)=>{
    const socket = new WebSocket(`ws://127.0.0.1:${server.port}/thread-${i}`)
    clients.push(socket)
    const timer = setTimeout(()=>reject(new Error('Local connection timeout')),10000)
    socket.onopen=()=>{clearTimeout(timer);resolve()}
    socket.onerror=()=>{clearTimeout(timer);reject(new Error('Local socket error'))}
    socket.onclose=()=>{if(!finished)unexpectedClose++}
    socket.onmessage=event=>{
      received++; receivedBytes+=Buffer.byteLength(String(event.data))
      const parsed=JSON.parse(String(event.data))
      latencies.push(performance.now()-parsed.emittedAt)
    }
  })))
  out.connections = { opened:connected, elapsedMs:performance.now()-began, processMemory:process.memoryUsage() }
  const phases=[]
  for(const mode of ['current-full-prefix','delta-only-prototype']) {
    received=0; receivedBytes=0; latencies=[]
    let serializedBytes=0, text=''
    const start=performance.now(), cpu=process.cpuUsage(), gaps:number[]=[]
    let previous=start
    for(let tick=1;tick<=ticks;tick++) {
      const now=performance.now();if(tick>1)gaps.push(now-previous);previous=now
      text+='剧本人物场景对话情节'.repeat(3)
      for(let i=0;i<count;i++) {
        const event={type:'chat.message.delta',id:`e-${mode}-${tick}-${i}`,threadId:`thread-${i}`,messageId:`m-${i}`,
          status:'streaming',sequence:tick,createdAt:new Date().toISOString(),delta:'剧本人物场景对话情节'.repeat(3),
          ...(mode==='current-full-prefix'?{text:text.slice(0,20000)}:{}),emittedAt:performance.now()}
        serializedBytes+=Buffer.byteLength(JSON.stringify(event))
        bus.publish(event as ChatEvent)
      }
      await delay(intervalMs)
    }
    const end=Date.now()+5000
    while(received<ticks*count && Date.now()<end)await delay(10)
    phases.push({mode,expectedMessages:ticks*count,received,serializedBytes,receivedBytes,unexpectedClose,
      elapsedMs:performance.now()-start,dispatchGapP95Ms:percentile(gaps,.95),
      localDeliveryP50Ms:percentile(latencies,.5),localDeliveryP95Ms:percentile(latencies,.95),localDeliveryP99Ms:percentile(latencies,.99),
      processCpuMicros:process.cpuUsage(cpu),processMemory:process.memoryUsage()})
  }
  out.phases=phases
  await mkdir('docs/performance/evidence',{recursive:true})
  await Bun.write('docs/performance/evidence/websocket-microbench-2026-09-26.json',JSON.stringify(out,null,2)+'\n')
  console.log(JSON.stringify(out,null,2))
} finally {
  finished=true
  clients.forEach(socket=>socket.close())
  await delay(100)
  await server.stop(true)
}
