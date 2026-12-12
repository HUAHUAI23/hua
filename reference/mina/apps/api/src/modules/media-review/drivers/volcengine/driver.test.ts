import { describe, expect, test } from 'bun:test'

import { ReviewError } from '../../review-driver'
import { ARK_ASSET_CALLS_PER_SECOND, ArkAssetClient, ArkCallPacer } from './client'
import { classifyVolcengineReviewError, VolcengineReviewDriver, volcengineImageRefusal, VOLCENGINE_REVIEW_GROUP_NAME } from './driver'
import { ArkOpenApiError } from './client'
import { signVolcengineRequest } from './signer'

interface Call { action: string; body: Record<string, unknown>; headers: Record<string, string>; url: string }

/** An Ark asset OpenAPI double: answers per action, records every signed call. */
const upstream = (answers: Record<string, (body: Record<string, unknown>) => Response>) => {
  const calls: Call[] = []
  const fetcher = async (url: string, init: RequestInit) => {
    const action = new URL(url).searchParams.get('Action')!
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    calls.push({ action, body, headers: init.headers as Record<string, string>, url })
    // As the real OpenAPI does (canary, 2026-11-24): ListAssets refuses a filter without GroupType.
    if (action === 'ListAssets' && !(body.Filter as { GroupType?: unknown } | undefined)?.GroupType) {
      return Response.json({ ResponseMetadata: { Error: { Code: 'MissingParameter.Filter.GroupType', Message: 'The required parameter Filter.GroupType is missing.' } } }, { status: 400 })
    }
    const answer = answers[action]
    if (!answer) return Response.json({ ResponseMetadata: { Error: { Code: 'InvalidAction', Message: action } } }, { status: 400 })
    return answer(body)
  }
  return { calls, driver: new VolcengineReviewDriver(new ArkAssetClient(fetcher, new ArkCallPacer(() => 0, async () => {}))) }
}

const ok = (result: unknown) => Response.json({ ResponseMetadata: { RequestId: 'r' }, Result: result })
const fail = (status: number, code: string) => Response.json({ ResponseMetadata: { Error: { Code: code, Message: code } } }, { status })

const config = { region: 'cn-beijing', projectName: 'default' }
const secret = { accessKeyId: 'AKLTexample0001', secretAccessKey: 'secret-example-0001' }
const ready = { config, secret, state: { groupId: 'group-1', groupName: VOLCENGINE_REVIEW_GROUP_NAME } }

