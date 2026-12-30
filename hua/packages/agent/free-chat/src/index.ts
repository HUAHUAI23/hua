/** 资料清单按本次请求的工作区生成。 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-working-directory'
import Schema from '@deepseek-ai/schemastery'
import { prepareContext } from './context.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hua-free-chat': {
      kind: 'hua-free-chat'
      form: 'snapshot'
      sections: readonly { name: string; text: string }[]
    }
  }
}

export const name = 'hua-free-chat'
export const inject = ['agents', 'knowledge', 'tokenMeter']

/** 每个用户输入 Step 共用的消息预算。 */
export const Config = Schema.object({
  maxTokens: Schema.natural().min(1).max(16_384).default(2048),
})
export type Config = ReturnType<typeof Config>

/** 在已接纳的用户输入之后附加工作区知识库清单。
 * @param ctx - 提供会话和本地内容服务的 Host。
 * @param config - 消息预算。
 */
export function apply(ctx: Context, config: Config): void {
  ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const index = decision.messages.findLastIndex(message => message.source.kind === 'user')
    if (index < 0) return decision
    const working = ctx.get('workingDirectory')
    const workspace = working?.environment(agent.session) ? undefined : working?.get(agent.session) ?? agent.session.header.cwd
    const catalog = workspace ? await ctx.knowledge.catalog(workspace, signal) : { files: [], truncated: false }
    signal.throwIfAborted()
    const context = prepareContext(ctx, catalog, config.maxTokens)
    if (!context) return decision
    return { ...decision, messages: decision.messages.toSpliced(index + 1, 0, context) }
  }, { prepend: true })
}
