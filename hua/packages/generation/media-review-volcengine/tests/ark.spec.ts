import { z } from 'zod'
import { afterEach, expect, it, vi } from 'vitest'
import { newConnectionId } from '@hua/ids'
import type { ReviewOperation } from '@hua/media-review'
import { VOLCENGINE_ARK_OFFICIAL_BASE_URL, VOLCENGINE_SEEDANCE_2_0_KEY, VOLCENGINE_SEEDANCE_1_5_PRO_KEY } from '@hua/provider-callers'
import { adapter, relayAdapters } from '../src/index.ts'
import { signVolcengineRequest } from '../src/signer.ts'

const signed = 'https://private.invalid/file?signature=confidential'
const ok = (Result: object) => Response.json({ ResponseMetadata: { RequestId: 'request' }, Result })
const fail = (status: number, Code: string) => Response.json({ ResponseMetadata: { Error: { Code, Message: signed } } }, { status })
const upload = { source: 'url', name: 'hua-123', url: signed, kind: 'image', mime: 'image/png', bytes: 100 } as const

function mock(handler: (action: string, body: Record<string, unknown>) => Response) {
  const connection = { id: newConnectionId(), vendor: 'volcengine', upstream: 'official', format: 'volcengine-ark', baseUrl: VOLCENGINE_ARK_OFFICIAL_BASE_URL }
  const settings = { accessKeyId: 'AK' + connection.id, secretAccessKey: 'secret-example', projectName: 'default', region: 'cn-beijing', groupId: 'auto' }
  const calls: Array<{ action: string; body: Record<string, unknown>; headers: Headers; url: string }> = []
  const ctx: ReviewOperation = {
    settings, connection, signal: new AbortController().signal, space: 'cn-beijing/default/group-1',
    transport: { async request(input, init) {
      const request = new Request(input, init)
      const action = new URL(request.url).searchParams.get('Action') ?? ''
      const body = z.record(z.string(), z.unknown()).parse(await request.json())
      calls.push({ action, body, headers: request.headers, url: request.url })
      return handler(action, body)
    } },
  }
  return { ctx, calls, settings, connection }
}

afterEach(() => { vi.useRealTimers() })

it('serializes concurrent setup, filters fuzzy names and creates one project AIGC group', async () => {
  const Items = [{ Name: 'hua-assets-old', Id: 'other' }]
  const { ctx, calls, connection } = mock(action => {
    if (action === 'ListAssetGroups') return ok({ Items })
    Items.push({ Id: 'group-1', Name: 'hua-assets' })
    return ok({ Id: 'group-1' })
  })
  expect(adapter.appliesTo(connection)).toBe(true)
  expect(adapter.appliesTo({ ...connection, baseUrl: 'https://ark.cn-beijing.volces.com.example.org' })).toBe(false)
  expect(adapter.appliesTo({ ...connection, vendor: 'proxy' })).toBe(false)
  expect(adapter.supports).toContain(VOLCENGINE_SEEDANCE_2_0_KEY)
  expect(adapter.supports).not.toContain(VOLCENGINE_SEEDANCE_1_5_PRO_KEY)
  expect(adapter.reviews).toEqual(['image'])
  await expect(Promise.all([adapter.setup(ctx), adapter.setup(ctx)])).resolves.toEqual([ctx.space, ctx.space])
  expect(calls[0]).toMatchObject({
    url: 'https://ark.cn-beijing.volcengineapi.com/?Action=ListAssetGroups&Version=2024-01-01',
    body: { Filter: { GroupType: 'AIGC' }, ProjectName: 'default', PageSize: 1, PageNumber: 1 },
  })
  expect(calls.filter(call => call.action === 'CreateAssetGroup')).toMatchObject([{ body: { Name: 'hua-assets', GroupType: 'AIGC' } }])
})

it('checks the requested group and never guesses between duplicate group names', async () => {
  const { ctx, settings } = mock(action => action === 'GetAssetGroup' ? ok({ Id: 'group-1', GroupType: 'LivenessFace' })
    : ok({ Items: ['one', 'two'].map(Id => ({ Id, Name: 'hua-assets' })) }))
  await expect(adapter.setup(ctx)).rejects.toMatchObject({ failure: 'space_unavailable' })
  settings.groupId = 'group-1'
  await expect(adapter.setup(ctx)).rejects.toMatchObject({ failure: 'space_unavailable' })
  settings.region = 'cn-beijing.malicious'
  await expect(adapter.setup(ctx)).rejects.toMatchObject({ failure: 'auth_failed' })
})

