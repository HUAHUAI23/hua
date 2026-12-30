/** Agent tools for listing, reading, and updating scoped story assets. */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { ToolArgsError, type ToolExecution, type ToolExecutionInput } from '@deepseek-ai/dsh-tools'
import { defineHuaTool, huaToolText } from '@hua/agent-kit'
import { MediaObjectIdSchema } from '@hua/contracts'
import { MediaError } from '@hua/media-store'
import type { AssetId, AssetInput, AssetScope, AssetView, ResolvedRef } from '@hua/story-assets'
import { assetNames } from '@hua/story-assets/types'
import { AssetActions, AssetError } from '@hua/story-assets'

import { registerGeneration, resultPolicy } from './generate.ts'
import { visualTool } from './check-visuals.ts'
import { deletionPreview } from './references.ts'

export const name = 'hua-tool-assets'
export const inject = ['huaTools', 'canvasSelection', 'canvas', 'storyAssets', 'mediaStore', 'documents']

type AssetOperation = 'list_reserved_refs' | 'create_variant' | 'update_variant' | 'delete_variant' | 'prepare_asset_node' | 'update_asset_image'
  | 'asset_list' | 'asset_read' | 'create_asset' | 'copy_asset' | 'update_asset' | 'delete_asset' | 'adopt_asset_image' | 'remove_asset_image' | 'asset_attach_image' | 'asset_voice' | 'asset_video'

class AssetToolError extends HarnessError {
  constructor(override readonly code: string, message: string, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'AssetToolError'
  }
}

function agentFor(exec: ToolExecutionInput): Agent {
  if (exec.agent) return exec.agent
  throw new AssetToolError('HUA_ASSET_AGENT_REQUIRED', 'Call this tool from an active Hua conversation.')
}

function targetCanvas(ctx: Context, agent: Agent) {
  return ctx.canvasSelection.target(ctx.canvas, agent.session)
}

function hasScope(ctx: Context, agent: Agent) {
  return ctx.canvas.projectForSession?.(agent.session.id, agent.session.header.cwd)
    ?? ctx.canvasSelection.current(ctx.canvas, agent.session)
}

function scopeFor(ctx: Context, agent: Agent): AssetScope {
  const projectId = ctx.canvas.projectForSession?.(agent.session.id, agent.session.header.cwd)
  if (projectId) return { kind: 'project', id: projectId }
  return canvasScope(ctx, targetCanvas(ctx, agent))
}

function canvasScope(ctx: Context, canvasId: ReturnType<typeof targetCanvas>): AssetScope {
  const canvas = ctx.canvas.get(canvasId)
  return canvas.projectId
    ? { kind: 'project', id: canvas.projectId }
    : { kind: 'canvas', id: canvasId }
}

function invalidImage(cause?: Error): AssetToolError {
  return new AssetToolError('HUA_ASSET_MEDIA_INVALID', 'Choose an available image or re-import the image and use its media ID.', { cause })
}

function serviceFailure(error: unknown, operation: AssetOperation): AssetToolError {
  if (error instanceof ToolArgsError) throw error
  if (error instanceof AssetToolError) return error
  if (error instanceof MediaError || (error instanceof AssetError && error.code === 'HUA_ASSET_MEDIA_INVALID')) {
    if (operation === 'asset_video') return new AssetToolError('HUA_ASSET_MEDIA_INVALID', 'Choose an imported video clip.', { cause: error })
    if (operation === 'asset_voice') return new AssetToolError('HUA_ASSET_MEDIA_INVALID', 'Choose an imported audio recording.', { cause: error })
    return invalidImage(error)
  }
  if (error instanceof AssetError) {
    const guidance = error.code === 'HUA_ASSET_NOT_FOUND'
      ? 'Use asset_list to check the current assets and their references.'
      : error.code === 'HUA_ASSET_VARIANT_NOT_FOUND'
        ? 'Use asset_read to refresh the asset states and choose a live variant.'
        : error.code === 'HUA_ASSET_CONFLICT' && operation === 'create_asset'
          ? '已有同类型的同名资产，没有新建。用 asset_read 对比描述，明显不同时先问用户是不是同一个。确认前不要改写原资产，确认不同后换一个能区分的名称新建。'
        : error.code === 'HUA_ASSET_CONFLICT' && operation === 'copy_asset'
          ? '本工作区已有同类型的同名资产，没有复制。先问用户是否仍要复制，确认后用 name 换一个能区分的名称。'
        : error.code === 'HUA_ASSET_INVALID_INPUT'
          ? 'Check the asset type, name, variant and media ID, then retry.'
          : error.code === 'HUA_ASSET_CONFLICT'
            ? 'Refresh the asset with asset_read and retry using its current state.'
            : 'Check local asset storage and retry after the service is available.'
    return new AssetToolError(error.code, guidance, { cause: error })
  }
  return new AssetToolError('HUA_ASSET_UNAVAILABLE', `Could not complete ${operation}. Check the asset service and retry.`, { cause: error })
}

