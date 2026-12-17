import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/ui-media/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import imageRemote from '@hua/ui-canvas/remote'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import {
  NodeUiRegistry,
  defaultMediaUrlFor,
  type CanvasInspectorProps,
  type CanvasMediaVariant,
  type CanvasNodeRuntimeState,
  type CanvasNodeUiProps,
  type CanvasTranslate,
  type HandleSpec,
  type NodeUiDefinition,
} from './node-registry.ts'
import {
  CanvasNodeProvider,
  RegisteredNodeView,
  TextNodeCard,
  buildNodeTypes,
  createDefaultNodeUiRegistry,
  textNodeDefinition,
  type CanvasNodeContextValue,
} from './node-renderer.tsx'
import {
  VideoGenerationCard,
  formatVideoDuration,
  resolveVideoMediaId,
  summarizePrompt,
  videoNodeDefinition,
} from './video-node.tsx'
import {
  CANVAS_NODE_REFERENCE_SOURCE,
  CANVAS_NODE_USER_TEXT_RULE_ID,
  CanvasNodeReference,
  canvasNodeReferenceRule,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
  normalizeCanvasNodeTitle,
  parseCanvasNodeMention,
  toCanvasNodeReferenceInsert,
  type CanvasNodeMentionMatch,
  type CanvasNodeMentionTarget,
  type CanvasNodeReferenceData,
  type CanvasNodeTriggerSourceOptions,
} from './node-reference.tsx'
import type { Images } from './preview-host.ts'
import { Surface } from './surface.tsx'
import type { Actions } from './sync.ts'

export {
  CANVAS_NODE_REFERENCE_SOURCE,
  CANVAS_NODE_USER_TEXT_RULE_ID,
  CanvasNodeReference,
  canvasNodeReferenceRule,
  createCanvasNodeTriggerSource,
  extractCanvasNodeMentions,
  formatCanvasNodeMention,
  normalizeCanvasNodeTitle,
  parseCanvasNodeMention,
  toCanvasNodeReferenceInsert,
  NodeUiRegistry,
  defaultMediaUrlFor,
  CanvasNodeProvider,
  RegisteredNodeView,
  TextNodeCard,
  buildNodeTypes,
  createDefaultNodeUiRegistry,
  textNodeDefinition,
  VideoGenerationCard,
  formatVideoDuration,
  resolveVideoMediaId,
  summarizePrompt,
  videoNodeDefinition,
}
export type {
  CanvasInspectorProps,
  CanvasMediaVariant,
  CanvasNodeContextValue,
  CanvasNodeMentionMatch,
  CanvasNodeMentionTarget,
  CanvasNodeReferenceData,
  CanvasNodeRuntimeState,
  CanvasNodeTriggerSourceOptions,
  CanvasNodeUiProps,
  CanvasTranslate,
  HandleSpec,
  NodeUiDefinition,
}

const en = {
  preview: 'Node preview', temporary: 'Preview drafts are temporary', noModel: 'No image model available.', close: 'Close', image: 'Generate image', upload: 'Upload',
  prompt: 'Prompt', model: 'Model', run: 'Run', remove: 'Remove', cancel: 'Cancel',
  invalid: 'Choose a valid PNG, JPEG or WebP image.', submitting: 'Submitting…', running: 'Generating…', queued: 'Queued', downloading: 'Preparing result…', cancelled: 'Cancelled', unknown: 'Needs confirmation',
  taskError: 'Generation failed. Check your connection and try again.', succeeded: 'Completed', versions: 'Versions', body: 'Text content',
  size: 'Image size', quality: 'Quality', missing: 'Enter a prompt.',
  add: 'Add text', title: 'Text', fit: 'Fit view', loading: 'Opening canvas…',
  empty: 'Add a text node to begin.', offline: 'Canvas disconnected.', retry: 'Reconnect',
  failed: 'Could not save the change.', input: 'Text for a new node', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
  agentBadge: 'Agent', planBadge: 'Plan',
  agentCreated: 'Created by Agent', agentModified: 'Modified by Agent',
  planCreated: 'Created by Plan', planModified: 'Modified by Plan',
  sourceConversation: 'Conversation', sourceToolCall: 'Tool call', sourcePlanRun: 'Plan run',
  locateConversation: 'Locate in conversation',
  locatingConversation: 'Locating…',
  locateNotFound: 'Could not find the source message in the conversation.',
  locateSessionFailed: 'Could not open the source conversation.',
  noModelSelected: 'No model selected', videoEmpty: 'No video output yet',
  videoPromptEmpty: 'No prompt yet', videoFailed: 'Video generation failed',
  videoPosterUnavailable: 'Poster preview unavailable',
  sendToAgent: 'Send to Agent', mentionThisOnly: 'Mention this node only',
  nodeContextMenu: 'Node actions', selectionActions: 'Selected node actions',
  selectedCount: 'nodes selected',
  referenceFailed: 'Could not insert node reference into the conversation.',
}
const zh: Record<keyof typeof en, string> = {
  preview: '节点预览', temporary: '预览草稿仅本次有效', noModel: '暂无可用的图片模型。', close: '关闭', image: '生成图片', upload: '上传',
  prompt: '提示词', model: '模型', run: '运行', remove: '移除', cancel: '取消',
  invalid: '请选择有效的 PNG、JPEG 或 WebP 图片。', submitting: '正在提交…', running: '生成中…', queued: '排队中', downloading: '正在准备结果…', cancelled: '已取消', unknown: '等待确认',
  taskError: '生成失败，请检查模型连接后重试。', succeeded: '已完成', versions: '版本', body: '正文',
  size: '图片尺寸', quality: '质量', missing: '请输入提示词。',
  add: '添加文本', title: '文本', fit: '适应视图', loading: '正在打开画布…',
  empty: '添加文本节点以开始创作。', offline: '画布连接已断开。', retry: '重新连接',
  failed: '无法保存更改。', input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
  agentBadge: 'Agent', planBadge: '计划',
  agentCreated: '由 Agent 创建', agentModified: '由 Agent 修改',
  planCreated: '由计划创建', planModified: '由计划修改',
  sourceConversation: '对话', sourceToolCall: '工具调用', sourcePlanRun: '计划运行',
  locateConversation: '定位到对话消息',
  locatingConversation: '正在定位…',
  locateNotFound: '未在对话中找到对应消息。',
  locateSessionFailed: '无法打开来源对话。',
  noModelSelected: '未选择模型', videoEmpty: '暂无视频输出',
  videoPromptEmpty: '暂无提示词', videoFailed: '视频生成失败',
  videoPosterUnavailable: '封面预览不可用',
  sendToAgent: '交给 Agent', mentionThisOnly: '仅 @ 引用此节点',
  nodeContextMenu: '节点操作', selectionActions: '选中节点操作',
  selectedCount: '个已选节点',
  referenceFailed: '无法将节点引用插入对话输入框。',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaFlow: keyof typeof en }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    canvasNodeUi: CanvasNodeUiService
  }
}

