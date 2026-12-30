import { Context } from '@deepseek-ai/cordis'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import { expect, it, onTestFinished, vi } from 'vitest'
import { mediaRoute } from '../src/media-route.ts'

function fixture() {
  const peer = new Peer(new Context(), { principal: { kind: 'owner' } })
  onTestFinished(() => peer.dispose())
  const file = { absolutePath: '/work/video.mp4', version: 'v1', bytes: 5_000_000_000 }
  const readBytes = vi.fn<Parameters<typeof mediaRoute>[0]['readBytes']>(async (_, path, options, signal) => {
    const offset = options.range?.offset
    if (offset === undefined || signal.aborted || path !== 'video.mp4') throw new Error('Expected a bounded read')
    return { ...file, offset, data: Uint8Array.of(offset, offset + 1), eof: false }
  })
  const route = mediaRoute({
    scopeOf: async sessionId => sessionId === 's1' ? { sessionId, workspaceRoot: '/work' } : undefined,
    stat: async () => file,
    readBytes,
  })
  const request = (range?: string, method = 'GET', query = 'sessionId=s1&path=video.mp4&version=v1') =>
    route.resource(new Request('http://localhost/workspace-media?' + query, { method, headers: range ? { range } : {} }), peer)
  return { request, readBytes, route }
}

it('serves authenticated seek windows and suffixes without a complete workspace file read', async () => {
  const { route, request, readBytes } = fixture()
  expect(route.auth).toBe('required')
  expect((await route.resource(new Request('http://localhost/workspace-media'))).status).toBe(403)
  const head = await request(undefined, 'HEAD')
  expect(head.headers.get('content-length')).toBe('5000000000')
  expect(head.headers.get('accept-ranges')).toBe('bytes')
  expect(head.headers.get('content-type')).toBe('video/mp4')
  expect(readBytes).not.toHaveBeenCalled()
  const result = await request('bytes=101-103')
  expect(result.status).toBe(206)
  expect(result.headers.get('content-range')).toBe('bytes 101-103/5000000000')
  expect(await result.bytes()).toEqual(Uint8Array.of(101, 102, 103))
  expect(readBytes).toHaveBeenCalledTimes(2)
  for (const range of ['bytes=-2', 'bytes=4999999998-', 'bytes=4999999998-5000000001']) {
    const tail = await request(range)
    expect(tail.headers.get('content-range')).toBe('bytes 4999999998-4999999999/5000000000')
    await tail.body?.cancel()
  }
})

it('refuses invalid ranges, unavailable sessions and stale file versions before reading', async () => {
  const { request, readBytes } = fixture()
  for (const range of ['bytes=-0', 'bytes=5000000000-', 'bytes=3-2', 'bytes=1-2,3-4']) {
    expect((await request(range)).status).toBe(416)
  }
  for (const query of ['sessionId=s2&path=video.mp4&version=v1', 'sessionId=s1&path=video.mp4&version=v2', 'sessionId=s1&path=file.txt&version=v1']) {
    expect((await request(undefined, 'GET', query)).status).toBe(404)
  }
  expect(readBytes).not.toHaveBeenCalled()
})

it('stops streaming on replacement or cancellation', async () => {
  const { request, readBytes } = fixture()
  const first = await request()
  await first.body?.cancel()
  expect(readBytes.mock.calls[0]?.[3].aborted).toBe(true)
  readBytes.mockResolvedValueOnce({ absolutePath: '/work/video.mp4', version: 'v2', offset: 1, data: Uint8Array.of(7), eof: false })
  await expect((await request('bytes=1-1')).bytes()).rejects.toThrow('changed')
})
