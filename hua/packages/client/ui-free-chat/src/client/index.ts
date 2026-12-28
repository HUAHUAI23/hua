/** Client plugin registering the template menu and inline fields. */

import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import freeChatRemote from '@hua/free-chat/remote'
import promptPresetsRemote from '@hua/prompt-presets/remote'
import type {} from '@deepseek-ai/dsh-client-ui-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { templateSource, type StartTemplate } from './domain.ts'
import { TemplateDock } from './TemplateDock.tsx'
import { en, zh, type FreeChatLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { 'hua.freeChat': FreeChatLocaleKey }
}

const NS = 'hua.freeChat'

/** Required Client services for slot registration, localization, and Host remotes. */
export const inject = ['slots', 'locale', 'remote']

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) {
    const error = new Error(result.error.message) as Error & { code?: string }
    error.code = result.error.code
    throw error
  }
  return result.value
}

/**
 * Mount the free-chat and prompt-preset remotes and register the template menu and inline fields.
 * @param ctx - Client Cordis context.
 * @returns Cleanup releasing mounted remote descriptors.
 */
export async function apply(ctx: Context): Promise<() => Promise<void>> {
  const disposeFreeChat = await ctx.remote.$mount(freeChatRemote)
  try {
    const disposePresets = await ctx.remote.$mount(promptPresetsRemote)
    try {
      ctx.inject(['remote.freeChat', 'remote.promptPresets'], register)
      return async () => {
        await Promise.all([disposeFreeChat(), disposePresets()])
      }
    } catch (error) {
      await disposePresets()
      throw error
    }
  } catch (error) {
    await disposeFreeChat()
    throw error
  }
}

function register(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'hua-ui-free-chat: locales')
  const t = ctx.locale.bind(NS)
  const editors = new Map<string, StartTemplate>()
  const source = templateSource(() => ctx.remote.promptPresets.list(undefined).then(unwrap), () => t('templates'), editors)
  ctx.inject(['inputTriggers'], scope => {
    scope.effect(() => scope.inputTriggers.registerSource(source), 'hua-ui-free-chat: templates')
  })
  const props = {
    editors, t,
    binding: async (id: SessionId) => unwrap(await ctx.remote.freeChat.getBinding(id)).preset?.text,
    clear: async (id: SessionId) => { unwrap(await ctx.remote.freeChat.setPreset(id, null)) },
    focus: (id: SessionId) => {
      const session = ctx.get('sessions')?.binding(id)
      if (session) ctx.get('conversation')?.input.for(session.ctx).focus()
    },
  }
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'hua-template-fields', order: 10,
    inject: () => props,
  }, input => createElement(TemplateDock, {
    ...props, key: input.session.sessionId, id: input.session.sessionId, inputActions: input.inputActions,
    disabled: input.useInput(state => state.phase !== 'plain'),
  })))
}