/** Client service exposing the shared NodeUiRegistry so built-in and B7 plugins can register nodes via ctx.effect(). */
export class CanvasNodeUiService extends Service {
  readonly registry: NodeUiRegistry

  constructor(ctx: Context) {
    super(ctx, 'canvasNodeUi')
    this.registry = createDefaultNodeUiRegistry()
  }

  /** Register a node UI definition and return its disposer. */
  register(definition: NodeUiDefinition): () => void {
    return this.registry.register(definition)
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw new Error(result.error.message)
  return result.value
}

/** Mount image commands and the shared node UI registry for the lifetime of the canvas surface. */
export async function apply(ctx: Context) {
  ctx.plugin(CanvasNodeUiService)
  const dispose = await ctx.remote.$mount(imageRemote)
  ctx.inject(['remote.canvasImages', 'canvasNodeUi'], register)
  return dispose
}

function register(ctx: Context) {
  const images: Images = {
    models: () => ctx.remote.canvasImages.models().then(unwrap),
    run: request => ctx.remote.canvasImages.run(request).then(unwrap),
    read: target => ctx.remote.canvasImages.read(target).then(unwrap),
  }
  ctx.effect(() => ctx.locale.register('huaFlow', { en, zh }), 'canvas dictionaries')
  const reset = new Set<() => void>()
  ctx.on('connection/reset', () => { for (const listener of reset) listener() })
  const actions: Actions = {
    changed: id => { ctx.emit('hua/canvas/changed', id) },
    snapshot: (canvasId, vector) => ctx.remote.canvas.snapshot({ canvasId }, vector),
    follow: (canvasId, seq, signal) => ctx.remote.canvas.follow({ canvasId }, seq, signal),
    edit: (canvasId, edit) => ctx.remote.canvas.edit({ canvasId }, edit),
    onReset: listener => {
      reset.add(listener)
      return () => { reset.delete(listener) }
    },
    locateConversation: async target => {
      const handled = ctx.bail('hua/canvas/locate-conversation', target)
      if (handled) return await handled
      if (typeof document !== 'undefined') {
        const selectors: string[] = []
        const escape = (value: string) => (
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(value)
            : value.replace(/["\\]/g, '\\$&')
        )
        if (target.callId) {
          const escaped = escape(target.callId)
          selectors.push(
            `[data-call-id="${escaped}"]`,
            `[data-chat-call-id="${escaped}"]`,
            `[data-chat-anchor-key="call:${escaped}"]`,
            `[title="${escaped}"]`,
          )
        }
        if (target.planRunId) {
          const escaped = escape(target.planRunId)
          selectors.push(
            `[data-plan-card="${escaped}"]`,
            `[data-plan-run-id="${escaped}"]`,
            `[data-run-id="${escaped}"]`,
            `[title="${escaped}"]`,
          )
        }
        if (selectors.length) {
          const element = document.querySelector(selectors.join(', '))
          if (element instanceof HTMLElement) {
            if (typeof element.scrollIntoView === 'function') {
              element.scrollIntoView({ behavior: 'smooth', block: 'center' })
            }
            return { ok: true }
          }
        }
      }
      return { ok: false, reason: 'not-found' }
    },
    openMedia: request => {
      const media = ctx.get('huaMedia')
      if (media) {
        media.open(request)
        return true
      }
      ctx.emit('hua/media/open', request)
      return false
    },
    referenceNodes: async request => {
      const handled = ctx.bail('hua/canvas/reference-nodes', request)
      if (handled) return await handled
      return { ok: false, reason: 'no-handler' }
    },
  }
  ctx.inject(['inputTriggers'], scope => {
    scope.effect(
      () => scope.inputTriggers.registerSource(createCanvasNodeTriggerSource()),
      'ui-canvas: @ canvas node reference source',
    )
  })
  ctx.inject(['uiConversation', 'slots'], scope => {
    scope.effect(
      () => scope.uiConversation.userText.register(canvasNodeReferenceRule),
      'ui-canvas: userText canvasNode rule',
    )
    scope.slots.inject('conversation.user.text.node', () => scope.slots.register({
      name: 'conversation.user.text.node',
      key: CANVAS_NODE_USER_TEXT_RULE_ID,
      priority: 100,
    }, CanvasNodeReference))
  })
  const registry = ctx.canvasNodeUi.registry
  ctx.slots.inject('hua.canvas.surface', () => ctx.slots.register({
    name: 'hua.canvas.surface', locale: 'huaFlow', inject: () => ({ actions, images, registry }),
  }, Surface))
}
