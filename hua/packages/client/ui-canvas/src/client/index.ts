import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { Surface } from './surface.tsx'
import type { Actions } from './sync.ts'

const en = {
  preview: 'Node preview', mock: 'Simulation · temporary data', close: 'Close', image: 'Generate image', upload: 'Upload',
  prompt: 'Prompt', model: 'Model', run: 'Run', advanced: 'Advanced', remove: 'Remove', cancel: 'Cancel',
  invalidParameter: 'Choose a valid value for this model.', invalid: 'Choose a valid PNG, JPEG or WebP image.', simulate: 'Fail next run', running: 'Generating…', queued: 'Queued', downloading: 'Preparing result…', cancelled: 'Cancelled', unknown: 'Needs confirmation',
  taskError: 'Simulated generation failed. Try again.', succeeded: 'Completed', versions: 'Versions', body: 'Text content',
  ratio: 'Aspect ratio', steps: 'Steps', seed: 'Seed', enhance: 'Enhance', negative: 'Negative prompt', missing: 'Enter a prompt.',
  add: 'Add text', title: 'Text', fit: 'Fit view', loading: 'Opening canvas…',
  empty: 'Add a text node to begin.', offline: 'Canvas disconnected.', retry: 'Reconnect',
  failed: 'Could not save the change.', input: 'Text for a new node', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
}
const zh: Record<keyof typeof en, string> = {
  preview: '节点预览', mock: '模拟模式 · 数据仅本次有效', close: '关闭', image: '生成图片', upload: '上传',
  prompt: '提示词', model: '模型', run: '运行', advanced: '高级参数', remove: '移除', cancel: '取消',
  invalidParameter: '请输入此模型支持的值。', invalid: '请选择有效的 PNG、JPEG 或 WebP 图片。', simulate: '模拟下次运行失败', running: '生成中…', queued: '排队中', downloading: '正在准备结果…', cancelled: '已取消', unknown: '等待确认',
  taskError: '模拟生成失败，请重试。', succeeded: '已完成', versions: '版本', body: '正文',
  ratio: '画幅', steps: '步数', seed: '种子', enhance: '增强', negative: '反向提示词', missing: '请输入提示词。',
  add: '添加文本', title: '文本', fit: '适应视图', loading: '正在打开画布…',
  empty: '添加文本节点以开始创作。', offline: '画布连接已断开。', retry: '重新连接',
  failed: '无法保存更改。', input: '新节点文本', zoomIn: '放大', zoomOut: '缩小',
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { huaFlow: keyof typeof en }
}

export const inject = ['slots', 'locale', 'remote', 'remote.canvas']

/** Install the text graph in the active canvas workspace. */
export function apply(ctx: Context): void {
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
  }
  ctx.slots.inject('hua.canvas.surface', () => ctx.slots.register({
    name: 'hua.canvas.surface', locale: 'huaFlow', inject: () => ({ actions }),
  }, Surface))
}
