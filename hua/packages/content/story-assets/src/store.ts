/** SQLite story assets and transactional media references. */
import type { StylePromptProfile } from '@hua/style-profiles'
import { imageGroups, imageRequest, outdated, placement, resultPolicySchema } from './image-policy.ts'
import { editVoices, replacePrimary } from './voices.ts'
import { assetKey, variantRefs } from './names.ts'
import type { HuaDb, SqliteSession } from '@hua/db'
import { MediaError, type MediaStore, type MediaOwnerRef } from '@hua/media-store'
import { NodeIdSchema, AssetVariantIdSchema, AssetVideosSchema, type AssetVideo, AssetVoicesSchema, TaskInitiatorSchema, type TaskInitiator } from '@hua/contracts'
import { type CanvasId, type MediaObjectId, type ProjectId } from '@hua/ids'
import {
  AssetError, newAssetId, newAssetImageId, newVariantId,
  type AssetDetail, type AssetId, type AssetImage, type AssetImageId,
  type AssetInput, type AssetManifest, type AssetScope, type AssetType, type AssetVariant,
  type AssetView, type ManifestOptions, type ResolveImageOptions, type ResolvedRef, type StoryAssets, type StoryAssetsChange, type VariantId,
  type UpdateImageInput, type VariantInput,
} from './contract.ts'
import { buildAssetManifest } from './manifest.ts'
import { selectAssetImage } from './image-selection.ts'
import type { StoryAssetOwnerKind } from './scope.ts'

type Row = Record<string, string | number | null>
const prefixes: Record<AssetType, string> = { character: 'char', scene: 'scene', prop: 'prop' }

function normalizeName(value: string): string {
  return value.normalize('NFKC').trim()
}

function nameKey(value: string): string {
  return normalizeName(value).toLocaleLowerCase('und')
}

function slug(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
}

function scopeFields(scope: AssetScope) {
  return { scope_kind: scope.kind, scope_id: scope.id }
}

function fromScope(row: Row): AssetScope {
  return row.scope_kind === 'canvas'
    ? { kind: 'canvas', id: row.scope_id as CanvasId }
    : { kind: 'project', id: row.scope_id as ProjectId }
}

function rows<T>(session: SqliteSession, sql: string, parameters: readonly (string | number | null)[] = []): T[] {
  return session.all(sql, parameters) as T[]
}

function row(session: SqliteSession, sql: string, parameters: readonly (string | number | null)[] = []): Row | undefined {
  return session.get(sql, parameters) as Row | undefined
}

function allocate(prefix: string, value: string, taken: Set<string>): string {
  const base = `${prefix}_${slug(value) || '1'}`
  let result = base
  for (let suffix = 2; taken.has(result); suffix += 1) result = `${base}-${suffix}`
  taken.add(result)
  return result
}

function readVideos(record: Row): readonly AssetVideo[] {
  try {
    return AssetVideosSchema.parse(JSON.parse(record.videos_json as string))
  } catch (cause) {
    throw new AssetError('HUA_ASSET_STORAGE_FAILED', { cause })
  }
}

function readAsset(session: SqliteSession, record: Row, videos = readVideos(record)) {
  const id = record.id
  if (typeof id !== 'string') throw new AssetError('HUA_ASSET_STORAGE_FAILED')
  const variants = rows<Row>(session,
    'SELECT * FROM story_asset_variants WHERE asset_id=? AND deleted_at IS NULL ORDER BY created_at,rowid', [id])
    .map(readVariant)
  const base = variants.find(item => item.stateKey === 'base')
  if (!base) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
  let origin: TaskInitiator
  try {
    origin = TaskInitiatorSchema.parse(JSON.parse(record.origin_json as string))
  } catch (error) {
    throw new AssetError('HUA_ASSET_STORAGE_FAILED', { cause: error })
  }
  return {
    id: record.id as AssetId,
    scope: fromScope(record),
    type: record.asset_type as AssetType,
    refKey: record.ref_key as string,
    name: record.name as string,
    description: record.description as string | null,
    videoCount: videos.length,
    voiceMediaId: record.voice_media_id as MediaObjectId | null,
    defaultVariantId: base.id,
    variants,
    origin,
  }
}

function readVariant(row: Row): AssetVariant {
  return {
    id: row.id as VariantId,
    assetId: row.asset_id as AssetId,
    ...(Number(row.selection_version) > 0 && { selectionVersion: Number(row.selection_version) }),
    stateKey: row.state_key as string,
    title: row.title as string,
    refKey: row.ref_key as string,
    ...(typeof row.inherits_from_variant_id === 'string'
      ? { inheritsFromVariantId: row.inherits_from_variant_id as VariantId }
      : {}),
  }
}

