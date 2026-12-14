import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import { CanvasAddedCard } from './CanvasAddedCard.tsx'
import { CanvasReadCard } from './CanvasReadCard.tsx'
import { CanvasUpdatedCard } from './CanvasUpdatedCard.tsx'
import { en, zh } from './strings.ts'

export const inject = ['locale', 'slots']

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { canvasTool: keyof typeof zh }
}

/** Register the localized canvas-add result card. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('canvasTool', { en, zh }), 'hua-tool-canvas: copy')
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'canvas_add_nodes', locale: 'canvasTool' },
    CanvasAddedCard,
  )), 'hua-tool-canvas: canvas_add_nodes card')
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'canvas_read', locale: 'canvasTool' },
    CanvasReadCard,
  )), 'hua-tool-canvas: canvas_read card')
  ctx.effect(() => ctx.slots.inject('tool.call.toolview', () => ctx.slots.register(
    { name: 'tool.call.toolview', key: 'canvas_update_node', locale: 'canvasTool' },
    CanvasUpdatedCard,
  )), 'hua-tool-canvas: canvas_update_node card')
}
