#!/usr/bin/env bash
# Smoke the development shell after build:artifacts, under xvfb on Linux.
set -euo pipefail

log=$(mktemp)
setsid env ELECTRON_DISABLE_GPU=1 DSH_DESKTOP_HOST_STDERR=1 DSH_DESKTOP_OPEN_DEVTOOLS=0 pnpm run start:desktop >"$log" 2>&1 &
launcher=$!
cleanup() {
  kill -TERM -- "-$launcher" 2>/dev/null || true
  wait "$launcher" 2>/dev/null || true
  rm -f "$log"
}
trap cleanup EXIT

# Headless Linux lacks a desktop keyring daemon, so @hua/credentials-keychain rejects
# safeStorage per ADR-0006. The Hua profile disables authentication-token, so no browser `dsh web:` URL is printed.
# Electron authenticates to Desktop Host via its private IPC secret; verify Host liveness,
# renderer boot past [data-dsh-boot], zero client activation failures (#480), and a live
# session controller through CDP.
if node --input-type=module - "$launcher" <<'JS'
import { setTimeout as delay } from 'node:timers/promises'

const launcherPid = Number(process.argv[2])
const rendererPort = process.env.DSH_DESKTOP_RENDERER_DEBUG_PORT
const hostPort = process.env.DSH_DESKTOP_HOST_INSPECT_PORT
const deadline = Date.now() + 360_000
const FAILURE_PATTERNS = [
  /\bentr(?:y|ies) did not activate\b/u,
  /\[session-controller\] control stream failed/u,
  /conflicts with its namespace service/u,
]

function launcherAlive() {
  try {
    process.kill(launcherPid, 0)
    return true
  } catch {
    return false
  }
}

async function fetchJson(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

async function findPageTarget() {
  const targets = await fetchJson(`http://127.0.0.1:${rendererPort}/json/list`)
  if (!Array.isArray(targets)) return null
  return targets.find(target => target.type === 'page' && target.url === 'dsh-app://app/') ?? null
}

async function hostInspectorReady() {
  if (!hostPort) return true
  const targets = await fetchJson(`http://127.0.0.1:${hostPort}/json/list`)
  return Array.isArray(targets) && targets.length > 0
}

function inspectRendererMessage(text, fail) {
  for (const pattern of FAILURE_PATTERNS) {
    if (pattern.test(text)) {
      fail(`Renderer reported startup failure: ${text}`)
      return
    }
  }
}

async function run() {
  let page = null
  while (Date.now() < deadline && launcherAlive()) {
    page = await findPageTarget()
    if (page?.webSocketDebuggerUrl) break
    await delay(250)
  }
  if (!page?.webSocketDebuggerUrl) {
    throw new Error('Electron or Desktop Host did not start before the smoke test deadline.')
  }

  let fatalError = null
  const fail = (message) => {
    if (fatalError === null) fatalError = new Error(message)
  }

  const socket = new WebSocket(page.webSocketDebuggerUrl)
  let nextId = 1
  const pending = new Map()
  const rejectPending = (error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timeout)
      entry.reject(error)
    }
    pending.clear()
  }
  socket.addEventListener('error', () => {
    const error = new Error('Electron renderer CDP connection failed.')
    fail(error.message)
    rejectPending(error)
  })
  socket.addEventListener('close', () => {
    const error = new Error('Electron renderer CDP connection closed.')
    fail(error.message)
    rejectPending(error)
  })
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out connecting to Electron renderer CDP.')),
      Math.max(1, deadline - Date.now()))
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', () => {
      clearTimeout(timeout)
      reject(new Error('Failed to connect to Electron renderer CDP'))
    }, { once: true })
    socket.addEventListener('close', () => {
      clearTimeout(timeout)
      reject(new Error('Electron renderer CDP closed before connecting.'))
    }, { once: true })
    socket.addEventListener('open', () => clearTimeout(timeout), { once: true })
  })

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      reject(new Error('Electron renderer CDP request exceeded the smoke test deadline.'))
      return
    }
    if (socket.readyState !== WebSocket.OPEN) {
      const error = new Error('Electron renderer CDP connection is not open.')
      fail(error.message)
      reject(error)
      return
    }
    const id = nextId++
    const timeout = setTimeout(() => {
      pending.delete(id)
      const error = new Error(`Electron renderer CDP request timed out: ${method}`)
      fail(error.message)
      reject(error)
    }, Math.min(10_000, remaining))
    pending.set(id, { resolve, reject, timeout })
    try {
      socket.send(JSON.stringify({ id, method, params }))
    } catch (error) {
      clearTimeout(timeout)
      pending.delete(id)
      const failure = error instanceof Error ? error : new Error(String(error))
      fail(failure.message)
      reject(failure)
    }
  })

  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data))
    if (typeof message.id === 'number' && pending.has(message.id)) {
      const entry = pending.get(message.id)
      pending.delete(message.id)
      clearTimeout(entry.timeout)
      if (message.error) entry.reject(new Error(message.error.message ?? JSON.stringify(message.error)))
      else entry.resolve(message.result)
      return
    }
    if (message.method === 'Runtime.consoleAPICalled') {
      const text = (message.params?.args ?? [])
        .map(arg => arg.value ?? arg.description ?? '')
        .join(' ')
      inspectRendererMessage(text, fail)
    } else if (message.method === 'Log.entryAdded') {
      const text = String(message.params?.entry?.text ?? '')
      inspectRendererMessage(text, fail)
    }
  })

  try {
    await send('Runtime.enable')
    await send('Log.enable')

    let bootReplacedAt = null
    while (Date.now() < deadline && launcherAlive()) {
      if (fatalError !== null) throw fatalError
      const evaluation = await send('Runtime.evaluate', {
        expression: 'Boolean(document.querySelector("#root > :not([data-dsh-boot])"))',
        returnByValue: true,
      })
      const bootReplaced = evaluation?.result?.value === true
      if (bootReplaced && await hostInspectorReady()) {
        bootReplacedAt ??= Date.now()
        // Wait briefly after the boot screen disappears so late activation or stream failures surface.
        if (Date.now() - bootReplacedAt >= 1500) {
          if (fatalError !== null) throw fatalError
          console.log('Electron created its application page, Desktop Host is listening, and all client plugins activated.')
          return
        }
      }
      await delay(250)
    }
    if (fatalError !== null) throw fatalError
    throw new Error('Electron or Desktop Host did not start before the smoke test deadline.')
  } finally {
    socket.close()
  }
}

run().then(() => {
  process.exit(0)
}, (error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
JS
then
  exit 0
fi

sed -E 's/(token=)[^[:space:]]+/\1[redacted]/g' "$log" >&2
exit 1
