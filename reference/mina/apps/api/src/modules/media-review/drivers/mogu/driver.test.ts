import { describe, expect, test } from 'bun:test'

import { ReviewError } from '../../review-driver'
import { MoguAssetClient } from './client'
import { classifyMoguReviewError, MoguReviewDriver } from './driver'

interface Call { method: string; url: string; authorization: string | null; body?: Record<string, unknown> }

/** 蘑菇云's asset API as documented: JSON answers, `{ error: { type, message } }` on failure. */
const relay = (answer: (call: Call) => Response) => {
  const calls: Call[] = []
  const fetcher = async (url: string, init: RequestInit) => {
    const call: Call = {
      method: init.method ?? 'GET', url,
      authorization: new Headers(init.headers).get('authorization'),
      ...(init.body ? { body: JSON.parse(String(init.body)) as Record<string, unknown> } : {}),
    }
    calls.push(call)
    return answer(call)
  }
  return { calls, driver: new MoguReviewDriver(new MoguAssetClient(fetcher)) }
}

const error = (status: number, type: string) => Response.json({ error: { type, message: type } }, { status })
const asset = (id: string, status: string, name = 'mina-review_1') => ({ id, uri: `asset://${id}`, object: 'asset', asset_type: 'image', name, status, created_at: 1, updated_at: 1 })

const secret = { apiKey: 'sk-mogu-example', baseUrl: 'https://751855.wengaocloud.com/v1' }
const context = { config: {}, secret, state: { host: '751855.wengaocloud.com' } }

describe('蘑菇云 review driver', () => {
  test('setup proves the key against its asset library at the video host, keyed by the key itself', async () => {
    const { calls, driver } = relay(() => Response.json({ items: [], total: 0, page: 1, page_size: 1 }))
    const prepared = await driver.setup({ config: {}, secret, state: undefined })
    expect(calls).toEqual([{ method: 'GET', url: 'https://751855.wengaocloud.com/v1/assets?page=1&page_size=1', authorization: 'Bearer sk-mogu-example' }])
    expect(prepared.state).toEqual({ host: '751855.wengaocloud.com' })
    expect(prepared.spaceKey).toMatch(/^751855\.wengaocloud\.com\/[0-9a-f]{24}$/)
    // Another key is another library.
    expect((await driver.setup({ config: {}, secret: { ...secret, apiKey: 'sk-other' }, state: undefined })).spaceKey).not.toBe(prepared.spaceKey)
  })

  test('a wrong key is told apart from an outage', async () => {
    const { driver } = relay(() => error(401, 'authentication_error'))
    await expect(driver.setup({ config: {}, secret, state: undefined })).rejects.toMatchObject({ code: 'auth_failed' })
    expect(classifyMoguReviewError(new ReviewError('transient', 'x'))).toBe('transient')
  })

  test('submits the source URL under a name the relay accepts, and finds it again by that exact name', async () => {
    const { calls, driver } = relay(call => call.method === 'POST'
      ? Response.json(asset('asset_1', 'processing', String(call.body!.name)), { status: 202 })
      : Response.json({ items: [asset('asset_9', 'active', 'mina-review_10'), asset('asset_1', 'active', 'mina-review_1')] }))
    expect(await driver.submit(context, { sourceUrl: 'https://cdn.example/face.png', kind: 'image', clientRef: 'mina:review_1' })).toBe('asset_1')
    expect(calls[0]).toMatchObject({ method: 'POST', url: 'https://751855.wengaocloud.com/v1/assets', body: { asset_type: 'image', source_url: 'https://cdn.example/face.png', name: 'mina-review_1' } })
    // The name filter is fuzzy; only the exact name is ours.
    expect(await driver.find(context, 'mina:review_1')).toBe('asset_1')
    expect(calls[1]!.url).toBe('https://751855.wengaocloud.com/v1/assets?page=1&page_size=20&name=mina-review_1')
  })

  test('reads an asset’s state; active gives its asset URI, and a gone or refused asset never becomes usable', async () => {
    let answer = (): Response => Response.json(asset('asset_1', 'processing'))
    const { driver } = relay(() => answer())
    expect(await driver.inspect(context, 'asset_1')).toEqual({ state: 'processing' })
    answer = () => Response.json(asset('asset_1', 'active'))
    expect(await driver.inspect(context, 'asset_1')).toEqual({ state: 'ready', ref: 'asset://asset_1' })
    answer = () => Response.json(asset('asset_1', 'failed'))
    expect(await driver.inspect(context, 'asset_1')).toMatchObject({ state: 'rejected' })
    answer = () => Response.json(asset('asset_1', 'disabled'))
    expect(await driver.inspect(context, 'asset_1')).toMatchObject({ state: 'rejected' })
    answer = () => error(404, 'asset_not_found')
    expect(await driver.inspect(context, 'asset_1')).toMatchObject({ state: 'rejected' })
    answer = () => error(503, 'asset_store_unavailable')
    await expect(driver.inspect(context, 'asset_1')).rejects.toMatchObject({ code: 'space_unavailable' })
  })

  test('a source the relay cannot fetch is told apart from a refused medium', async () => {
    let answer = (): Response => error(400, 'invalid_asset_url')
    const { driver } = relay(() => answer())
    const submit = () => driver.submit(context, { sourceUrl: 'https://cdn.example/face.png', kind: 'image', clientRef: 'mina:r' })
    await expect(submit()).rejects.toMatchObject({ code: 'source_unreachable' })
    answer = () => error(400, 'invalid_asset_file')
    await expect(submit()).rejects.toMatchObject({ code: 'rejected' })
    answer = () => new Response('404 page not found', { status: 404 })
    await expect(submit()).rejects.toMatchObject({ code: 'rejected' })
    answer = () => error(500, 'internal')
    await expect(submit()).rejects.toMatchObject({ code: 'transient' })
  })

  test('removing only forgets the asset: the relay has no delete', async () => {
    const { calls, driver } = relay(() => Response.json({}))
    await driver.remove()
    expect(calls).toEqual([])
    expect(driver.supports('doubao-seedance-2-0-260128')).toBe(true)
    expect(driver.reviews('doubao-seedance-2-0-260128', { kind: 'image', role: 'reference_image' })).toBe(true)
    expect(driver.reviews('doubao-seedance-2-0-260128', { kind: 'audio', role: 'reference_audio' })).toBe(false)
  })
})
