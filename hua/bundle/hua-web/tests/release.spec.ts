/** 独立的版本源只能向已登录设备报告更高的有效版本。 */
import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it, onTestFinished } from 'vitest'
import { availableRelease, releaseSource } from '../src/release.ts'

const config = { version: '1.2.3', checkTimeoutMs: 5000 }

it('源码部署不查更新，拒绝不可信的地址和非法安装版本', () => {
  expect(releaseSource(config)).toBeUndefined()
  for (const releaseUrl of ['http://example.org/', 'https://user@example.org/', 'invalid']) {
    expect(() => releaseSource({ ...config, releaseUrl })).toThrow()
  }
  expect(() => releaseSource({ ...config, version: 'x', releaseUrl: 'https://example.org/' })).toThrow()
})

it('只有新版本显示升级命令，错误、回退和重复版本不提示升级', async () => {
  let version: unknown = '1.10.0'
  const server = createServer((_req, res) => {
    if (version === undefined) { res.writeHead(503).end(); return }
    res.end(JSON.stringify({ version }))
  })
  server.listen(0, '127.0.0.1')
  onTestFinished(() => { server.close() })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('更新源未能启动')
  const url = releaseSource({ ...config, releaseUrl: 'http://127.0.0.1:' + String(address.port) })!
  const controller = new AbortController()
  const check = () => availableRelease(config, url, controller.signal)
  expect(await check()).toBe('1.10.0')
  for (version of ['1.2.3', '1.2.3-alpha.1', '0.9.0']) expect(await check()).toBeUndefined()
  for (version of ['', null, 7, '1.3.0\r\nfoo', undefined]) await expect(check()).rejects.toThrow()
  controller.abort()
  await expect(check()).rejects.toThrow()
})