describe('Volcengine review driver', () => {
  test('setup creates the project’s shared AIGC group the first time and reuses it after', async () => {
    let groups: Array<{ Id: string; Name: string }> = []
    const { calls, driver } = upstream({
      ListAssetGroups: () => ok({ Items: groups }),
      CreateAssetGroup: body => { groups = [{ Id: 'group-new', Name: String(body.Name) }]; return ok({ Id: 'group-new' }) },
    })
    expect(await driver.setup({ config, secret, state: undefined })).toEqual({
      spaceKey: 'cn-beijing/default/group-new', state: { groupId: 'group-new', groupName: VOLCENGINE_REVIEW_GROUP_NAME },
    })
    expect(calls.find(call => call.action === 'CreateAssetGroup')?.body).toMatchObject({ GroupType: 'AIGC', Name: VOLCENGINE_REVIEW_GROUP_NAME, ProjectName: 'default' })
    calls.length = 0
    await driver.setup({ config, secret, state: undefined })
    expect(calls.map(call => call.action)).toEqual(['ListAssetGroups', 'ListAssetGroups'])
    expect(calls[0]!.url).toBe('https://ark.cn-beijing.volcengineapi.com/?Action=ListAssetGroups&Version=2024-01-01')
  })

  test('setup reports the reason it cannot work: bad keys, missing rights, a group that does not exist', async () => {
    const reject = (answers: Parameters<typeof upstream>[0], groupId?: string) =>
      upstream(answers).driver.setup({ config: { ...config, ...(groupId ? { groupId } : {}) }, secret, state: undefined }).catch((error: ReviewError) => error.code)
    expect(await reject({ ListAssetGroups: () => fail(401, 'SignatureDoesNotMatch') })).toBe('auth_failed')
    expect(await reject({ ListAssetGroups: () => fail(403, 'AccessDenied') })).toBe('permission_denied')
    expect(await reject({ ListAssetGroups: () => ok({ Items: [] }), GetAssetGroup: () => fail(404, 'ResourceNotFound') }, 'group-gone')).toBe('space_unavailable')
    expect(await reject({ ListAssetGroups: () => ok({ Items: [] }), CreateAssetGroup: () => fail(400, 'InvalidParameter') })).toBe('space_unavailable')
    expect(await reject({ ListAssetGroups: () => fail(500, 'InternalError') })).toBe('transient')
  })

  test('registers an image under its client reference, finds it again, and reports Active as an asset reference', async () => {
    const { calls, driver } = upstream({
      CreateAsset: () => ok({ Id: 'asset-1' }),
      ListAssets: () => ok({ Items: [{ Id: 'asset-1', Name: 'mina:review_1' }, { Id: 'asset-2', Name: 'mina:other' }] }),
      GetAsset: body => ok({ Id: body.Id, Status: body.Id === 'asset-1' ? 'Active' : body.Id === 'asset-2' ? 'Failed' : 'Processing' }),
      DeleteAsset: () => fail(404, 'AssetNotFound'),
    })
    expect(await driver.submit(ready, { sourceUrl: 'https://signed.example/a.png', kind: 'image', clientRef: 'mina:review_1' })).toBe('asset-1')
    expect(calls[0]!.body).toEqual({ GroupId: 'group-1', URL: 'https://signed.example/a.png', AssetType: 'Image', Name: 'mina:review_1', ProjectName: 'default' })
    expect(await driver.find(ready, 'mina:review_1')).toBe('asset-1')
    expect(await driver.find(ready, 'mina:absent')).toBeUndefined()
    expect(await driver.inspect(ready, 'asset-1')).toEqual({ state: 'ready', ref: 'asset://asset-1' })
    expect(await driver.inspect(ready, 'asset-2')).toEqual({ state: 'rejected' })
    expect(await driver.inspect(ready, 'asset-3')).toEqual({ state: 'processing' })
    // Already gone counts as removed.
    await driver.remove(ready, 'asset-1')
  })

  test('finds its own asset with the filter ListAssets requires, comparing the exact name across pages of fuzzy matches', async () => {
    const pages: Record<string, { Items: Array<{ Id: string; Name: string }>; NextToken?: string }> = {
      first: { Items: [{ Id: 'asset-9', Name: 'mina:media_review_1x' }], NextToken: 'page-2' },
      'page-2': { Items: [{ Id: 'asset-1', Name: 'mina:media_review_1' }] },
    }
    const { calls, driver } = upstream({ ListAssets: body => ok(pages[String(body.NextToken ?? 'first')]) })
    expect(await driver.find(ready, 'mina:media_review_1')).toBe('asset-1')
    expect(calls.map(call => call.body)).toEqual([
      { Filter: { GroupIds: ['group-1'], GroupType: 'AIGC', Name: 'mina:media_review_1' }, ProjectName: 'default', MaxResults: 50 },
      { Filter: { GroupIds: ['group-1'], GroupType: 'AIGC', Name: 'mina:media_review_1' }, ProjectName: 'default', MaxResults: 50, NextToken: 'page-2' },
    ])
  })

  test('a malformed request is about the request, never the space; a missing project or group still is', () => {
    const answer = (status: number, code: string) => classifyVolcengineReviewError(new ArkOpenApiError('ListAssets', status, code, code))
    expect(answer(400, 'MissingParameter.Filter.GroupType')).toBe('rejected')
    expect(answer(400, 'InvalidParameter.Filter.GroupIds')).toBe('rejected')
    expect(answer(404, 'NotFound.Project')).toBe('space_unavailable')
    expect(answer(400, 'InvalidParameter.GroupId')).toBe('space_unavailable')
    expect(answer(429, 'AccountFlowLimitExceeded')).toBe('transient')
    expect(answer(403, 'AccessDenied')).toBe('permission_denied')
  })

  test('a failed call carries what the upstream answered, and flags a request to slow down', async () => {
    const { driver } = upstream({
      CreateAsset: () => Response.json({ ResponseMetadata: { RequestId: 'req-42', Error: { Code: 'AccountFlowLimitExceeded', Message: 'beyond the flow control limit' } } }, { status: 429 }),
      GetAsset: () => Response.json({ ResponseMetadata: { RequestId: 'req-43', Error: { Code: 'AccessDenied', Message: 'not authorized' } } }, { status: 403 }),
    })
    const throttled = await driver.submit(ready, { sourceUrl: 'https://signed.example/a.png', kind: 'image', clientRef: 'mina:r' }).catch((error: ReviewError) => error)
    expect(throttled).toMatchObject({ code: 'transient', upstream: { action: 'CreateAsset', httpStatus: 429, upstreamCode: 'AccountFlowLimitExceeded', requestId: 'req-42', throttled: true } })
    const denied = await driver.inspect(ready, 'asset-1').catch((error: ReviewError) => error)
    expect(denied).toMatchObject({ code: 'permission_denied', message: 'not authorized', upstream: { action: 'GetAsset', httpStatus: 403, upstreamCode: 'AccessDenied', requestId: 'req-43' } })
    expect((denied as ReviewError).upstream?.throttled).toBeUndefined()
  })

  test('the published image limits rule a file out before upload, and what is not known is left to the upstream', () => {
    expect(volcengineImageRefusal({ kind: 'image', mimeType: 'image/png', byteSize: 1_000, width: 1024, height: 1536 })).toBeUndefined()
    expect(volcengineImageRefusal({ kind: 'image', width: 256, height: 640 })).toEqual({ reason: 'dimensions', params: { width: 256, height: 640, min: 300, max: 6000 } })
    expect(volcengineImageRefusal({ kind: 'image', width: 6001, height: 4000 })?.reason).toBe('dimensions')
    expect(volcengineImageRefusal({ kind: 'image', width: 3000, height: 1000 })).toMatchObject({ reason: 'aspect_ratio', params: { ratio: 3 } })
    expect(volcengineImageRefusal({ kind: 'image', width: 400, height: 1000 })?.reason).toBe('aspect_ratio')
    expect(volcengineImageRefusal({ kind: 'image', byteSize: 30 * 1024 * 1024 })).toEqual({ reason: 'file_size', params: { sizeMb: 30, maxMb: 30 } })
    expect(volcengineImageRefusal({ kind: 'image', mimeType: 'image/bmp' })).toEqual({ reason: 'format', params: { format: 'bmp' } })
    expect(volcengineImageRefusal({ kind: 'image', mimeType: 'image/heic', width: 3024, height: 4032 })).toBeUndefined()
    expect(volcengineImageRefusal({ kind: 'image' })).toBeUndefined()
    expect(volcengineImageRefusal({ kind: 'video', width: 10, height: 10 })).toBeUndefined()
  })

  test('reviews only the images Seedance 2.x takes as frames or references', () => {
    const { driver } = upstream({})
    expect(driver.supports('doubao-seedance-2-0-260128')).toBe(true)
    expect(driver.supports('doubao-seedance-1-5-pro-251215')).toBe(false)
    expect(driver.reviews('doubao-seedance-2-0-260128', { kind: 'image', role: 'reference_image' })).toBe(true)
    expect(driver.reviews('doubao-seedance-2-0-260128', { kind: 'image', role: 'first_frame' })).toBe(true)
    expect(driver.reviews('doubao-seedance-2-0-260128', { kind: 'audio', role: 'reference_audio' })).toBe(false)
    expect(driver.reviews('doubao-seedream-5-0-260128', { kind: 'image', role: 'reference_image' })).toBe(false)
  })
})

