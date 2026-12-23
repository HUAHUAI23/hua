import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClient } from 'redis'
import type { RedisEvalClient } from '../src/admission/redis.ts'

const REDIS_SERVER_BIN = '/usr/bin/redis-server'

/** True when either `HUA_CLOUD_TEST_REDIS_URL` or a local `redis-server` binary is available. */
export const hasRedis = Boolean(process.env.HUA_CLOUD_TEST_REDIS_URL) || existsSync(REDIS_SERVER_BIN)

export type LiveRedis = RedisEvalClient & {
  keys(pattern: string): Promise<string[]>
  dumpKey(key: string): Promise<string>
}

async function connectUnixSocket(socketPath: string, timeoutMs = 3_000): Promise<ReturnType<typeof createClient>> {
  const deadline = performance.now() + timeoutMs
  while (!existsSync(socketPath)) {
    if (performance.now() >= deadline) {
      throw new Error(`Timed out waiting for temporary Redis socket: ${socketPath}`)
    }
    await Bun.sleep(10)
  }
  while (true) {
    const client = createClient({ socket: { path: socketPath, reconnectStrategy: false } })
    client.on('error', () => {})
    try {
      await client.connect()
      await client.ping()
      return client
    } catch (error) {
      if (client.isOpen) {
        await client.disconnect().catch((disconnectErr: unknown) => { void disconnectErr })
      }
      if (performance.now() >= deadline) throw error
      await Bun.sleep(15)
    }
  }
}

async function inspectRedis(client: ReturnType<typeof createClient>, key: string): Promise<string> {
  const kind = await client.type(key)
  switch (kind) {
    case 'string':
      return JSON.stringify(await client.get(key))
    case 'hash':
      return JSON.stringify(await client.hGetAll(key))
    case 'zset':
      return JSON.stringify(await client.zRangeWithScores(key, 0, -1))
    default:
      return kind
  }
}

/**
 * Execute `run` against an isolated Redis client, cleaning up temporary server state on exit.
 * @param run - Test callback receiving the connected Redis client and isolated key prefix.
 */
export async function withRedis(run: (redis: LiveRedis, keyPrefix: string) => Promise<void>): Promise<void> {
  const keyPrefix = 'gwtest-' + crypto.randomUUID().replaceAll('-', '')
  const configuredUrl = process.env.HUA_CLOUD_TEST_REDIS_URL
  if (configuredUrl) {
    const client = createClient({ url: configuredUrl })
    client.on('error', () => {})
    await client.connect()
    try {
      await run({
        eval: (script, options) => client.eval(script, options),
        keys: pattern => client.keys(pattern),
        dumpKey: key => inspectRedis(client, key),
      }, keyPrefix)
    } finally {
      const created = await client.keys(`{${keyPrefix}}*`)
      if (created.length > 0) await client.del(created)
      await client.quit()
    }
    return
  }

  const baseDir = process.env.HUA_HOME ?? tmpdir()
  const dir = await mkdtemp(join(baseDir, 'r-'))
  const socketPath = join(dir, 's.sock')
  const proc = Bun.spawn([
    REDIS_SERVER_BIN,
    '--port', '0',
    '--unixsocket', socketPath,
    '--unixsocketperm', '700',
    '--save', '',
    '--appendonly', 'no',
    '--dir', dir,
    '--loglevel', 'warning',
  ], { stdout: 'ignore', stderr: 'pipe' })

  let client: ReturnType<typeof createClient> | undefined
  try {
    client = await connectUnixSocket(socketPath)
    const active = client
    await run({
      eval: (script, options) => active.eval(script, options),
      keys: pattern => active.keys(pattern),
      dumpKey: key => inspectRedis(active, key),
    }, keyPrefix)
  } finally {
    if (client?.isOpen) {
      await client.quit().catch((quitErr: unknown) => { void quitErr })
    }
    proc.kill()
    await proc.exited
    await rm(dir, { recursive: true, force: true })
  }
}
