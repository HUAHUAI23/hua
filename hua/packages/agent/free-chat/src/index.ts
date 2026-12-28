/** 预设随 Session 日志恢复，资料清单按本次请求的工作区生成。 */
import type { Context } from '@deepseek-ai/cordis'
import type { PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/dsh-working-directory'
import Schema from '@deepseek-ai/schemastery'
import type { CollectionId, EntryId } from '@hua/knowledge'
import type { PromptPresetId } from '@hua/prompt-presets'
import { z } from 'zod'
import { checkPreset, prepareContext } from './context.ts'
import type { FreeChat, FreeChatBinding, PresetSelection } from './types.ts'

export type { FreeChat, FreeChatBinding, PresetSelection } from './types.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'hua-free-chat': {
      kind: 'hua-free-chat'
      form: 'snapshot'
      sections: readonly { name: string; text: string }[]
      presetId: PromptPresetId | null
      collectionId: CollectionId | null
      entryIds: readonly EntryId[]
    }
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { freeChat: FreeChat }
}

declare module '@deepseek-ai/dsh-session/types' {
  interface IgnorableSessionEventMap {
    'hua/free-chat-binding': true
  }
  interface SessionEventMap {
    /** 完整替换本会话的选择。实际模型输入由 user/message 单独记录。 */
    'hua/free-chat-binding': { sessionId: SessionId; binding: FreeChatBinding }
  }
}

export const name = 'hua-free-chat'
export const inject = ['agents', 'sessionProjections', 'knowledge', 'promptPresets', 'tokenMeter']

/** 每个用户输入 Step 共用的消息预算。 */
export const Config = Schema.object({
  maxTokens: Schema.natural().min(1).max(16_384).default(2048),
})
export type Config = ReturnType<typeof Config>

const stateSchema = z.object({
  sessionId: z.string(),
  binding: z.object({
    collectionId: z.string().transform(brandString<CollectionId>).nullable(),
    preset: z.object({ id: z.string().transform(brandString<PromptPresetId>), text: z.string() }).nullable(),
  }),
})

/** 注册当前选择的 Host 投影。
 * @param ctx - 提供会话和本地内容服务的 Host。
 * @param config - 消息预算。
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  const handle = await ctx.sessionProjections.register({
    key: 'huaFreeChat',
    stateVersion: 1,
    stateSchema,
    init: header => ({ sessionId: header.id, binding: { collectionId: null, preset: null } }),
    apply: (state, event) => event.type === 'hua/free-chat-binding' && event.data.sessionId === state.sessionId
      ? event.data : state,
  })
  ctx.fiber.assertActive()
  // 历史日志保留原集合 ID，恢复对话只继承预设。
  const read = (session: Session) => ({ collectionId: null, preset: handle.stateOf(session).binding.preset })
  new FreeChatController(ctx, read, config.maxTokens)
  ctx.on('agent/pre-step', async ({ agent, signal }, next): Promise<PreStepDecision> => {
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted) return decision
    const index = decision.messages.findLastIndex(message => message.source.kind === 'user')
    if (index < 0) return decision
    const working = ctx.get('workingDirectory')
    const workspace = working?.environment(agent.session) ? undefined : working?.get(agent.session) ?? agent.session.header.cwd
    const catalog = workspace ? await ctx.knowledge.catalog(workspace, signal) : { files: [], truncated: false }
    signal.throwIfAborted()
    const context = prepareContext(ctx, read(agent.session), catalog, config.maxTokens)
    if (!context) return decision
    return { ...decision, messages: decision.messages.toSpliced(index + 1, 0, context) }
  }, { prepend: true })
}

/** 预设渲染和预算检查通过后才写入日志。 */
export class FreeChatController extends TypertRemoteService implements FreeChat {
  constructor(
    ctx: Context,
    private readonly read: (session: Session) => FreeChatBinding,
    private readonly maxTokens: number,
  ) {
    super(ctx, 'freeChat')
  }

  private session(id: SessionId): Session {
    const agent = this.ctx.agents.get(id)
    if (!agent) throw new HarnessError('请先打开要配置的会话。', 'HUA_FREE_CHAT_NOT_OPEN')
    return agent.session
  }

  @Remote
  getBinding(sessionId: SessionId): FreeChatBinding {
    return this.read(this.session(sessionId))
  }

  @Remote
  setPreset(sessionId: SessionId, selection: PresetSelection | null): FreeChatBinding {
    const session = this.session(sessionId)
    const preset = selection === null ? null : {
      id: selection.id, text: this.ctx.promptPresets.render(selection.id, selection.values),
    }
    const binding = { ...this.read(session), preset }
    checkPreset(this.ctx, binding, this.maxTokens)
    return save(session, binding)
  }
}

function save(session: Session, binding: FreeChatBinding): FreeChatBinding {
  return session.append('hua/free-chat-binding', { sessionId: session.id, binding }, { ignorable: true }).data.binding
}