describe('Volcengine OpenAPI signing', () => {
  const input = {
    accessKeyId: 'AKLTexample', secretAccessKey: 'secret', region: 'cn-beijing', service: 'ark', host: 'ark.cn-beijing.volcengineapi.com',
    method: 'POST', path: '/', query: { Version: '2024-01-01', Action: 'GetAsset' }, body: '{"Id":"asset-1"}', now: new Date('2026-10-11T08:09:10.123Z'),
  }

  test('signs the date, the content hash and the scope the way the OpenAPI expects', () => {
    const headers = signVolcengineRequest(input)
    expect(headers['X-Date']).toBe('20261011T080910Z')
    expect(headers['X-Content-Sha256']).toHaveLength(64)
    expect(headers.Authorization).toMatch(
      /^HMAC-SHA256 Credential=AKLTexample\/20261011\/cn-beijing\/ark\/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=[0-9a-f]{64}$/,
    )
  })

  test('the signature covers the body and is stable for the same request', () => {
    const signature = (overrides: Partial<typeof input>) => signVolcengineRequest({ ...input, ...overrides }).Authorization!.split('Signature=')[1]
    expect(signature({})).toBe(signature({ query: { Action: 'GetAsset', Version: '2024-01-01' } }))
    expect(signature({ body: '{"Id":"asset-2"}' })).not.toBe(signature({}))
    expect(signature({ secretAccessKey: 'other' })).not.toBe(signature({}))
  })
})

describe('Ark call pacing', () => {
  test('spaces one key\'s calls of one action under its limit, and lets other keys and actions through', async () => {
    let now = 1_000
    const waits: number[] = []
    const pacer = new ArkCallPacer(() => now, async ms => { waits.push(ms) })
    for (let index = 0; index < 3; index += 1) await pacer.wait('AK1', 'ListAssets')
    await pacer.wait('AK2', 'ListAssets')
    await pacer.wait('AK1', 'GetAsset')
    const spacing = 1000 / ARK_ASSET_CALLS_PER_SECOND.ListAssets
    expect(waits).toEqual([spacing, spacing * 2])
    now += 5_000
    await pacer.wait('AK1', 'ListAssets')
    expect(waits).toHaveLength(2)
  })

  test('stays below the published account limits', () => {
    const published = { ListAssetGroups: 10, GetAssetGroup: 10, CreateAssetGroup: 10, ListAssets: 10, GetAsset: 100, DeleteAsset: 10 } as const
    for (const [action, limit] of Object.entries(published)) expect(ARK_ASSET_CALLS_PER_SECOND[action as keyof typeof published]).toBeLessThan(limit)
  })
})
