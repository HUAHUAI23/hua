import './theme.css'
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { HuaBrandMark, HuaBrandName } from './Brand.tsx'

/** Required service is the Client slot registry. */
export const inject = ['slots']

/**
 * Fill the sidebar and empty-session brand slots with Hua-owned artwork.
 * @param ctx - Client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.slots.inject('sidebar.brand.mark', () =>
    ctx.slots.inject('sidebar.brand.name', () =>
      ctx.slots.inject('conversation.hero.brand.mark', function* () {
        yield ctx.slots.register({ name: 'sidebar.brand.mark' }, HuaBrandMark)
        yield ctx.slots.register({ name: 'sidebar.brand.name' }, HuaBrandName)
        yield ctx.slots.register({ name: 'conversation.hero.brand.mark' }, HuaBrandMark)
      })))
}
