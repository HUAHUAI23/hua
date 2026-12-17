/** 自由对话绑定随 Session 日志恢复，派生会话不继承检索权限。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { HarnessError } from '@deepseek-ai/dsh-error'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-projection'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type { CollectionId } from '@hua/knowledge'
import type { PromptPresetId } from '@hua/prompt-presets'
import { z } from 'zod'
import type { FreeChat, FreeChatBinding, PresetSelection } from './types.ts'

export type { FreeChat, FreeChatBinding, PresetSelection } from './types.ts'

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
export const inject = ['agents', 'sessionProjections', 'knowledge', 'promptPresets']

const stateSchema = z.object({
  sessionId: z.string(),
  binding: z.object({
    collectionId: z.string().transform(brandString<CollectionId>).nullable(),
    preset: z.object({ id: z.string().transform(brandString<PromptPresetId>), text: z.string() }).nullable(),
  }),
})

/** 注册当前选择的 Host 投影。
 * @param ctx - 提供会话和本地内容服务的 Host。
 */
export async function apply(ctx: Context): Promise<void> {
  const handle = await ctx.sessionProjections.register({
    key: 'huaFreeChat',
    stateVersion: 1,
    stateSchema,
    init: header => ({ sessionId: header.id, binding: { collectionId: null, preset: null } }),
    apply: (state, event) => event.type === 'hua/free-chat-binding' && event.data.sessionId === state.sessionId
      ? event.data : state,
  })
  new FreeChatController(ctx, session => handle.stateOf(session).binding)
}

/** 只有通过集合检查或预设渲染的选择才写入日志。 */
export class FreeChatController extends TypertRemoteService implements FreeChat {
  constructor(ctx: Context, private readonly read: (session: Session) => FreeChatBinding) {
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
  setCollection(sessionId: SessionId, collectionId: CollectionId | null): FreeChatBinding {
    const session = this.session(sessionId)
    if (collectionId !== null && !this.ctx.knowledge.listCollections().some(item => item.id === collectionId)) {
      throw new HarnessError('知识库不存在，请重新选择。', 'HUA_FREE_CHAT_COLLECTION_NOT_FOUND')
    }
    return save(session, { ...this.read(session), collectionId })
  }

  @Remote
  setPreset(sessionId: SessionId, selection: PresetSelection | null): FreeChatBinding {
    const session = this.session(sessionId)
    const preset = selection === null ? null : {
      id: selection.id, text: this.ctx.promptPresets.render(selection.id, selection.values),
    }
    return save(session, { ...this.read(session), preset })
  }
}

function save(session: Session, binding: FreeChatBinding): FreeChatBinding {
  return session.append('hua/free-chat-binding', { sessionId: session.id, binding }, { ignorable: true }).data.binding
}
