/** Gateway dispatch to the mounted SQLite story asset service. */
import TypertGateway from '@deepseek-ai/dsh-api-gateway'
import RemoteAccess from '@deepseek-ai/dsh-api-remote-access'
import { Peer } from '@deepseek-ai/dsh-client-connection'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import { TaskInitiatorSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { install } from './host.ts'

it('shares scoped CRUD, variant edits and media references between the Gateway and Host', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx, plugin } = await install(database)
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccess)
  await ctx.plugin(TypertGateway)
  const peer = new Peer(ctx, { principal: { kind: 'owner' } })
  const invoke = (method: string, args: Record<string, unknown>) =>
    ctx.typertGateway.invoke({ namespace: 'storyAssets', method, args, peer })
  const scope = { kind: 'project', id: newProjectId() } as const
  const canvas = { kind: 'canvas', id: newCanvasId() } as const
  const input = { type: 'character', name: 'Li', variants: [{ stateKey: 'wet', title: '雨天' }] }
  await expect(invoke('upsert', { scope, input, origin: { author: 'agent' } })).rejects.toMatchObject({
    code: 'gateway/arguments-invalid',
  })
  expect(ctx.storyAssets.list(scope)).toEqual([])
  const created = await invoke('upsert', { scope, input })
  const [asset] = ctx.storyAssets.list(scope)
  if (!asset) throw new Error('Missing saved character')
  expect(created).toEqual(asset)
  expect(asset.origin).toEqual({ author: 'person' })
  const { id, refKey } = asset
  await expect(invoke('list', { scope })).resolves.toEqual([asset])
  await expect(invoke('list', { scope: canvas })).resolves.toEqual([])
  await expect(invoke('upsert', { scope: canvas, input: { ...input, id } }))
    .rejects.toMatchObject({ code: 'HUA_ASSET_NOT_FOUND' })
  await expect(invoke('upsert', { scope, input: { ...input, id } }))
    .resolves.toMatchObject({ id, refKey, name: 'Li' })
  await expect(invoke('upsert', { scope, input: { type: 'character', name: 'li', createOnly: true } }))
    .rejects.toMatchObject({ code: 'HUA_ASSET_CONFLICT' })
  await expect(invoke('upsert', { scope, input: { ...input, id, name: 'Lin' } }))
    .resolves.toMatchObject({ id, refKey, name: 'Lin' })
  const variant = ctx.storyAssets.get(id).variants.find(item => item.stateKey === 'wet')
  if (!variant) throw new Error('Missing wet variant')
  const mediaId = newMediaObjectId()
  const added = await invoke('addImage', { variantId: variant.id, input: { mediaId } })
  const [image] = ctx.storyAssets.get(id).images
  if (!image) throw new Error('Missing bound image')
  expect(added).toEqual(image)
  await expect(invoke('updateImage', { id: image.id, input: { caption: '侧面' } }))
    .resolves.toMatchObject({ ...image, caption: '侧面' })
  await expect(invoke('get', { id })).resolves.toEqual(ctx.storyAssets.get(id))
  const { text, refs } = ctx.storyAssets.manifest(scope)
  await expect(invoke('manifest', { scope })).resolves.toEqual({ text, refs: Object.fromEntries(refs) })
  const ref = '@' + image.refKey
  await expect(invoke('resolveRef', { scope, ref })).resolves.toEqual(refs.get(image.refKey))
  await invoke('removeImage', { imageId: image.id })
  await expect(invoke('resolveRef', { scope, ref })).resolves.toBeNull()
  await invoke('deleteVariant', { id: variant.id })
  expect(ctx.storyAssets.get(id).variants).toHaveLength(1)
  await invoke('delete', { id })
  await expect(invoke('get', { id })).rejects.toMatchObject({ code: 'HUA_ASSET_NOT_FOUND' })
  await expect(invoke('list', { scope })).resolves.toEqual([])
  await expect(invoke('reservedRefs', { scope })).resolves.toEqual(expect.arrayContaining([refKey]))
  await expect(invoke('reservedRefs', { scope: canvas })).resolves.toEqual([])
  await plugin.dispose()
  await expect(invoke('list', { scope })).rejects.toMatchObject({ code: 'gateway/invocation-unavailable' })
})

it.each([
  { kind: 'canvas', id: newCanvasId() } as const,
  { kind: 'project', id: newProjectId() } as const,
])('keeps healthy stories beside a corrupt record in a $kind library', async scope => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx } = await install(database)
  const remote = ctx.storyAssetsRemote
  const good = remote.upsert(scope, { type: 'scene', name: 'Harbor' })
  const bad = remote.upsert(scope, { type: 'scene', name: 'Pier' })
  database.transaction(db => db.run('UPDATE story_assets SET videos_json=? WHERE id=?', ['[{}]', bad.id]))
  expect(remote.listForLibrary(scope)).toEqual({ items: [good], incomplete: true })
  expect(() => remote.list(scope)).toThrow()
})

it('streams Host story asset changes over storyAssets.watch and closes on abort or dispose', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { ctx, plugin } = await install(database)
  const scope = { kind: 'canvas', id: newCanvasId() } as const
  const controller = new AbortController()
  const iterator = ctx.storyAssetsRemote.watch(controller.signal)[Symbol.asyncIterator]()

  const nextUpsert = iterator.next()
  const agentOrigin = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'sess-1', callId: 'call-1' })
  const created = ctx.storyAssets.upsert(scope, { type: 'character', name: 'Nora' }, agentOrigin)
  expect(await nextUpsert).toEqual({
    done: false,
    value: { kind: 'upsert', scope, assetId: created.id },
  })

  const nextDelete = iterator.next()
  ctx.storyAssets.delete(created.id)
  expect(await nextDelete).toEqual({
    done: false,
    value: { kind: 'delete', scope, assetId: created.id },
  })

  controller.abort()
  expect(await iterator.next()).toEqual({ done: true, value: undefined })

  const secondController = new AbortController()
  const secondIterator = ctx.storyAssetsRemote.watch(secondController.signal)[Symbol.asyncIterator]()
  const pendingAfterDispose = secondIterator.next()
  await plugin.dispose()
  expect(await pendingAfterDispose).toEqual({ done: true, value: undefined })
})
