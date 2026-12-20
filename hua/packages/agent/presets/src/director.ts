/** 导演预设的工具注册、模型发现和执行权限。 */
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import Schema from '@deepseek-ai/schemastery'
import type { HuaToolDefinition, HuaToolMetadata } from '@hua/agent-kit'
import type {} from '@hua/canvas'
import { MediaObjectIdSchema } from '@hua/contracts'
import type {} from '@hua/media-store'
import type {} from '@hua/story-assets'

export const name = 'hua-director-tools'
export const inject = ['tools', 'huaTools', 'canvas', 'mediaStore', 'storyAssets']
export const Config = Schema.object({
  autonomy: Schema.union(['read_only', 'ask_every_time']).required(),
})

type Registry = Parameters<Context['tools']['setRoot']>[0]
type Tool = NonNullable<ReturnType<Registry['get']>>
type Rule = Pick<HuaToolMetadata, 'sideEffect' | 'kind'>
const read = { sideEffect: 'read', kind: 'instant' } as const
const draft = { sideEffect: 'draft', kind: 'instant' } as const
const spend = { sideEffect: 'spend', kind: 'job' } as const
const required = new Map<string, Rule>([
  ['skill', read], ['canvas_read', read], ['media_view', read],
  ['asset_list', read], ['asset_read', read], ['doc_list', read], ['doc_read', read],
  ['chain_list', read], ['chain_read', read], ['flow_status', read], ['task_status', read], ['compose_status', read],
  ['canvas_add_nodes', draft], ['canvas_update_node', draft],
  ['asset_upsert', draft], ['asset_attach_image', draft], ['doc_create', draft], ['doc_save', draft],
  ['chain_compile', draft], ['chain_apply', draft], ['chain_cancel', draft], ['task_cancel', draft], ['compose_cancel', draft],
  ['compose_final_cut', { sideEffect: 'draft', kind: 'job' }],
  ['generate_image', spend], ['generate_video', spend], ['chain_run', spend], ['flow_run', spend],
])
// 工作台按 Host 的 playbooks 服务动态注册，只开放查询与交接。
const rules = new Map<string, Rule>([...required, ['playbook_read', read], ['playbook_handoff', read]])
const native = new Set(['skill', 'canvas_read', 'canvas_add_nodes', 'canvas_update_node'])

function matches(tool: Tool, rule: Rule): boolean {
  if (!('hua' in tool)) return native.has(tool.name)
  const { hua } = tool as HuaToolDefinition
  return hua.kind === rule.kind && hua.sideEffect === rule.sideEffect
}

function canUseMedia(ctx: Context, sessionId: SessionId | undefined, args: unknown): boolean {
  if (!sessionId || !args || typeof args !== 'object' || !('mediaId' in args)) return false
  const parsed = MediaObjectIdSchema.safeParse(args.mediaId)
  if (!parsed.success) return false
  const mediaId = parsed.data
  const id = ctx.canvas.canvasForSession(sessionId)
  if (!id) return false
  const canvas = ctx.canvas.get(id)
  if (canvas.sessionId !== sessionId || canvas.id !== id) return false
  if (canvas.projectId) return ctx.mediaStore.projectAccess(canvas.projectId, mediaId)

  // 独立画布没有项目归属，只接受本画布仍在使用的素材。
  for (const { data } of ctx.canvas.read(id).nodes) {
    if (data.nodeType === 'local_upload' && data.media?.mediaObjectId === mediaId) return true
    if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') continue
    if (data.mediaView.versions.some(version => version.mediaIds.includes(mediaId))) return true
    if (Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
      source.type === 'media_object' && source.mediaObjectId === mediaId))) return true
  }
  return ctx.storyAssets.list({ kind: 'canvas', id }).some(asset =>
    ctx.storyAssets.get(asset.id).images.some(image => image.mediaId === mediaId))
}

/** @param ctx - 预设版本独占的工具作用域。
 * @param config - Host 允许的最高自主度。
 */
