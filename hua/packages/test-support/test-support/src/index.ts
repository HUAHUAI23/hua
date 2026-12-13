import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { openTestDatabase, type HuaDatabase } from '@hua/db'
import { createEnvironment } from './environment.ts'
import { closeServer, listenLoopback } from './http-server.ts'

/** Isolated files and SQLite state for one Host integration test. */
export interface TestEnvironment {
  /** Unique temporary home directory. Callers inject it into Host configuration explicitly. */
  readonly home: string
  /** Absolute path to the real temporary SQLite database. */
  readonly databasePath: string
  /** Open database owned by this fixture. */
  readonly database: HuaDatabase
  /** Closes SQLite and removes the temporary home. Safe to await more than once. */
  cleanup(): Promise<void>
}

/** Creates a unique HUA_HOME and an isolated real SQLite database for a test. */
export async function createTestEnvironment(): Promise<TestEnvironment> {
  return createEnvironment(() => openTestDatabase())
}

/** Request and response pair owned by one mock route. */
export type MockRouteHandler = (request: IncomingMessage, response: ServerResponse) => void | Promise<void>

/** Loopback HTTP server fixture with dynamically replaceable handlers and awaited teardown. */
export interface MockHttpServer {
  /** Base URL using the operating system assigned ephemeral port. */
  readonly baseUrl: string
  /** Registers a route and returns a disposer that removes only that registration. */
  route(method: string, pathname: string, handler: MockRouteHandler): () => void
  /** Stops accepting requests and resolves after the listening socket closes. */
  cleanup(): Promise<void>
}

/** Starts a local HTTP server on an ephemeral loopback port. */
export async function createMockHttpServer(): Promise<MockHttpServer> {
  const routes = new Map<string, MockRouteHandler>()
  const server = createServer((request, response) => {
    void dispatch(routes, request, response)
  })
  let address
  try {
    address = await listenLoopback(server)
  } catch (error) {
    await closeServer(server)
    throw error
  }
  let cleanupPromise: Promise<void> | undefined

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    route(method, pathname, handler) {
      const key = routeKey(method, pathname)
      if (routes.has(key)) throw new Error(`Mock route already registered for ${key}`)
      routes.set(key, handler)
      return () => {
        if (routes.get(key) === handler) routes.delete(key)
      }
    },
    cleanup() {
      cleanupPromise ??= closeServer(server)
      return cleanupPromise
    },
  }
}

/** Writes a JSON response with a stable content type. */
export function jsonResponse(response: ServerResponse, value: unknown, statusCode = 200): void {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(value))
}

/** Writes a byte response with the supplied media type and status. */
export function bytesResponse(response: ServerResponse, value: Uint8Array, contentType = 'application/octet-stream', statusCode = 200): void {
  response.writeHead(statusCode, { 'content-type': contentType })
  response.end(value)
}

function routeKey(method: string, pathname: string): string {
  return `${method.toUpperCase()} ${pathname}`
}

async function dispatch(routes: ReadonlyMap<string, MockRouteHandler>, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
  const handler = routes.get(routeKey(request.method ?? 'GET', pathname))
  if (!handler) {
    jsonResponse(response, { error: 'not_found' }, 404)
    return
  }
  try {
    await handler(request, response)
  } catch (error) {
    if (response.headersSent) {
      response.destroy(error instanceof Error ? error : new Error(String(error)))
      return
    }
    jsonResponse(response, { error: 'handler_failed' }, 500)
  }
}
