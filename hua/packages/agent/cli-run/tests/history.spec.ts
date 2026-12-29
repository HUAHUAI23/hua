import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionId } from '@deepseek-ai/dsh-session'
import { expect, it, onTestFinished } from 'vitest'
import { endpointPath, forward } from '../src/bridge.ts'
import { recall, remember } from '../src/history.ts'
import { exportResults } from '../src/output.ts'

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'hua-cli-'))
  onTestFinished(() => rm(home, { recursive: true, force: true, maxRetries: 3 }))
  return home
}

it('按工作区查找上次会话，继续后保留先前子会话，损坏时不回退到别的会话', async () => {
  const home = await fixture()
  const a = SessionId('session-a')
  const child = SessionId('sub')
  const b = SessionId('session-b')
  await remember(home, '雾港', [a], true)
  await remember(home, '雾港', [a, child], false)
  await remember(home, '雾港', [b], true)
  await remember(home, '山谷', [b], true)
  expect(recall(home, '雾港')).toEqual([b])
  expect(recall(home, '雾港', a)).toEqual([a, child])
  await remember(home, '雾港', [a], true)
  expect(recall(home, '雾港')).toEqual([a, child])
  expect(() => recall(home, '山谷', a)).toThrow('找不到')
  const dir = join(home, 'cli', 'sessions')
  for (const path of await readdir(dir)) {
    if ((await readFile(join(dir, path), 'utf8')).includes('sub')) await writeFile(join(dir, path), '{}')
  }
  expect(() => recall(home, '雾港')).toThrow('记录损坏')
})

it('并发导出同名文件不会覆盖原件，路径不能是普通文件', async () => {
  const home = await fixture()
  const source = join(home, '原图.png')
  await writeFile(source, '原件')
  const files = (await Promise.all([exportResults(home, [source, source]), exportResults(home, [source])])).flat()
  expect(files.sort()).toEqual([join(home, '原图-1.png'), join(home, '原图-2.png')])
  await expect(exportResults(source, [source])).rejects.toMatchObject({ code: 'HUA_RUN_EXPORT_FAILED' })
  expect(await readFile(source, 'utf8')).toBe('原件')
})

it('只联系持锁的进程，交出请求后断线不会重发', async () => {
  const home = await fixture()
  await remember(home, home, [SessionId('a')], true)
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\hua-' + randomUUID() : join(home, 'host.sock')
  let count = 0
  const server = createServer(socket => {
    count++
    socket.once('data', () => { socket.end() })
  })
  server.listen(path)
  await once(server, 'listening')
  try {
    await writeFile(endpointPath(home), JSON.stringify({ version: 1, pid: process.pid, path, token: randomUUID() }))
    const send = (pid: number) => forward(home, pid, home, ['画图'], { task: '画图', json: false, allowSpend: false })
    await expect(send(process.pid + 1)).rejects.toMatchObject({ code: 'HUA_RUN_STALE_HOST' })
    expect(count).toBe(0)
    await expect(send(process.pid)).rejects.toMatchObject({ code: 'HUA_RUN_INTERRUPTED' })
    expect(count).toBe(1)
  } finally {
    await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  }
})
