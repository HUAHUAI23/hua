/** Installed CLI acceptance against a single disposable Assistant connection on loopback. */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const model = 'acceptance-chat'
const reply = 'hua-credential-accepted'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

/** Select the connection the UI saved. Its address and credential reference stay in the desktop database. */
async function selectAssistant(home: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try {
    const rows = db.prepare("SELECT id FROM hua_connections WHERE json_extract(record_json, '$.kind') = 'llm'").all()
    const id = rows[0]?.id
    if (rows.length !== 1 || typeof id !== 'string' || !id) throw new Error('desktop acceptance: expected one saved assistant')
    // Both the next desktop Host and standalone hua-run read this disposable profile.
    // A running Host refuses command-line patches before attempting the handoff.
    await writeFile(join(home, 'profiles', 'hua', 'cordis.patch.yml'), JSON.stringify([
      { id: 'agent-default-model', config: { provider: `hua-${id}`, model } },
      // Keep automatic session naming from making a second model request.
      { id: 'session-title-llm', disabled: true },
    ]))
  } finally {
    db.close()
  }
}

async function runInstalled(resources: string, home: string, cwd: string) {
  const bin = join(resources, 'runtime', 'cli', 'bin')
  const args = ['hua-run', '--json', 'ping']
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/KEY|SECRET|TOKEN|PASSWORD|^(HUA_|DSH_|ELECTRON_|NODE_|NARB_)/iu.test(name)))
  Object.assign(env, {
    // Inspect spawn arguments in memory only. The authorized run checks that tracing works.
    NODE_DEBUG: 'child_process',
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, HUA_HOME: home,
    DSH_DESKTOP_USER_DATA_DIR: join(home, 'electron'), NARB_NATIVE_CACHE_DIR: join(home, 'native'),
  })
  const options = { cwd, env, windowsHide: true, timeout: 120_000, killSignal: 'SIGKILL' as const }
  const child = process.platform === 'win32'
    ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `""${join(bin, 'dsh.cmd')}" ${args.join(' ')}"`],
      { ...options, windowsVerbatimArguments: true })
    : spawn(join(bin, 'dsh'), args, options)
  child.stdin.end()
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk })
  const [code, signal] = await once(child, 'close')
  return { code, signal, stdout, stderr }
}

/**
 * Start a local model and check only requests made during each CLI invocation, excluding UI connection tests.
 * @param resources - Installed directory containing app.asar and runtime.
 * @param home - Disposable desktop data directory.
 * @param apiKey - Disposable secret entered in Settings, never passed to the launcher.
 * @returns Model settings, CLI assertions and the server disposer.
 */
export async function startCredentialAcceptance(resources: string, home: string, apiKey: string) {
  const workspace = join(home, 'workspace')
  await mkdir(workspace)
  const expected = digest(`Bearer ${apiKey}`)
  let requests = 0
  let accepted = 0
  const server = createServer((request, response) => {
    requests++
    request.resume()
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}')
      return
    }
    if (digest(request.headers.authorization ?? '') !== expected) {
      response.writeHead(401).end()
      return
    }
    accepted++
    const chunk = {
      id: 'acceptance', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }],
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' }).end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    await server[Symbol.asyncDispose]()
    throw new Error('desktop acceptance: missing loopback address')
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`, model,
    close: () => server[Symbol.asyncDispose](),
    async check(stage: 'busy' | 'authorized' | 'revoked') {
      if (stage === 'authorized') await selectAssistant(home)
      const before = requests
      const matches = accepted
      const { code, signal, stdout, stderr } = await runInstalled(resources, home, workspace)
      if (stdout.includes(apiKey) || stderr.includes(apiKey)) throw new Error('desktop acceptance: CLI disclosed the saved key')
      // NODE_DEBUG also prints spawn arguments and the child environment. Only report CLI diagnostics.
      const diagnostics = stderr.split(/\r?\n/u).filter(line => line.startsWith('hua-run: ')).join(' | ')
      const failure = (message: string) => new Error(`desktop acceptance: ${message}; stderr: ${diagnostics || '(no hua-run diagnostic)'}`)
      if (signal || typeof code !== 'number') throw failure('installed CLI did not exit normally')
      const startedReader = stderr.includes('--hua-cli-credentials')
      if (startedReader !== (stage === 'authorized')) {
        throw failure(`unexpected credential process state during ${stage} (started ${startedReader}, exit ${code}, requests ${requests - before})`)
      }
      if (stage !== 'revoked') {
        if (code !== 0 || !stdout.includes(reply) || accepted !== matches + 1 || requests !== before + 1) {
          throw failure(`expected one authenticated task during ${stage} (exit ${code}, requests ${requests - before}, accepted ${accepted - matches})`)
        }
      } else {
        if (code !== 1 || !stderr.includes('允许命令行使用已保存的密钥') || requests !== before) {
          throw failure(`expected ${stage} refusal with guidance (exit ${code}, requests ${requests - before})`)
        }
      }
    },
  }
}