it('registers a URL, recovers by exact name on the next page, inspects and removes idempotently', async () => {
  const { ctx, calls } = mock((action, body) => {
    switch (action) {
      case 'CreateAsset': return ok({ Id: 'asset-1' })
      case 'ListAssets': return body.NextToken === 'more' ? ok({ Items: [{ Name: upload.name, Id: 'asset-1' }] })
        : ok({ Items: [{ Name: upload.name + '-other', Id: 'other' }], NextToken: 'more' })
      case 'GetAsset': return ok({ Status: 'Active' })
      default: return fail(404, 'AssetNotFound')
    }
  })
  await expect(adapter.submit(ctx, upload)).resolves.toBe('asset-1')
  expect(calls[0]?.body).toEqual({ GroupId: 'group-1', URL: signed, Name: upload.name, ProjectName: 'default', AssetType: 'Image' })
  await expect(adapter.find(ctx, upload.name)).resolves.toBe('asset-1')
  expect(calls[1]?.body).toMatchObject({ Filter: { Name: upload.name, GroupIds: ['group-1'], GroupType: 'AIGC' }, MaxResults: 50 })
  await expect(adapter.inspect(ctx, 'asset-1')).resolves.toEqual({ state: 'ready', ref: 'asset://asset-1' })
  await expect(adapter.remove?.(ctx, 'asset-1')).resolves.toBeUndefined()
})

it.each([
  [401, 'SignatureDoesNotMatch', 'auth_failed'], [403, 'AccessDenied', 'permission_denied'],
  [400, 'InvalidParameter.Filter.GroupType', 'rejected'], [400, 'MissingParameter.GroupId', 'rejected'],
  [404, 'ProjectNotFound', 'space_unavailable'], [400, 'DownloadFailed', 'source_unreachable'],
  [429, 'Throttling', 'transient'], [500, 'Internal', 'transient'],
] as const)('classifies HTTP %s %s without returning upstream text', async (status, code, failure) => {
  const { ctx, settings } = mock(() => fail(status, code))
  const error: unknown = await adapter.submit(ctx, upload).catch((e: unknown) => e)
  expect(error).toMatchObject({ failure, throttled: status === 429 })
  for (const sensitive of [signed, settings.accessKeyId, settings.secretAccessKey]) expect(String(error) + JSON.stringify(error)).not.toContain(sensitive)
})

it.each([
  [{ FailureReason: 'DownloadFailed', Message: signed }, 'source_unreachable'],
  [{ FailureReason: '  ', FailedReason: 'AccessDenied' }, 'permission_denied'],
  [{ Message: 'This URL was rejected by the project.' }, 'rejected'],
  [{ FailedReason: '该项目不允许下载URL' }, 'rejected'],
  [{ Message: 'ContentRejected' }, 'rejected'],
  [{ FailureReason: null, Message: ' ' }, 'unspecified'],
  [{ FailedReason: { private: signed } }, 'unspecified'],
  [{}, 'unspecified'],
] as const)('returns only a category when GetAsset reports Failed with %j', async (fields, failure) => {
  const { ctx } = mock(() => ok({ Status: 'Failed', ...fields }))
  await expect(adapter.inspect(ctx, 'asset-1')).resolves.toEqual({ state: 'rejected', failure })
})

it('does not interpret malformed or ambiguous search results as absence', async () => {
  for (const body of [{}, { Items: [{ Name: 'n', Id: 'a' }, { Name: 'n', Id: 'b' }] }]) {
    await expect(adapter.find(mock(() => ok(body)).ctx, 'n')).rejects.toThrow()
  }
  const { ctx } = mock(() => { throw new Error(signed) })
  await expect(adapter.inspect(ctx, 'asset-1')).rejects.toMatchObject({ failure: 'transient' })
})

it('spaces concurrent calls by key and action and includes the payload in the signature', async () => {
  vi.useFakeTimers({ now: new Date('2026-10-11T08:09:10.123Z') })
  const { ctx, calls } = mock(() => ok({ Status: 'Processing' }))
  const pending = Promise.all(['a', 'b'].map(id => adapter.inspect(ctx, id)))
  await vi.advanceTimersByTimeAsync(19)
  expect(calls).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1)
  await expect(pending).resolves.toEqual([{ state: 'processing' }, { state: 'processing' }])
  expect(calls[0]?.headers.get('X-Date')).toBe('20261011T080910Z')
  expect(calls[0]?.headers.get('Authorization')).toMatch(/\/20261011\/cn-beijing\/ark\/request, SignedHeaders=content-type;host;x-content-sha256;x-date, Signature=[a-f0-9]{64}$/)
  const input = {
    accessKeyId: 'example', secretAccessKey: 'secret', region: 'cn-beijing', service: 'ark', host: 'ark.cn-beijing.volcengineapi.com',
    method: 'POST', path: '/', query: { Action: 'GetAsset', Version: '2024-01-01' }, body: '{"Id":"a"}',
  }
  expect(signVolcengineRequest(input).Authorization).not.toBe(signVolcengineRequest({ ...input, body: '{"Id":"b"}' }).Authorization)
})