export function apply(ctx: Context, config: ReturnType<typeof Config>): void {
  const preset = scopeOf(ctx)
  if (!preset) throw new Error('hua-director requires a preset scope')
  const readOnly = config.autonomy === 'read_only'
  let source: Pick<Registry, 'get' | 'getAll'> | undefined
  const registered = (name: string, rule: Rule) => {
    const tool = source?.get(name, preset)
    return tool && tool !== source?.get(name) && matches(tool, rule) ? tool : undefined
  }

  // 预设与 Agent 可分别注册同名工具。只放行预设自身注册、且 Agent 仍可见的同一个定义。
  const singleNode = new WeakMap<Tool, Tool>()
  const root: Registry = {
    register() { throw new Error('Register director tools through ctx.tools') },
    include(registry) {
      source = registry
      return () => { source = undefined }
    },
    get(name, scope) {
      const rule = rules.get(name)
      if (!rule || (readOnly && rule.sideEffect !== 'read')) return
      const tool = registered(name, rule)
      if (!tool || source?.get(name, scope) !== tool) return
      if (name !== 'flow_run') return tool
      let entry = singleNode.get(tool)
      if (!entry) {
        entry = {
          ...tool,
          description: '估价并经逐次审批后运行当前画布的单个生成节点。禁止批量提交。用 flow_status 核实结果，勿自动重试。',
          parameters: {
            type: 'object', properties: { nodeId: { type: 'string' } }, required: ['nodeId'], additionalProperties: false,
          },
        }
        singleNode.set(tool, entry)
      }
      return entry
    },
    getAll(scope) {
      return [...rules.keys()].flatMap(name => this.get(name, scope) ?? [])
    },
  }
  ctx.tools.setRoot(root)

  // Loader 会在绑定前重新检查依赖。Agent 自己的 deny 不影响预设的完整性。
  let release: (() => void) | undefined
  function refresh() {
    const ready = [...required].every(([key, rule]) => registered(key, rule))
    if (ready) release ??= ctx.provide('huaDirectorTools', true)
    else if (release) {
      release()
      release = undefined
    }
  }
  ctx.on('tools/change', refresh)
  refresh()

  const confirmed = new WeakSet<object>()
  const denied = {
    reason: '导演仅能逐次估价并审批单次调用。请检查本次授权，勿自动重试。',
    info: { name: 'HuaSpendError', code: 'HUA_SPEND_NOT_APPROVED' },
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.definition || rules.get(exec.name)?.sideEffect !== 'spend') return next()
    if (exec.name === 'flow_run' && (!exec.arguments || typeof exec.arguments !== 'object'
      || !('nodeId' in exec.arguments) || Object.keys(exec.arguments).length !== 1)) {
      return { kind: 'deny', ...denied }
    }
    // POL 仍负责报价、预算与批准后复核。导演不能继承通用助手的自动放行或同类授权。
    const stop = ctx.on('approval/request', async (request, answer) => {
      const result = await answer()
      if (request.agent !== exec.agent || request.callId !== exec.callId
        || request.toolName !== exec.name || request.signal !== exec.signal) return result
      // POL 的网关还可返回同类授权。限制为当前调用后再交给 POL，防止写入会话授权。
      const raw = result as ApprovalOutcome | 'allowed-session'
      if (raw !== 'allowed-once' && raw !== 'allowed-session') return raw
      confirmed.add(exec)
      return 'allowed-once'
    }, { prepend: true })
    try {
      return await next()
    } finally {
      stop()
    }
  }, { prepend: true })
  ctx.tools.guard(exec => {
    if (!exec.definition) return
    if (root.get(exec.name, exec.agent) !== exec.definition) return '导演工具不可用，请检查当前会话权限。'
    if ((exec.name === 'media_view' || exec.name === 'asset_attach_image')
      && !canUseMedia(ctx, exec.agent?.session.id, exec.arguments)) {
      return {
        reason: '当前作品无权使用该媒体。请选择已关联到当前作品的素材。',
        info: { name: 'HuaDirectorError', code: 'HUA_DIRECTOR_MEDIA_DENIED' },
      }
    }
    if (rules.get(exec.name)?.sideEffect === 'spend' && !confirmed.has(exec)) return denied
  })
}