function readImage(row: Row): AssetImage {
  return {
    id: row.id as AssetImageId,
    assetId: row.asset_id as AssetId,
    variantId: row.variant_id as VariantId,
    mediaId: row.media_id as MediaObjectId,
    refKey: row.ref_key as string,
    caption: row.caption as string | null,
    isPrimary: row.is_primary === 1,
    ...((row.candidate_reason === 'candidate' || row.candidate_reason === 'selection_changed')
      && { candidateReason: row.candidate_reason }),
  }
}

function owner(kind: StoryAssetOwnerKind, id: string, role: string): MediaOwnerRef {
  return { kind, id, role }
}

function liveAsset(session: SqliteSession, id: AssetId): Row {
  const found = row(session, 'SELECT * FROM story_assets WHERE id=? AND deleted_at IS NULL', [id])
  if (!found) throw new AssetError('HUA_ASSET_NOT_FOUND')
  return found
}

function liveVariant(session: SqliteSession, id: VariantId): Row {
  const found = row(session, 'SELECT * FROM story_asset_variants WHERE id=? AND deleted_at IS NULL', [id])
  if (!found) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
  return found
}

function readVoices(record: Row) {
  try {
    const rest = AssetVoicesSchema.parse(JSON.parse(record.other_voices_json as string))
    if (!record.voice_media_id && rest.length) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
    return AssetVoicesSchema.parse(record.voice_media_id ? [record.voice_media_id, ...rest] : rest)
  } catch (cause) {
    throw new AssetError('HUA_ASSET_STORAGE_FAILED', { cause })
  }
}

function assetDetail(session: SqliteSession, assetRow: Row, styleFor?: (scope: AssetScope) => StylePromptProfile | undefined): AssetDetail {
  const videos = readVideos(assetRow)
  const asset = readAsset(session, assetRow, videos)
  let style: StylePromptProfile | undefined | null
  const images = rows<Row>(session,
    'SELECT * FROM story_asset_images WHERE asset_id=? AND deleted_at IS NULL ORDER BY created_at,rowid', [asset.id])
    .map(record => {
      const image = readImage(record)
      if (!styleFor || typeof record.description_revision !== 'string' || typeof record.style_revision !== 'string') return image
      const variant = asset.variants.find(item => item.id === image.variantId)
      if (!variant) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
      if (style === undefined) style = styleFor(asset.scope) ?? null
      return outdated(image, imageRequest(asset, variant, style ?? undefined, 'primary'), record.description_revision, record.style_revision)
    })
  return { ...asset, variantRefs: variantRefs(asset.variants), videos, voices: readVoices(assetRow), ...imageGroups(images) }
}

function scopedAssetRows(session: SqliteSession, scope: AssetScope, type?: AssetType): Row[] {
  return rows<Row>(session,
    'SELECT * FROM story_assets WHERE scope_kind=? AND scope_id=? AND deleted_at IS NULL'
      + (type ? ' AND asset_type=?' : '') + ' ORDER BY created_at,rowid',
    type ? [scope.kind, scope.id, type] : [scope.kind, scope.id])
}

function liveRefs(session: SqliteSession, scope: AssetScope): Set<string> {
  return new Set(rows<{ ref_key: string }>(session,
    'SELECT ref_key FROM story_assets WHERE scope_kind=? AND scope_id=? UNION ALL '
      + 'SELECT ref_key FROM story_asset_variants WHERE scope_kind=? AND scope_id=? UNION ALL '
      + 'SELECT ref_key FROM story_asset_images WHERE scope_kind=? AND scope_id=?',
    [scope.kind, scope.id, scope.kind, scope.id, scope.kind, scope.id]).map(value => value.ref_key))
}

function requireKey(prefix: string, value: string): void {
  if (!new RegExp(`^${prefix}_[a-z0-9]+(?:-[a-z0-9]+)*$`).test(value)) {
    throw new AssetError('HUA_ASSET_INVALID_INPUT')
  }
}

