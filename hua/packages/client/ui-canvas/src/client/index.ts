import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@hua/ui-layout/client'
import type {} from '@hua/canvas-yjs/remote'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { Surface } from './surface.tsx'
import type { Actions } from './sync.ts'

const en = {
  add: 'Add text', title: 'Text', fit: 'Fit view', loading: 'Opening canvas…',
  empty: 'Add a text node to begin.', offline: 'Canvas disconnected.', retry: 'Reconnect',
  failed: 'Could not save the change.', input: 'Text for a new node', zoomIn: 'Zoom in', zoomOut: 'Zoom out',
}
const zh: Record<keyof typeof en, string> = {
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
