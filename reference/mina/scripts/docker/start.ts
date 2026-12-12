import { extname, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'

const DEFAULT_PORT = '3000'

process.env.NODE_ENV ??= 'production'
process.env.PORT ??= process.env.MINA_API_PORT ?? DEFAULT_PORT
process.env.MINA_API_PORT ??= process.env.PORT

const staticRoot = resolve(process.env.MINA_WEB_DIST_DIR ?? (Bun.isStandaloneExecutable
  ? resolve(import.meta.dir, 'mina-assets/web')
  : fileURLToPath(new URL('../../apps/web/dist', import.meta.url))))
const indexFile = resolve(staticRoot, 'index.html')
const port = Number.parseInt(process.env.PORT, 10)

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: ${process.env.PORT}`)
}

if (!(await Bun.file(indexFile).exists())) throw new Error(`Web build not found: ${indexFile}`)

const { apiServer, lifecycle } = await import('../../apps/api/src/index.ts')

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

/*
 * This process is the only thing in front of the browser in a container
 * deployment: there is no reverse proxy to negotiate compression for us. Without
 * the block below every visitor downloads the raw build output (roughly 1.5 MB of
 * JavaScript plus 220 KB of CSS), which is what makes the app look like it never
 * loads on a slow or lossy link. Fonts, images and video are already compressed
 * formats, so only text assets are worth encoding.
 */
const compressibleExtensions = new Set(['.css', '.html', '.js', '.json', '.map', '.svg', '.txt'])
const compressionMinBytes = 1024

type Encoding = 'br' | 'gzip'

/*
 * Compression happens once per file and is kept for the process lifetime. Hashed
 * build assets never change under a running container, and the whole text payload
 * compresses down to a few hundred kilobytes, so the cache is bounded by the size
 * of the build rather than by traffic.
 */
const compressedCache = new Map<string, Uint8Array>()

const parseAcceptedEncodings = (header: string | null): Set<string> => {
  const accepted = new Set<string>()

  if (!header) {
    return accepted
  }

  for (const entry of header.split(',')) {
    const [token, ...parameters] = entry.trim().split(';')

    if (!token) {
      continue
    }

    const rejected = parameters.some((parameter) => parameter.replace(/\s/g, '').toLowerCase() === 'q=0')

    if (!rejected) {
      accepted.add(token.trim().toLowerCase())
    }
  }

  return accepted
}

const pickEncoding = (filePath: string, size: number, acceptEncoding: string | null): Encoding | undefined => {
  if (!compressibleExtensions.has(extname(filePath)) || size < compressionMinBytes) {
    return undefined
  }

  const accepted = parseAcceptedEncodings(acceptEncoding)

  if (accepted.has('br')) {
    return 'br'
  }

  return accepted.has('gzip') ? 'gzip' : undefined
}

/*
 * Brotli quality 6 is the deliberate middle ground: it lands within a few percent
 * of maximum brotli on this build while staying fast enough that the first request
 * for a chunk is not noticeably delayed.
 */
const compress = (bytes: Uint8Array, encoding: Encoding): Uint8Array =>
  encoding === 'br'
    ? brotliCompressSync(bytes, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: 6,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.byteLength,
        },
      })
    : gzipSync(bytes, { level: 6 })

const compressedBody = async (filePath: string, encoding: Encoding, file: ReturnType<typeof Bun.file>) => {
  const cacheKey = `${encoding}:${filePath}`
  const cached = compressedCache.get(cacheKey)

  if (cached) {
    return cached
  }

  const compressed = compress(new Uint8Array(await file.arrayBuffer()), encoding)
  compressedCache.set(cacheKey, compressed)

  return compressed
}

const isApiRoute = (pathname: string) =>
  pathname === '/api' || pathname.startsWith('/api/') || pathname === '/docs' || pathname.startsWith('/docs/') || pathname === '/openapi.json'

const isSafeStaticPath = (candidate: string) => {
  const pathFromRoot = relative(staticRoot, candidate)
  return pathFromRoot === '' || (!pathFromRoot.startsWith('..') && !pathFromRoot.includes(`..${sep}`))
}

const responseHeaders = (filePath: string, pathname: string) => {
  const headers = new Headers()
  headers.set('Content-Type', contentTypes[extname(filePath)] ?? 'application/octet-stream')

  if (pathname.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable')
  } else {
    headers.set('Cache-Control', 'no-cache')
  }

  // Every compressible asset varies by encoding whether or not this particular
  // response was encoded, otherwise a shared cache can hand a brotli body to a
  // client that never asked for one.
  if (compressibleExtensions.has(extname(filePath))) {
    headers.set('Vary', 'Accept-Encoding')
  }

  return headers
}

const serveFile = async (filePath: string, pathname: string, method: string, acceptEncoding: string | null) => {
  const file = Bun.file(filePath)

  if (!(await file.exists())) {
    return undefined
  }

  const headers = responseHeaders(filePath, pathname)
  const encoding = pickEncoding(filePath, file.size, acceptEncoding)

  if (!encoding) {
    return new Response(method === 'HEAD' ? null : file, { headers })
  }

  // Embedded production assets are compressed during the build. Source-mode
  // startup can still serve an ordinary Vite output directory.
  const precompressed = Bun.file(`${filePath}.${encoding === 'gzip' ? 'gz' : 'br'}`)
  if (await precompressed.exists()) {
    headers.set('Content-Encoding', encoding)
    headers.set('Content-Length', String(precompressed.size))
    return new Response(method === 'HEAD' ? null : precompressed, { headers })
  }

  const body = await compressedBody(filePath, encoding, file)
  headers.set('Content-Encoding', encoding)
  headers.set('Content-Length', String(body.byteLength))

  return new Response(method === 'HEAD' ? null : body, { headers })
}

const server = Bun.serve({
  hostname: '0.0.0.0',
  port,
  websocket: apiServer.websocket,
  async fetch(request, server) {
    const url = new URL(request.url)

    if (isApiRoute(url.pathname)) {
      return apiServer.fetch(request, server)
    }

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Not found', { status: 404 })
    }

    const acceptEncoding = request.headers.get('Accept-Encoding')

    let decodedPath: string
    try {
      decodedPath = decodeURIComponent(url.pathname)
    } catch {
      return new Response('Not found', { status: 404 })
    }

    if (decodedPath.split('/').some(segment => segment.startsWith('.')) || /\.(?:map|tsx?|br|gz)$/i.test(decodedPath)) {
      return new Response('Not found', { status: 404 })
    }

    const staticPath = resolve(staticRoot, `.${decodedPath}`)

    if (!isSafeStaticPath(staticPath)) {
      return new Response('Not found', { status: 404 })
    }

    const staticResponse = await serveFile(staticPath, url.pathname, request.method, acceptEncoding)

    if (staticResponse) {
      return staticResponse
    }

    if (extname(url.pathname)) {
      return new Response('Not found', { status: 404 })
    }

    const indexResponse = await serveFile(indexFile, '/', request.method, acceptEncoding)

    return indexResponse ?? new Response('Web build not found', { status: 500 })
  },
})
lifecycle.attachServer(server)

console.log(`Mina web server listening on http://0.0.0.0:${port}`)