/** 只有列出和复制可以访问其他工作区。 */
function otherScope(ctx: Context, workspaceId: string): AssetScope {
  const found = ctx.canvas.workspaces?.().find(item => item.projectId === workspaceId)
  if (found) return { kind: 'project', id: found.projectId }
  throw new AssetToolError('HUA_ASSET_WORKSPACE_NOT_FOUND', '没有这个工作区。请使用 read_workspace 返回的 workspaceId。')
}

function resolve(ctx: Context, scope: AssetScope, ref: string): ResolvedRef {
  const resolved = ctx.storyAssets.resolveRef(scope, ref)
  if (resolved) return resolved
  throw new AssetToolError('HUA_ASSET_REF_NOT_FOUND', 'Reference not found in this canvas or project. Use asset_list to refresh available references.')
}

function assetId(ctx: Context, scope: AssetScope, ref: string) {
  const target = resolve(ctx, scope, ref)
  if (target.kind !== 'asset') {
    throw new AssetToolError('HUA_ASSET_REF_INVALID', 'Use an asset reference from asset_list. State and image references cannot update an asset.')
  }
  return target.assetId
}

function summarize(value: string): string {
  const characters = Array.from(value.replaceAll(/\s+/gu, ' ').trim())
  return characters.length <= 120 ? characters.join('') : `${characters.slice(0, 117).join('')}…`
}

function changedMeta(action: 'upsert' | 'attach_image', value: Record<string, unknown>) {
  return { schema: 'hua.asset.changed.v1', version: 1, action, ...value }
}