it.each(relayAdapters)('uses $credential authentication for the entire relay review lifecycle', async relay => {
  const { ctx, calls, connection } = mock(action => {
    switch (action) {
      case 'ListAssetGroups': return ok({ Items: [{ Id: 'group-1', Name: 'hua-assets' }] })
      case 'CreateAsset': return ok({ Id: 'asset-1' })
      case 'ListAssets': return ok({ Items: [{ Id: 'asset-1', Name: upload.name }] })
      case 'GetAsset': return ok({ Id: 'asset-1', GroupId: 'group-1', Status: 'Active' })
      default: return ok({})
    }
  })
  const own = relay.credential === 'own'
  const baseUrl = 'https://proxy.example.org/api/'
  const service = { ...connection, baseUrl }
  expect(adapter.appliesTo(service)).toBe(false)
  expect(relay.appliesTo(connection)).toBe(false)
  expect(relay.appliesTo(service)).toBe(true)
  expect(relay.appliesTo({ ...service, format: 'other' })).toBe(false)
  expect(relay.settings.filter(field => field.type === 'secret').map(field => field.key)).toEqual(own ? ['reviewSecret'] : [])
  const settings = { projectName: 'default', groupId: 'auto', reviewPath: '/custom', ...(own && { reviewSecret: 'review-token' }) }
  const input = { ...ctx, connection: service, settings }
  const space = await relay.setup(input)
  expect(space).not.toContain('review-token')
  expect(space).not.toBe(ctx.space)
  const operation = { ...input, space }
  expect(await relay.submit(operation, upload)).toBe('asset-1')
  expect(await relay.find(operation, upload.name)).toBe('asset-1')
  expect(await relay.inspect(operation, 'asset-1')).toEqual({ state: 'ready', ref: 'asset://asset-1' })
  await relay.remove?.(operation, 'asset-1')
  expect(calls.map(item => item.action)).toEqual(['ListAssetGroups', 'ListAssetGroups', 'CreateAsset', 'ListAssets', 'GetAsset', 'DeleteAsset'])
  for (const { action, url, headers, body } of calls) {
    expect(url).toBe(baseUrl + 'custom?Action=' + action + '&Version=2024-01-01')
    expect(headers.get('authorization')).toBe(own ? 'Bearer review-token' : null)
    expect(body.ProjectName).toBe('default')
    expect(JSON.stringify(body)).not.toContain('review-token')
  }
  for (const patch of [
    { settings: { ...settings, reviewPath: '/other' } },
    { connection: { ...service, baseUrl: 'https://another.example.org/api/' } },
  ]) await expect(relay.submit({ ...operation, ...patch }, upload)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(calls).toHaveLength(6)
})

it('rejects malformed relay paths, bad keys and ambiguous group names before submission', async () => {
  const { ctx, calls } = mock(() => fail(401, 'Unauthorized'))
  const settings = { reviewSecret: 'standalone', reviewPath: '/', projectName: 'default', groupId: 'auto' }
  const input = { ...ctx, connection: { ...ctx.connection, baseUrl: 'https://relay.example.org' }, settings }
  const relay = relayAdapters[1]
  for (const patch of [{ reviewPath: '//other.test' }, { reviewPath: '/standalone' }, { reviewSecret: 'bad key' }]) {
    await expect(relay.setup({ ...input, settings: { ...settings, ...patch } })).rejects.toThrow()
  }
  expect(calls).toHaveLength(0)
  await expect(relay.setup(input)).rejects.toMatchObject({ failure: 'auth_failed' })
  expect(calls[0]?.url).toBe('https://relay.example.org/?Action=ListAssetGroups&Version=2024-01-01')
  const duplicate = mock(() => ok({ Items: ['a', 'b'].map(Id => ({ Id, Name: 'hua-assets' })) }))
  await expect(relay.setup({ ...input, transport: duplicate.ctx.transport })).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(duplicate.calls.map(item => item.action)).toEqual(['ListAssetGroups', 'ListAssetGroups'])
})