function mergeVariants(
  session: SqliteSession, scope: AssetScope, asset: AssetView, current: readonly AssetVariant[], inputs: readonly VariantInput[],
): AssetVariant[] {
  const result = new Map(current.map(item => [item.stateKey, item]))
  if (!result.has('base')) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
  const seen = new Set<string>()
  const taken = liveRefs(session, scope)
  for (const input of inputs) {
    const stateKey = input.stateKey.normalize('NFKC').trim()
    const title = input.title.normalize('NFKC').trim()
    if (!stateKey || stateKey === 'base' || !title || seen.has(stateKey)) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    seen.add(stateKey)
    const previous = result.get(stateKey)
    const parentId = input.inheritsFromVariantId
    if (parentId !== undefined) {
      if (!current.some(item => item.id === parentId)) throw new AssetError('HUA_ASSET_VARIANT_NOT_FOUND')
      if (previous && previous.inheritsFromVariantId !== parentId) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    }
    if (previous) {
      session.writeSyncable('story_asset_variants', { id: previous.id, title })
      result.set(stateKey, { ...previous, title })
      continue
    }
    const variant: AssetVariant = {
      id: newVariantId(), assetId: asset.id, stateKey, title,
      refKey: allocate('var', `${asset.refKey}-${stateKey}`, taken),
      ...(parentId === undefined ? {} : { inheritsFromVariantId: parentId }),
    }
    requireKey('var', variant.refKey)
    const common = { id: variant.id, ...scopeFields(scope), ref_key: variant.refKey, asset_id: asset.id,
      state_key: stateKey, title, inherits_from_variant_id: parentId ?? null }
    session.writeSyncable('story_asset_variants', common)
    result.set(stateKey, variant)
  }
  return [...result.values()]
}

interface WriteResult<T> {
  readonly value: T
  readonly change?: StoryAssetsChange
}

/**
 * @param database - local SQLite store with the story asset schema.
 * @param media - reference owner participating in asset transactions.
 * @param publish - receives one invalidation after a successful write.
 * @returns The persistent Host service.
 */