/** Register asset tools against the same Host service used by the UI. */
export function apply(ctx: Context): void {
  ctx.inject(['genTasks', 'styleProfiles', 'huaDb'], scope => {
    const tool = visualTool(scope)
    scope.effect(() => scope.huaTools.register(tool), tool.name)
  })
  ctx.inject(['generation', 'connections', 'genTasks', 'flows', 'styleProfiles', 'huaDb'], registerGeneration)
  const register = (tool: Parameters<typeof ctx.huaTools.register>[0]) => ctx.effect(() => ctx.huaTools.register(tool), tool.name)

  register(defineHuaTool({
    name: 'asset_list',
    description: 'List story assets in the session workspace. Set type=media to find local media IDs in this workspace instead. Write prompts and storyboards with the listed @names. Use asset_read on an asset reference to find its states and images.',
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'story-assets'], produces: ['asset-list'] },
    parameters: {
      type: { type: 'string', enum: ['character', 'scene', 'prop', 'media'], description: 'Optional asset category filter.' },
      mediaKind: { type: 'string', enum: ['image', 'video', 'audio', 'movie'], description: 'For type=media. Movie means a composed final cut.' },
      source: { type: 'string', enum: ['generated', 'upload'], description: 'For type=media.' },
      search: { type: 'string', description: 'For type=media. Match a filename, prompt, MIME type or media ID.' },
      cursor: { type: 'string', description: 'For type=media. Continue with the next cursor returned by the same query.' },
      workspaceId: { type: 'string', description: 'Another workspace from read_workspace. Use only when the user asks to copy an asset from it with copy_asset.' },
    },
    output: {
      schema: {
        type: 'object', additionalProperties: false,
        properties: {
          media: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            mediaId: { type: 'string', required: true }, kind: { type: 'string', required: true },
            title: { type: 'string', required: true }, source: { type: 'string', required: true },
          } } },
          next: { type: 'string' },
          assets: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
            ref: { type: 'string', required: true }, type: { type: 'string', required: true },
            name: { type: 'string', required: true }, description: { type: 'string' },
          } } },
          summary: { type: 'string', required: true },
        },
      },
      render: (_args, value) => huaToolText(value.summary),
    },
    execute(args, exec) {
      try {
        const agent = agentFor(exec)
        if (args.type === 'media') {
          const scope = hasScope(ctx, agent) && scopeFor(ctx, agent)
          const page = scope ? ctx.mediaStore.list({
            ...(scope.kind === 'project' ? { projectId: scope.id } : { canvasId: scope.id }),
            ...(args.mediaKind && { kind: args.mediaKind }), ...(args.source && { source: args.source }),
            ...(args.search && { search: args.search }), ...(args.cursor && { cursor: args.cursor }), limit: 20,
          }, ctx.get('genTasks')) : undefined
          const media = (page?.items ?? []).map(({ id, kind, source, title }) => ({ mediaId: id, kind, source, title }))
          const summary = media.map(item => [item.kind, item.source, item.mediaId, item.title].join(' ')).join('\n')
          return Promise.resolve({ media, ...(page?.next && { next: page.next }),
            summary: (summary || '当前工作区没有匹配的素材。') + (page?.next ? '\nnext=' + page.next : '') })
        }
        const scope = args.workspaceId !== undefined ? otherScope(ctx, args.workspaceId)
          : hasScope(ctx, agent) ? scopeFor(ctx, agent) : undefined
        const all = scope ? ctx.storyAssets.list(scope) : []
        const names = assetNames(all)
        const assets = all.filter(item => !args.type || item.type === args.type).map(item => ({
          ref: names.display(`@${item.refKey}`), type: item.type, name: item.name,
          ...(item.description ? { description: item.description } : {}),
        }))
        const summaryText = assets.length
          ? `${assets.length} 个故事资产：${assets.map(item => item.ref).join('；')}`
          : args.workspaceId !== undefined ? '该工作区没有匹配的故事资产。' : '当前工作区没有匹配的故事资产。'
        return Promise.resolve({ assets, summary: summaryText })
      } catch (error) {
        throw serviceFailure(error, 'asset_list')
      }
    },
  }))

  register(defineHuaTool({
    name: 'asset_read',
    description: 'Read an asset from asset_list, or a state or image from asset_read. Returns its current description, preview clips, voices, states and image references. This does not change data.',
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'story-assets'], produces: ['asset-detail'] },
    parameters: { ref: { type: 'string', required: true, description: 'A reference returned by asset_list or another asset_read.' } },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        asset: { type: 'object', additionalProperties: false, properties: {
          ref: { type: 'string', required: true }, type: { type: 'string', required: true },
          name: { type: 'string', required: true }, description: { type: 'string' },
          variants: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            ref: { type: 'string', required: true }, stateKey: { type: 'string', required: true }, title: { type: 'string', required: true },
          } } },
          videos: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            mediaId: { type: 'string', required: true }, mime: { type: 'string', required: true },
            durationMs: { type: 'integer', required: true }, bytes: { type: 'integer', required: true },
          } } },
          voices: { type: 'array', required: true, items: { type: 'string' } },
          images: { type: 'array', required: true, items: { type: 'object', additionalProperties: false, properties: {
            ref: { type: 'string', required: true }, variantRef: { type: 'string', required: true }, mediaId: { type: 'string', required: true },
            candidateReason: { type: 'string' }, outdatedReasons: { type: 'array', items: { type: 'string' } },
            caption: { type: 'string' }, isPrimary: { type: 'boolean', required: true },
          } } },
        } },
        summary: { type: 'string', required: true },
      } },
      render: (_args, value) => huaToolText(value.summary),
    },
    execute(args, exec) {
      try {
        const agent = agentFor(exec)
        if (!hasScope(ctx, agent)) return Promise.resolve({ summary: '当前对话没有可读取的故事资产。' })
        const scope = scopeFor(ctx, agent)
        const target = resolve(ctx, scope, args.ref)
        const asset = ctx.storyAssets.get(target.assetId)
        const variants = target.kind === 'asset' ? asset.variants
          : asset.variants.filter(item => item.id === target.variantId)
        const allImages = [...asset.images, ...asset.candidates ?? []]
        const images = target.kind === 'image' ? allImages.filter(item => item.id === target.imageId)
          : allImages.filter(image => variants.some(variant => variant.id === image.variantId))
        const detail = {
          ref: assetNames(ctx.storyAssets.list(scope)).display(`@${asset.refKey}`), type: asset.type, name: asset.name,
          ...(asset.description ? { description: asset.description } : {}),
          variants: variants.map(item => ({ ref: item.refKey, stateKey: item.stateKey, title: item.title })),
          videos: asset.videos.map(({ mediaId, durationMs, mime, bytes }) => ({ mediaId, durationMs, mime, bytes })),
          voices: [...asset.voices],
          images: images.map(item => ({
            ref: item.refKey, variantRef: variants.find(variant => variant.id === item.variantId)?.refKey ?? '',
            ...(item.candidateReason && { candidateReason: item.candidateReason }),
            ...(item.outdatedReasons && { outdatedReasons: [...item.outdatedReasons] }),
            mediaId: item.mediaId, ...(item.caption ? { caption: item.caption } : {}), isPrimary: item.isPrimary,
          })),
        }
        const summary = [
          `${detail.ref}（${detail.type}）${detail.description ? summarize(detail.description) : ''}`,
          ...detail.variants.map(state => `状态 ${state.ref} ${summarize(state.title)}（${state.stateKey}）`),
          ...detail.videos.map(clip => ['预览视频', clip.mediaId, clip.mime, String(clip.durationMs) + 'ms', String(clip.bytes) + 'B'].join(' ')),
          ...detail.voices.map((id, index) => (index === 0 ? '主声音 ' : '声音 ') + id),
          ...detail.images.map(image => [
            image.candidateReason === 'selection_changed' ? '候选图（提交后主图已变）' : image.candidateReason ? '候选图' : image.isPrimary ? '主图' : '图片',
            ...(image.outdatedReasons ? ['可能过期（' + image.outdatedReasons.map(reason => reason === 'style' ? '画面风格已变' : '造型描述已变').join('、') + '）'] : []),
            image.ref, image.variantRef, image.mediaId,
            ...(image.caption ? [summarize(image.caption)] : []),
          ].join(' ')),
        ].join('\n')
        return Promise.resolve({ asset: detail, summary })
      } catch (error) {
        throw serviceFailure(error, 'asset_read')
      }
    },
  }))

  const savedOutput = {
    type: 'object', additionalProperties: false, properties: {
      ref: { type: 'string', required: true }, name: { type: 'string', required: true },
      type: { type: 'string', required: true }, summary: { type: 'string', required: true },
    },
  } as const
  function agentOrigin(exec: ToolExecutionInput) {
    return { author: 'agent', sessionId: agentFor(exec).session.id, callId: exec.rootCallId ?? exec.callId } as const
  }
  function save(scope: AssetScope, input: AssetInput, exec: ToolExecution) {
    return describe(scope, ctx.storyAssets.upsert(scope, input, agentOrigin(exec)), '保存')
  }
  function describe(scope: AssetScope, saved: AssetView, action: '保存' | '复制') {
    const label = assetNames(ctx.storyAssets.list(scope)).display(`@${saved.refKey}`)
    const kind = { character: '角色', scene: '场景', prop: '道具' }[saved.type]
    return { ref: saved.refKey, name: saved.name, type: saved.type, summary: `已${action}${kind} ${label}。` }
  }
  const draft = { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'story-assets'], produces: ['story-asset'] } as const
  const ref = { type: 'string', required: true, description: '当前工作区的资产引用。' } as const
  const output = {
    schema: savedOutput,
    render: (_args: object, value: ReturnType<typeof save>) => huaToolText(value.summary),
    presentationMeta: (_args: object, value: ReturnType<typeof save>) =>
      changedMeta('upsert', { ref: value.ref, name: value.name, type: value.type }),
  }
  register(defineHuaTool({
    name: 'create_asset',
    description: '根据用户提供或确认的资料新建角色、场景或道具，返回资产引用。同类型同名资产已存在时不会覆盖。',
    hua: draft,
    parameters: {
      type: { type: 'string', required: true, enum: ['character', 'scene', 'prop'] },
      name: { type: 'string', required: true },
      description: { type: 'string' },
    },
    output,
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        return Promise.resolve(save(scope, {
          type: args.type, name: args.name, createOnly: true,
          ...(args.description !== undefined && { description: args.description }),
        }, exec))
      } catch (error) {
        throw serviceFailure(error, 'create_asset')
      }
    },
  }))

  register(defineHuaTool({
    name: 'copy_asset',
    description: '用户要求使用其他工作区的角色、场景或道具时，连同状态、图片和声音复制到本工作区。复制后两边互不影响。',
    hua: draft,
    parameters: {
      workspaceId: { type: 'string', required: true, description: 'read_workspace 返回的来源工作区。' },
      ref: { type: 'string', required: true, description: '用 asset_list 传 workspaceId 查到的资产引用。' },
      name: { type: 'string', description: '副本的新名称，省略时沿用原名。' },
    },
    output,
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const source = otherScope(ctx, args.workspaceId)
        if (source.id === scope.id) throw new AssetToolError('HUA_ASSET_INVALID_INPUT', '这个资产已在本工作区，可以直接使用。')
        const id = assetId(ctx, source, args.ref)
        return Promise.resolve(describe(scope, ctx.storyAssets.copy(id, scope, { ...(args.name !== undefined && { name: args.name }) }, agentOrigin(exec)), '复制'))
      } catch (error) {
        throw serviceFailure(error, 'copy_asset')
      }
    },
  }))

  register(defineHuaTool({
    name: 'update_asset',
    description: '按资产引用修改名称或描述，返回保存后的资产引用。未提供的字段保持原值，空描述表示清除。新资料与原描述明显不同时，先问用户是不是同一个。',
    hua: draft,
    parameters: { ref, name: { type: 'string' }, description: { type: 'string' } },
    output,
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const asset = ctx.storyAssets.get(assetId(ctx, scope, args.ref))
        if (args.name === undefined && args.description === undefined) {
          throw new AssetToolError('HUA_ASSET_INVALID_INPUT', '请提供新的名称或描述。')
        }
        return Promise.resolve(save(scope, {
          id: asset.id, type: asset.type, name: args.name ?? asset.name,
          ...(args.description !== undefined && { description: args.description || null }),
        }, exec))
      } catch (error) {
        throw serviceFailure(error, 'update_asset')
      }
    },
  }))

  register(defineHuaTool({
    name: 'list_reserved_refs',
    description: '列出当前工作区已占用及删除后仍保留的引用键。只读免费。',
    hua: { sideEffect: 'read', kind: 'instant', requires: ['canvas', 'story-assets'] },
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        refs: { type: 'array', required: true, items: { type: 'string' } },
      } },
      render: (_args, value) => huaToolText(JSON.stringify(value.refs)),
    },
    execute(_args, exec) {
      try {
        const agent = agentFor(exec)
        if (!hasScope(ctx, agent)) return Promise.resolve({ refs: [] })
        return Promise.resolve({ refs: [...ctx.storyAssets.reservedRefs(scopeFor(ctx, agent))] })
      } catch (error) {
        throw serviceFailure(error, 'list_reserved_refs')
      }
    },
  }))

  const variantRef = { ...ref, description: 'asset_read 返回的非默认状态引用。' } as const
  function variantFor(scope: AssetScope, key: string) {
    const target = resolve(ctx, scope, key)
    if (target.kind !== 'variant') throw new AssetToolError('HUA_ASSET_REF_INVALID', '请用 asset_read 获取状态引用。')
    const asset = ctx.storyAssets.get(target.assetId)
    const variant = asset.variants.find(item => item.id === target.variantId)
    if (!variant || variant.id === asset.defaultVariantId) {
      throw new AssetToolError('HUA_ASSET_CONFLICT', '请选择仍存在的非默认状态。')
    }
    return { asset, variant }
  }

  const confirmation = { type: 'string', description: '用户确认影响范围后传回的确认码。' } as const
  const deletionOutput = {
    schema: { type: 'object', additionalProperties: false, properties: {
      deleted: { type: 'boolean', required: true }, summary: { type: 'string', required: true },
      references: { type: 'array', items: { type: 'string' }, required: true }, confirmation: { type: 'string' },
    } },
    render: (_args: object, value: { summary: string }) => huaToolText(value.summary),
  } as const
  function remove(operation: 'delete_asset' | 'delete_variant') {
    return (args: { ref: string; confirmation?: string }, exec: ToolExecution) => {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const { asset, variant } = operation === 'delete_variant'
          ? variantFor(scope, args.ref)
          : { asset: ctx.storyAssets.get(assetId(ctx, scope, args.ref)), variant: undefined }
        if (variant && asset.variants.some(item => item.inheritsFromVariantId === variant.id)) {
          throw new AssetToolError('HUA_ASSET_CONFLICT', '其他状态仍继承此状态，无法删除。')
        }
        const { token, references, imageCount } = deletionPreview(ctx, asset, variant)
        const label = variant ? `「${asset.name}」的状态「${variant.title}」(${variant.refKey})` : `「${asset.name}」`
        if (token !== args.confirmation) {
          const impact = variant ? `及其 ${imageCount} 张图片绑定` : '及其状态和图片绑定'
          const summary = [`将删除${label}${impact}。`,
            ...(references.length ? references : ['未找到引用分镜或节点。']),
            `请告知用户影响范围，确认后传入 confirmation=${token}。`].join('\n')
          return Promise.resolve({ deleted: false, confirmation: token, references, summary })
        }
        if (variant) ctx.storyAssets.deleteVariant(variant.id)
        else ctx.storyAssets.delete(asset.id)
        return Promise.resolve({ deleted: true, references, summary: `已删除${label}。` })
      } catch (error) {
        throw serviceFailure(error, operation)
      }
    }
  }
  register(defineHuaTool({
    name: 'delete_asset',
    description: '删除资产及其状态和图片绑定。先展示引用它的分镜与节点，用户确认后用返回的确认码删除。',
    hua: draft, parameters: { ref, confirmation }, output: deletionOutput, execute: remove('delete_asset'),
  }))
  register(defineHuaTool({
    name: 'delete_variant',
    description: '删除非默认状态和图片绑定。先展示受影响的分镜与节点，用户确认后用返回的确认码删除。',
    hua: draft, parameters: { ref: variantRef, confirmation }, output: deletionOutput, execute: remove('delete_variant'),
  }))

  const text = { type: 'string', required: true } as const
  const actions = new AssetActions(ctx)
  const variantOutput = {
    schema: { type: 'object', additionalProperties: false, properties: { ref: text, stateKey: text, title: text } },
    render: (_args: object, value: { ref: string; title: string }) => huaToolText(`已保存状态「${value.title}」 ${value.ref}。`),
  } as const
  function savedVariant(id: AssetId, stateKey: string) {
    const saved = ctx.storyAssets.get(id).variants.find(item => item.stateKey === stateKey)
    if (!saved) throw new AssetToolError('HUA_ASSET_CONFLICT', '请用 asset_read 核对保存结果。')
    return { ref: saved.refKey, stateKey, title: saved.title }
  }
  register(defineHuaTool({
    name: 'create_variant',
    description: '为资产新增状态。stateKey 是唯一且固定的状态键，title 是显示标题，如「少年」。',
    hua: draft, parameters: { ref, stateKey: text, title: text }, output: variantOutput,
    execute(args, exec) {
      try {
        const id = assetId(ctx, scopeFor(ctx, agentFor(exec)), args.ref)
        const stateKey = args.stateKey.normalize('NFKC').trim()
        actions.saveVariant({ assetId: id, mode: 'create', variant: { stateKey, title: args.title } }, agentOrigin(exec))
        return Promise.resolve(savedVariant(id, stateKey))
      } catch (error) {
        throw serviceFailure(error, 'create_variant')
      }
    },
  }))
  register(defineHuaTool({
    name: 'update_variant',
    description: '按非默认状态引用修改标题，保留状态键与图片绑定。',
    hua: draft, parameters: { ref: variantRef, title: text }, output: variantOutput,
    execute(args, exec) {
      try {
        const { asset, variant } = variantFor(scopeFor(ctx, agentFor(exec)), args.ref)
        actions.saveVariant({
          assetId: asset.id, mode: 'edit', variantId: variant.id,
          variant: { stateKey: variant.stateKey, title: args.title },
        }, agentOrigin(exec))
        return Promise.resolve(savedVariant(asset.id, variant.stateKey))
      } catch (error) {
        throw serviceFailure(error, 'update_variant')
      }
    },
  }))
  register(defineHuaTool({
    name: 'prepare_asset_node',
    description: '在当前画布定位或新建预填的图片生成节点。提供资产或状态引用。不会发起生成或收费。',
    hua: { ...draft, produces: ['canvas'] },
    parameters: { ref: { ...ref, description: '资产或状态引用。' }, resultPolicy },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        canvasId: text, nodeId: text, created: { type: 'boolean', required: true },
      } },
      render: (_args, value) => huaToolText(JSON.stringify(value)),
    },
    execute(args, exec) {
      try {
        const canvasId = targetCanvas(ctx, agentFor(exec))
        const target = resolve(ctx, canvasScope(ctx, canvasId), args.ref)
        if (target.kind === 'image') throw new AssetToolError('HUA_ASSET_REF_INVALID', '请传入资产或状态引用。')
        return Promise.resolve(actions.openImageNode({
          canvasId, assetId: target.assetId, ...(args.resultPolicy && { resultPolicy: args.resultPolicy }),
          ...(target.kind === 'variant' && { variantId: target.variantId }),
        }, agentOrigin(exec)))
      } catch (error) {
        throw serviceFailure(error, 'prepare_asset_node')
      }
    },
  }))

  const imageWrite = { ...draft, produces: ['story-asset-image'] } as const
  register(defineHuaTool({
    name: 'update_asset_image',
    description: '按图片引用修改说明，空字符串清除说明。不会切换主图。',
    hua: imageWrite, parameters: { ref: { ...ref, description: 'asset_read 返回的图片引用。' }, caption: text },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: { ref: text, isPrimary: { type: 'boolean', required: true } } },
      render: (_args, value) => huaToolText(`已更新图片 ${value.ref} 的说明。`),
    },
    execute(args, exec) {
      try {
        const target = resolve(ctx, scopeFor(ctx, agentFor(exec)), args.ref)
        if (target.kind !== 'image') throw new AssetToolError('HUA_ASSET_REF_INVALID', '请用 asset_read 获取图片引用。')
        const image = ctx.storyAssets.updateImage(target.imageId, { caption: args.caption || null })
        return Promise.resolve({ ref: image.refKey, isPrimary: image.isPrimary })
      } catch (error) {
        throw serviceFailure(error, 'update_asset_image')
      }
    },
  }))
  function imageChange(operation: 'adopt_asset_image' | 'remove_asset_image') {
    const adopt = operation === 'adopt_asset_image'
    return {
      parameters: { ref: { type: 'string', required: true, description: 'asset_read 返回的图片引用。' } },
      output: {
        schema: { type: 'object', additionalProperties: false, properties: {
          ref: { type: 'string', required: true }, summary: { type: 'string', required: true },
        } },
        render: (_args: object, value: { summary: string }) => huaToolText(value.summary),
      },
      execute(args: { ref: string }, exec: ToolExecution) {
        try {
          const target = resolve(ctx, scopeFor(ctx, agentFor(exec)), args.ref)
          if (target.kind !== 'image') throw new AssetToolError('HUA_ASSET_REF_INVALID', '请用 asset_read 获取图片引用。')
          if (adopt) {
            const image = ctx.storyAssets.updateImage(target.imageId, { isPrimary: true })
            return Promise.resolve({ ref: image.refKey, summary: `已将 ${image.refKey} 设为主图。` })
          }
          ctx.storyAssets.removeImage(target.imageId)
          return Promise.resolve({ ref: args.ref, summary: `已移除图片 ${args.ref}。` })
        } catch (error) {
          throw serviceFailure(error, operation)
        }
      },
    } as const
  }

  register(defineHuaTool({
    name: 'adopt_asset_image',
    description: '采用候选图或将已有资产图片设为所属状态的主图，保留旧图。',
    hua: imageWrite,
    ...imageChange('adopt_asset_image'),
  }))
  register(defineHuaTool({
    name: 'remove_asset_image',
    description: '放弃候选图或移除指定图片的绑定，保留媒体原件。',
    hua: imageWrite,
    ...imageChange('remove_asset_image'),
  }))

  register(defineHuaTool({
    name: 'asset_video',
    description: 'Bind or detach an imported video clip on a character, scene or prop. These clips are for preview and conversation references only. Do not use as generation inputs.',
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'story-assets'], produces: ['story-asset-video'] },
    parameters: {
      ref: { type: 'string', required: true, description: 'Asset reference from asset_list.' },
      mediaId: { type: 'string', required: true, description: 'Imported video ID.' },
      action: { type: 'string', required: true, enum: ['bind', 'remove'] },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        mediaId: { type: 'string', required: true }, summary: { type: 'string', required: true },
      } },
      render: (_args, value) => huaToolText(value.summary),
    },
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const id = assetId(ctx, scope, args.ref)
        const media = MediaObjectIdSchema.safeParse(args.mediaId)
        if (!media.success) throw new AssetError('HUA_ASSET_MEDIA_INVALID')
        ctx.storyAssets.changeVideo(id, { mediaId: media.data, action: args.action })
        const summary = (args.action === 'bind' ? '已关联预览视频 ' : '已解除预览视频关联 ') + media.data
        return Promise.resolve({ mediaId: media.data, summary })
      } catch (error) {
        throw serviceFailure(error, 'asset_video')
      }
    },
  }))

  register(defineHuaTool({
    name: 'asset_voice',
    description: 'Bind an imported audio recording to a character, select a bound primary voice or remove a binding. Use asset_read for voice IDs.',
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'story-assets'], produces: ['story-asset-voice'] },
    parameters: {
      ref: { type: 'string', required: true, description: 'Character reference from asset_list.' },
      mediaId: { type: 'string', required: true, description: 'Imported audio ID.' },
      action: { type: 'string', required: true, enum: ['bind', 'primary', 'remove'] },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        voices: { type: 'array', required: true, items: { type: 'string' } }, summary: { type: 'string', required: true },
      } },
      render: (_args, value) => huaToolText(value.summary),
    },
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const id = assetId(ctx, scope, args.ref)
        const media = MediaObjectIdSchema.safeParse(args.mediaId)
        if (!media.success) throw new AssetError('HUA_ASSET_MEDIA_INVALID')
        const voices = ctx.storyAssets.changeVoice(id, media.data, args.action)
        return Promise.resolve({ voices: [...voices], summary: voices.length ? '角色声音（主声音在前）：' + voices.join('、') : '已移除角色声音' })
      } catch (error) {
        throw serviceFailure(error, 'asset_voice')
      }
    },
  }))

  register(defineHuaTool({
    name: 'asset_attach_image',
    description: 'Attach an already imported image to a story asset or one of its states. Use media_view to inspect imported images first. This changes an asset draft and does not generate media.',
    hua: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'story-assets', 'image'], produces: ['story-asset-image'] },
    parameters: {
      ref: { type: 'string', required: true, description: 'An asset or state reference. An asset reference attaches to its default state.' },
      mediaId: { type: 'string', required: true, description: 'ID of an image already imported into Hua.' },
      caption: { type: 'string', description: 'Optional short image caption.' },
      isPrimary: { type: 'boolean', description: 'Whether this should be the primary image for the selected state.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: false, properties: {
        ref: { type: 'string', required: true }, assetRef: { type: 'string', required: true },
        mediaId: { type: 'string', required: true }, summary: { type: 'string', required: true },
      } },
      render: (_args, value) => huaToolText(value.summary),
      presentationMeta: (_args, value) => changedMeta('attach_image', { ref: value.ref, assetRef: value.assetRef, mediaId: value.mediaId }),
    },
    execute(args, exec) {
      try {
        const scope = scopeFor(ctx, agentFor(exec))
        const parsedMediaId = MediaObjectIdSchema.safeParse(args.mediaId)
        if (!parsedMediaId.success) throw invalidImage()
        const target = resolve(ctx, scope, args.ref)
        if (target.kind === 'image') {
          throw new AssetToolError('HUA_ASSET_REF_INVALID', 'Use an asset reference from asset_list or a state reference from asset_read, not an image reference.')
        }
        const media = ctx.mediaStore.get(parsedMediaId.data)
        if (media?.status !== 'ready' || !media.mime.startsWith('image/')) throw invalidImage()
        const asset = ctx.storyAssets.get(target.assetId)
        const variantId = target.kind === 'asset' ? asset.defaultVariantId : target.variantId
        const image = ctx.storyAssets.addImage(variantId, parsedMediaId.data, {
          ...(args.caption === undefined ? {} : { caption: args.caption }),
          ...(args.isPrimary === undefined ? {} : { isPrimary: args.isPrimary }),
        })
        return Promise.resolve({ ref: image.refKey, assetRef: asset.refKey, mediaId: image.mediaId, summary: `已将图片 ${image.refKey} 添加到 ${assetNames(ctx.storyAssets.list(scope)).display(`@${asset.refKey}`)}。` })
      } catch (error) {
        throw serviceFailure(error, 'asset_attach_image')
      }
    },
  }))
}
