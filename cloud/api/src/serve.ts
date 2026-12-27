/** Listener, probes and graceful stop shared by the API, gateway and worker processes. */
import { z } from 'zod'
import { ConfigError } from './environment.ts'

const PROBE_TIMEOUT_MS = 2000
/** Longest silence Bun allows on a connection, in seconds. Model streams can pause for minutes. */
const IDLE_TIMEOUT_SECONDS = 255

const port = z.coerce.number().int().min(0).max(65_535)
const drain = z.coerce.number().int().min(0).default(30_000)

export interface ListenConfig {
  readonly hostname: string
  /** Zero picks a free port. */
  readonly port: number
  /** Longest wait for running work after a stop signal. The orchestrator must wait longer before it kills the process. */
  readonly drainMs: number
}

/**
 * Reads where a process listens and how long it drains.
 * @param service Middle part of the variable names, as in `HUA_CLOUD_API_PORT`.
 * @param defaultPort Port used when none is set.
 * @param env Process environment.
 * @returns Parsed settings. Throws naming the invalid variable.
 */
export function loadListen(service: 'API' | 'GATEWAY' | 'WORKER', defaultPort: number,
  env: Record<string, string | undefined> = process.env): ListenConfig {
  const portName = `HUA_CLOUD_${service}_PORT`
  const drainName = `HUA_CLOUD_${service}_DRAIN_MS`
  const listenPort = port.safeParse(env[portName] ?? defaultPort)
  const drainMs = drain.safeParse(env[drainName])
  if (!listenPort.success || !drainMs.success) {
    throw new ConfigError('Cloud listener', [...(listenPort.success ? [] : [portName]), ...(drainMs.success ? [] : [drainName])])
  }
  return { hostname: env[`HUA_CLOUD_${service}_HOST`] ?? '0.0.0.0', port: listenPort.data, drainMs: drainMs.data }
}

export interface Service {
  /** Used in log lines, for example `Cloud API`. */
  readonly name: string
  readonly listen: ListenConfig
  /** Rejects while a dependency is unusable. */
  readonly ready: () => Promise<unknown>
  /** Serves everything except the probes. Without it other paths answer 404. */
  readonly fetch?: (request: Request, server: Bun.Server<undefined>) => Response | Promise<Response>
  /** Resolves when work that outlives its response is finished. */
  readonly settled?: () => Promise<unknown>
  /** Releases connections after the last request. */
  readonly close: () => Promise<unknown>
}

async function within(ms: number, work: Promise<unknown>) {
  const timeout = Promise.withResolvers<'timeout'>()
  const timer = setTimeout(() => timeout.resolve('timeout'), ms)
  try {
    return await Promise.race([work.then(() => 'done' as const), timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Listens with `GET /health` (the process answers) and `GET /ready` (it can serve requests).
 * SIGTERM or SIGINT refuses new connections, waits up to `drainMs` for running requests, then closes and exits.
 * @param service Process to run.
 * @returns The listener, and `stop`, which does the same as a signal without exiting.
 */
export function serve(service: Service): { server: Bun.Server<undefined>; stop: () => Promise<void> } {
  const { name, listen, ready, settled, close } = service
  const probe = async () => {
    try {
      if (await within(PROBE_TIMEOUT_MS, ready()) === 'done') return Response.json({ status: 'ready' })
    } catch {
      // The error may quote a connection string. The status is all an orchestrator needs.
    }
    return Response.json({ status: 'unavailable' }, { status: 503 })
  }
  const server = Bun.serve({
    hostname: listen.hostname,
    port: listen.port,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    fetch(request, self) {
      const { pathname } = new URL(request.url)
      if (request.method === 'GET' && pathname === '/health') return Response.json({ status: 'ok' })
      if (request.method === 'GET' && pathname === '/ready') return probe()
      return service.fetch?.(request, self) ?? new Response(null, { status: 404 })
    },
  })
  console.info(`${name} listening on ${server.hostname}:${server.port}`)

  let stopping: Promise<void> | undefined
  const stop = () => stopping ??= (async () => {
    console.info(`${name} stopping`)
    // Closes the listener and idle connections at once, and resolves after the last response.
    const drained = server.stop().then(() => settled?.())
    if (await within(listen.drainMs, drained) === 'timeout') {
      console.error(`${name} stopped before all work finished`)
      await server.stop(true)
    }
    await close()
    console.info(`${name} stopped`)
  })()
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      stop().then(() => process.exit(0), () => {
        console.error(`${name} shutdown failed`)
        process.exit(1)
      })
    })
  }
  return { server, stop }
}