export function createStoryAssets(
  database: HuaDb, media: MediaStore, publish?: (change: StoryAssetsChange) => void,
  styleFor: (scope: AssetScope) => StylePromptProfile | undefined = () => undefined,
): StoryAssets {
  function write<T>(method: keyof StoryAssets, operation: (session: SqliteSession) => WriteResult<T>): T {
    let result: WriteResult<T>
    try {
      result = database.transaction(operation)
    } catch (error) {
      if (error instanceof AssetError) throw error
      if (error instanceof MediaError && ['upsert', 'copy', 'addImage', 'changeVoice', 'changeVideo'].includes(method)) {
        throw new AssetError('HUA_ASSET_MEDIA_INVALID', { cause: error })
      }
      throw new AssetError('HUA_ASSET_STORAGE_FAILED', { cause: error })
    }
    if (result.change) publish?.(result.change)
    return result.value
  }

  function assetImages(session: SqliteSession, assetId: AssetId): AssetImage[] {
    return rows<Row>(session,
      'SELECT * FROM story_asset_images WHERE asset_id=? AND deleted_at IS NULL', [assetId]).map(readImage)
  }

  function removeImageIn(session: SqliteSession, image: AssetImage): void {
    session.writeSyncable('story_asset_images', { id: image.id, deleted: true })
    media.unref(image.mediaId, owner('story_asset_image', image.id, 'original'), session)
    media.unref(image.mediaId, owner('story_asset_image', image.id, 'upload'), session)
  }

  function selectionChanged(session: SqliteSession, id: VariantId) {
    const current = liveVariant(session, id)
    session.writeSyncable('story_asset_variants', { id, selection_version: Number(current.selection_version) + 1 })
  }

  function clearPrimary(session: SqliteSession, variantId: VariantId, exceptId?: AssetImageId): void {
    for (const current of rows<{ id: string }>(session,
      'SELECT id FROM story_asset_images WHERE variant_id=? AND is_primary=1 AND deleted_at IS NULL', [variantId])) {
      if (current.id !== exceptId) session.writeSyncable('story_asset_images', { id: current.id, is_primary: 0 })
    }
  }

  function bindVideo(session: SqliteSession, id: AssetId, mediaId: MediaObjectId): AssetVideo {
    const object = media.get(mediaId)
    if (object?.status !== 'ready' || (object.mime !== 'video/mp4' && object.mime !== 'video/webm') || object.durationMs === null) {
      throw new AssetError('HUA_ASSET_MEDIA_INVALID')
    }
    media.ref(mediaId, owner('story_asset_video', id, 'original'), session)
    return { mediaId, durationMs: object.durationMs, mime: object.mime, bytes: object.bytes, poster: 'poster' }
  }

  function syncVoices(session: SqliteSession, id: AssetId, before: readonly MediaObjectId[], after: readonly MediaObjectId[]) {
    const ref = owner('story_asset_voice', id, 'voice')
    for (const item of before) if (!after.includes(item)) media.unref(item, ref, session)
    for (const item of after) {
      if (before.includes(item)) continue
      const object = media.get(item)
      if (object?.status !== 'ready' || !object.mime.startsWith('audio/')) throw new AssetError('HUA_ASSET_MEDIA_INVALID')
      media.ref(item, ref, session)
    }
  }

  function insertAsset(session: SqliteSession, scope: AssetScope, input: AssetInput, origin: TaskInitiator): AssetView {
    const name = normalizeName(input.name)
    if (!name || (input.voiceMediaId != null && input.type !== 'character') || (input.createOnly && input.id !== undefined)) {
      throw new AssetError('HUA_ASSET_INVALID_INPUT')
    }
    const key = nameKey(name)
    const byId = input.id === undefined ? undefined : row(session,
      'SELECT * FROM story_assets WHERE id=? AND scope_kind=? AND scope_id=? AND deleted_at IS NULL',
      [input.id, scope.kind, scope.id])
    if (input.id !== undefined && !byId) throw new AssetError('HUA_ASSET_NOT_FOUND')
    if (byId && byId.asset_type !== input.type) throw new AssetError('HUA_ASSET_CONFLICT')
    const byName = row(session,
      'SELECT * FROM story_assets WHERE scope_kind=? AND scope_id=? AND asset_type=? AND name_key=? AND deleted_at IS NULL',
      [scope.kind, scope.id, input.type, key])
    if (input.createOnly && byName) throw new AssetError('HUA_ASSET_CONFLICT')
    if (byName && byId && byName.id !== byId.id) throw new AssetError('HUA_ASSET_CONFLICT')
    const prior = byId ?? byName
    const id = prior ? prior.id as AssetId : newAssetId()
    const allKeys = liveRefs(session, scope)
    const refKey = prior ? prior.ref_key as string : allocate(prefixes[input.type], name, allKeys)
    requireKey(prefixes[input.type], refKey)
    const existingBase = prior ? row(session,
      "SELECT id FROM story_asset_variants WHERE asset_id=? AND state_key='base' AND deleted_at IS NULL", [id]) : undefined
    const defaultVariantId = existingBase ? existingBase.id as VariantId : newVariantId()
    if (input.videoMediaId && !input.createOnly) throw new AssetError('HUA_ASSET_INVALID_INPUT')
    const videos = input.videoMediaId ? [bindVideo(session, id, input.videoMediaId)] : prior ? readVideos(prior) : []
    const previous = prior ? readVoices(prior) : []
    const voices = replacePrimary(previous, input.voiceMediaId)
    const voiceMediaId = voices[0] ?? null
    const description = input.description === undefined ? prior?.description as string | null ?? null : input.description
    const next: AssetView = {
      id, scope: structuredClone(scope), type: input.type, refKey, name, description, voiceMediaId, videoCount: videos.length,
      defaultVariantId, origin: structuredClone(origin),
    }
    const values = {
      id, ...scopeFields(scope), ref_key: refKey, asset_type: input.type, name, name_key: key,
      videos_json: JSON.stringify(videos), description, voice_media_id: voiceMediaId, other_voices_json: JSON.stringify(voices.slice(1)), origin_json: JSON.stringify(origin),
    }
    session.writeSyncable('story_assets', values)
    syncVoices(session, id, previous, voices)
    const variants = rows<Row>(session,
      'SELECT * FROM story_asset_variants WHERE asset_id=? AND deleted_at IS NULL', [id]).map(readVariant)
    if (!variants.some(item => item.stateKey === 'base')) {
      const base: AssetVariant = { id: defaultVariantId, assetId: id, stateKey: 'base', title: '默认',
        refKey: allocate('var', `${refKey}-base`, allKeys) }
      requireKey('var', base.refKey)
      session.writeSyncable('story_asset_variants', {
        id: base.id, ...scopeFields(scope), ref_key: base.refKey, asset_id: id, state_key: 'base', title: base.title,
        inherits_from_variant_id: null,
      })
      variants.push(base)
    }
    const saved = mergeVariants(session, scope, next, variants, input.variants ?? [])
    return { ...next, variantRefs: variantRefs(saved) }
  }

  function insertImage(session: SqliteSession, scope: AssetScope, input: Omit<AssetImage, 'id' | 'refKey'>, origin?: 'upload', generated?: {
    generation_id: string; description_revision: string; style_revision: string
  }): AssetImage {
    const image: AssetImage = { ...input, id: newAssetImageId(), refKey: allocate('img', '', liveRefs(session, scope)) }
    requireKey('img', image.refKey)
    session.writeSyncable('story_asset_images', {
      id: image.id, ...scopeFields(scope), ref_key: image.refKey, asset_id: image.assetId,
      ...generated, candidate_reason: image.candidateReason ?? null,
      variant_id: image.variantId, media_id: image.mediaId, caption: image.caption, is_primary: Number(image.isPrimary),
    })
    media.ref(image.mediaId, owner('story_asset_image', image.id, origin ?? 'original'), session)
    return image
  }

  function copyAsset(session: SqliteSession, source: AssetDetail, scope: AssetScope, name: string, origin: TaskInitiator): AssetView {
    const { type, description, voices, voiceMediaId } = source
    const copy = insertAsset(session, scope, { type, name, description, createOnly: true }, origin)
    let variants = assetDetail(session, liveAsset(session, copy.id)).variants
    const ids = new Map([[source.defaultVariantId, copy.defaultVariantId]])
    const pending = source.variants.filter(item => item.id !== source.defaultVariantId)
    while (pending.length) {
      const index = pending.findIndex(item => !item.inheritsFromVariantId || ids.has(item.inheritsFromVariantId))
      const [next] = pending.splice(index, 1)
      if (index < 0 || !next) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
      const parent = next.inheritsFromVariantId && ids.get(next.inheritsFromVariantId)
      variants = mergeVariants(session, scope, copy, variants, [{
        stateKey: next.stateKey, title: next.title, ...(parent && { inheritsFromVariantId: parent }),
      }])
      const created = variants.find(item => item.stateKey === next.stateKey)
      if (!created) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
      ids.set(next.id, created.id)
    }
    for (const { variantId, mediaId, caption, isPrimary } of source.images) {
      const target = ids.get(variantId)
      if (!target) throw new AssetError('HUA_ASSET_STORAGE_FAILED')
      insertImage(session, scope, { assetId: copy.id, variantId: target, mediaId, caption, isPrimary })
    }
    const videos = source.videos.map(item => bindVideo(session, copy.id, item.mediaId))
    syncVoices(session, copy.id, [], voices)
    session.writeSyncable('story_assets', {
      id: copy.id, videos_json: JSON.stringify(videos),
      voice_media_id: voiceMediaId, other_voices_json: JSON.stringify(voices.slice(1)),
    })
    return { ...copy, voiceMediaId, videoCount: videos.length, variantRefs: variantRefs(variants) }
  }

  function get(id: AssetId): AssetDetail {
    return database.read(session => {
      const detail = assetDetail(session, liveAsset(session, id), styleFor)
      const imageNodes = session.all(`SELECT node_id, variant_id, result_policy FROM story_asset_image_nodes
        WHERE variant_id IN (SELECT id FROM story_asset_variants WHERE asset_id=? AND deleted_at IS NULL)`, [id])
        .map(item => ({
          nodeId: NodeIdSchema.parse(item.node_id), variantId: AssetVariantIdSchema.parse(item.variant_id),
          resultPolicy: resultPolicySchema.parse(item.result_policy),
        }))
      return imageNodes.length ? { ...detail, imageNodes } : detail
    })
  }

  return {
    list(scope, filter, onInvalid) {
      return database.read(session => {
        const items: AssetView[] = []
        for (const item of scopedAssetRows(session, scope, filter?.type)) {
          try {
            const { variants, ...view } = readAsset(session, item)
            items.push({ ...view, variantRefs: variantRefs(variants) })
          } catch (error) {
            if (!onInvalid || !(error instanceof AssetError)) throw error
            onInvalid(String(item.id), error)
          }
        }
        return items
      })
    },
    reservedRefs(scope) {
      return database.read(session => [...liveRefs(session, scope)])
    },
    get,
    upsert(scope, input, origin) {
      return write('upsert', session => {
        const view = insertAsset(session, scope, input, origin)
        return { value: view, change: { kind: 'upsert', scope: view.scope, assetId: view.id } }
      })
    },
    copy(id, scope, { name }, origin) {
      return write('copy', session => {
        const source = assetDetail(session, liveAsset(session, id))
        const value = copyAsset(session, source, scope, name ?? source.name, origin)
        return { value, change: { kind: 'upsert', scope: value.scope, assetId: value.id } }
      })
    },
    changeVideo(id, { mediaId, action }) {
      return write('changeVideo', session => {
        const record = liveAsset(session, id)
        const current = readVideos(record)
        const exists = current.some(item => item.mediaId === mediaId)
        if (action === 'bind' && exists) return { value: current }
        if (action === 'remove' && !exists) throw new AssetError('HUA_ASSET_INVALID_INPUT')
        const videos = action === 'bind'
          ? [...current, bindVideo(session, id, mediaId)]
          : current.filter(item => item.mediaId !== mediaId)
        if (action === 'remove') media.unref(mediaId, owner('story_asset_video', id, 'original'), session)
        session.writeSyncable('story_assets', { id, videos_json: JSON.stringify(videos) })
        return { value: videos, change: { kind: 'upsert', scope: fromScope(record), assetId: id } }
      })
    },
    changeVoice(id, mediaId, action) {
      return write('changeVoice', session => {
        const asset = assetDetail(session, liveAsset(session, id))
        const voices = editVoices(asset, mediaId, action)
        if (voices === asset.voices) return { value: voices }
        session.writeSyncable('story_assets', {
          id, voice_media_id: voices[0] ?? null, other_voices_json: JSON.stringify(voices.slice(1)),
        })
        syncVoices(session, id, asset.voices, voices)
        return { value: voices, change: { kind: 'upsert', scope: asset.scope, assetId: id } }
      })
    },
    delete(id) {
      write('delete', session => {
        const asset = assetDetail(session, liveAsset(session, id))
        for (const image of assetImages(session, id)) removeImageIn(session, image)
        for (const variant of rows<Row>(session,
          'SELECT id FROM story_asset_variants WHERE asset_id=? AND deleted_at IS NULL', [id])) {
          session.writeSyncable('story_asset_variants', { id: variant.id as string, deleted: true })
        }
        for (const { mediaId } of asset.videos) media.unref(mediaId, owner('story_asset_video', id, 'original'), session)
        syncVoices(session, id, asset.voices, [])
        session.writeSyncable('story_assets', { id, deleted: true })
        return { value: undefined, change: { kind: 'delete', scope: asset.scope, assetId: id } }
      })
    },
    deleteVariant(id) {
      write('deleteVariant', session => {
        const variantRow = liveVariant(session, id)
        if (variantRow.state_key === 'base') throw new AssetError('HUA_ASSET_CONFLICT')
        const children = row(session,
          'SELECT count(*) AS count FROM story_asset_variants WHERE inherits_from_variant_id=? AND deleted_at IS NULL', [id])
        if (typeof children?.count === 'number' && children.count > 0) throw new AssetError('HUA_ASSET_CONFLICT')
        for (const image of rows<Row>(session,
          'SELECT * FROM story_asset_images WHERE variant_id=? AND deleted_at IS NULL', [id]).map(readImage)) {
          removeImageIn(session, image)
        }
        session.writeSyncable('story_asset_variants', { id, deleted: true })
        return { value: undefined, change: {
          kind: 'upsert', scope: fromScope(variantRow), assetId: readVariant(variantRow).assetId,
        } }
      })
    },
    setImageNode(variantId, nodeId, resultPolicy) {
      write('setImageNode', session => {
        const variant = liveVariant(session, variantId)
        const claim = session.run(`INSERT INTO story_asset_image_nodes(node_id,variant_id,result_policy) VALUES(?,?,?)
          ON CONFLICT(node_id) DO UPDATE SET result_policy=excluded.result_policy
          WHERE variant_id=excluded.variant_id`,
        [nodeId, variantId, resultPolicy])
        if (!Number(claim.changes)) throw new AssetError('HUA_ASSET_CONFLICT')
        return { value: undefined, change: { kind: 'upsert', scope: fromScope(variant), assetId: readVariant(variant).assetId } }
      })
    },
    applyImageResults(variantId, taskId, request, outputs, link) {
      write('applyImageResults', session => {
        const receipt = row(session, 'SELECT image_id FROM story_asset_image_results WHERE task_id=?', [taskId])
        if (receipt) {
          link?.(receipt.image_id as AssetImageId, session)
          return { value: undefined }
        }
        const variant = readVariant(liveVariant(session, variantId))
        const asset = readAsset(session, liveAsset(session, variant.assetId))
        const generated = {
          generation_id: taskId, description_revision: request.descriptionRevision, style_revision: request.styleRevision,
        }
        let first: AssetImageId | undefined
        for (const [index, mediaId] of [...new Set(outputs)].entries()) {
          const target = placement(request, variant, index === 0)
          const matches = rows<Row>(session, `SELECT * FROM story_asset_images
            WHERE asset_id=? AND media_id=? AND deleted_at IS NULL ORDER BY candidate_reason IS NOT NULL`, [asset.id, mediaId])
          if (matches.some(item => item.variant_id !== variantId)) throw new AssetError('HUA_ASSET_CONFLICT')
          // Dismissing a duplicate candidate must never remove the original binding.
          const existing = target.candidateReason ? matches.find(item => item.candidate_reason) : matches[0]
          if (target.isPrimary && !existing?.is_primary) {
            clearPrimary(session, variantId)
            selectionChanged(session, variantId)
          }
          if (existing) {
            const id = existing.id as AssetImageId
            first ??= id
            if (target.candidateReason || existing.candidate_reason || (target.isPrimary && !existing.is_primary)) {
              session.writeSyncable('story_asset_images', {
                id, ...generated, is_primary: Number(target.isPrimary), candidate_reason: target.candidateReason ?? null,
              })
            }
          } else {
            const image = insertImage(session, asset.scope, { assetId: asset.id, variantId, mediaId, caption: null, ...target }, undefined, generated)
            first ??= image.id
          }
        }
        if (!first) throw new AssetError('HUA_ASSET_INVALID_INPUT')
        session.run('INSERT INTO story_asset_image_results(task_id,image_id) VALUES(?,?)', [taskId, first])
        link?.(first, session)
        return { value: undefined, change: { kind: 'upsert', scope: asset.scope, assetId: asset.id } }
      })
    },
    addImage(variantId, mediaId, opts = {}, origin) {
      return write('addImage', session => {
        const variant = readVariant(liveVariant(session, variantId))
        const asset = readAsset(session, liveAsset(session, variant.assetId))
        const existing = row(session,
          'SELECT * FROM story_asset_images WHERE asset_id=? AND media_id=? AND deleted_at IS NULL ORDER BY candidate_reason IS NOT NULL', [asset.id, mediaId])
        if (existing && existing.variant_id !== variantId) throw new AssetError('HUA_ASSET_CONFLICT')
        const change: StoryAssetsChange = { kind: 'upsert', scope: asset.scope, assetId: asset.id }
        if (existing) {
          const prior = readImage(existing)
          if (origin === 'upload') {
            media.ref(mediaId, owner('story_asset_image', prior.id, 'upload'), session)
            media.unref(mediaId, owner('story_asset_image', prior.id, 'original'), session)
          }
          if (opts.isPrimary === true && !prior.isPrimary) {
            clearPrimary(session, variantId, prior.id)
            selectionChanged(session, variantId)
            session.writeSyncable('story_asset_images', { id: prior.id, is_primary: 1, candidate_reason: null })
            const { candidateReason: _reason, ...image } = prior
            return { value: { ...image, isPrimary: true }, change }
          }
          return { value: prior }
        }
        const isPrimary = opts.isPrimary === true || !row(session,
          'SELECT id FROM story_asset_images WHERE variant_id=? AND is_primary=1 AND deleted_at IS NULL', [variantId])
        if (isPrimary) {
          clearPrimary(session, variantId)
          selectionChanged(session, variantId)
        }
        const image = insertImage(session, asset.scope, { assetId: asset.id, variantId, mediaId, caption: opts.caption ?? null, isPrimary }, origin)
        return { value: image, change }
      })
    },
    updateImage(imageId: AssetImageId, input: UpdateImageInput) {
      return write('updateImage', session => {
        const currentRow = row(session,
          'SELECT * FROM story_asset_images WHERE id=? AND deleted_at IS NULL', [imageId])
        if (!currentRow) throw new AssetError('HUA_ASSET_NOT_FOUND')
        const duplicate = input.isPrimary && currentRow.candidate_reason ? row(session,
          'SELECT * FROM story_asset_images WHERE variant_id=? AND media_id=? AND deleted_at IS NULL AND candidate_reason IS NULL',
          [String(currentRow.variant_id), String(currentRow.media_id)]) : undefined
        if (duplicate) removeImageIn(session, readImage(currentRow))
        const current = readImage(duplicate ?? currentRow)
        const patch: { id: AssetImageId; caption?: string | null; is_primary?: number; candidate_reason?: null } = { id: current.id }
        if (input.caption !== undefined) patch.caption = input.caption
        if (input.isPrimary !== undefined) patch.is_primary = Number(input.isPrimary)
        if (input.isPrimary !== undefined && input.isPrimary !== current.isPrimary) selectionChanged(session, current.variantId)
        if (input.isPrimary === true) {
          clearPrimary(session, current.variantId, current.id)
          patch.candidate_reason = null
        }
        session.writeSyncable('story_asset_images', patch)
        const value = readImage({ ...(duplicate ?? currentRow), ...patch })
        return { value, change: { kind: 'upsert', scope: fromScope(currentRow), assetId: current.assetId } }
      })
    },
    removeImage(imageId) {
      write('removeImage', session => {
        const image = row(session,
          'SELECT * FROM story_asset_images WHERE id=? AND deleted_at IS NULL', [imageId])
        if (!image) throw new AssetError('HUA_ASSET_NOT_FOUND')
        const binding = readImage(image)
        if (binding.isPrimary) selectionChanged(session, binding.variantId)
        removeImageIn(session, binding)
        return { value: undefined, change: { kind: 'upsert', scope: fromScope(image), assetId: binding.assetId } }
      })
    },
    manifest(scope: AssetScope, options?: ManifestOptions): AssetManifest {
      function* details(session: SqliteSession) {
        for (const asset of scopedAssetRows(session, scope, options?.type)) yield assetDetail(session, asset)
      }
      return database.read(session => buildAssetManifest(details(session), options))
    },
    resolveRef(scope: AssetScope, ref: string, imageOptions?: ResolveImageOptions): ResolvedRef | undefined {
      if (!ref || ref.startsWith('@@')) return undefined
      const key = assetKey(ref, () => this.list(scope))
      return database.read(session => {
        if (imageOptions) {
          const assetRow = row(session,
            'SELECT * FROM story_assets WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
            [scope.kind, scope.id, key])
          if (assetRow) {
            const image = selectAssetImage(assetDetail(session, assetRow), imageOptions)
            return image ? {
              kind: 'image', assetId: image.assetId, variantId: image.variantId,
              imageId: image.id, mediaId: image.mediaId,
            } : undefined
          }
          const directImage = row(session,
            'SELECT id,asset_id,variant_id,media_id FROM story_asset_images WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
            [scope.kind, scope.id, key])
          if (directImage) return {
            kind: 'image', assetId: directImage.asset_id as AssetId, variantId: directImage.variant_id as VariantId,
            imageId: directImage.id as AssetImageId, mediaId: directImage.media_id as MediaObjectId,
          }
          const variant = row(session,
            'SELECT id,asset_id FROM story_asset_variants WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
            [scope.kind, scope.id, key])
          if (!variant) return undefined
          const variantAsset = row(session,
            'SELECT * FROM story_assets WHERE id=? AND scope_kind=? AND scope_id=? AND deleted_at IS NULL',
            [variant.asset_id as string, scope.kind, scope.id])
          if (!variantAsset) return undefined
          const image = selectAssetImage(assetDetail(session, variantAsset), {
            ...imageOptions,
            text: `@${key}${imageOptions.text ? ` ${imageOptions.text}` : ''}`,
          })
          return image ? {
            kind: 'image', assetId: image.assetId, variantId: image.variantId,
            imageId: image.id, mediaId: image.mediaId,
          } : undefined
        }
          const found = row(session,
          'SELECT id,asset_type FROM story_assets WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
          [scope.kind, scope.id, key])
        if (found) return { kind: 'asset', assetId: found.id as AssetId }
          const variant = row(session,
          'SELECT id,asset_id FROM story_asset_variants WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
          [scope.kind, scope.id, key])
        if (variant) return { kind: 'variant', assetId: variant.asset_id as AssetId, variantId: variant.id as VariantId }
        const image = row(session,
          'SELECT id,asset_id,variant_id,media_id FROM story_asset_images WHERE scope_kind=? AND scope_id=? AND ref_key=? AND deleted_at IS NULL',
          [scope.kind, scope.id, key])
        return image ? {
          kind: 'image', assetId: image.asset_id as AssetId, variantId: image.variant_id as VariantId,
          imageId: image.id as AssetImageId, mediaId: image.media_id as MediaObjectId,
        } : undefined
      })
    },
  }
}
