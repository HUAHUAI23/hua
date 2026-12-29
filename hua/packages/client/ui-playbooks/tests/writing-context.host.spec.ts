/** 交接使用作者发送要求时可用的定稿。 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { uuidv7 } from '@hua/ids'
import type { ScriptId, StageId, StepId } from '@hua/playbooks/types'
import { expect, it } from 'vitest'
import { WritingContext } from '../src/index.ts'

it('WritingContext 在入队时附带有效定稿快照，作品读取失败时保留位置快照', async () => {
  const ctx = new Context()
  const sessionId = brandString<SessionId>('session-writing')
  const scriptId = brandString<ScriptId>(uuidv7())
  const ep1Doc = uuidv7()
  let throwOnRead = false
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', { registerService: () => () => {} })
  ctx.provide('typertGateway', { register: () => () => {} })
  ctx.provide('agents', {})
  ctx.provide('playbooks', {
    read(id: unknown) {
      if (throwOnRead || id !== scriptId) throw new Error('missing script')
      return { finalDrafts: [{ episode: 1, documentId: ep1Doc, version: 2 }] }
    },
  })
  const service = new WritingContext(ctx)
  const controller = new AbortController()
  const iterator = service.follow(sessionId, {
    scriptId,
    title: '雾港灯塔',
    expectedRevision: 3,
    position: { stageId: brandString<StageId>('drafts'), stepId: brandString<StepId>('write'), episode: 1 },
    stage: '分集剧本',
    step: '剧本',
  }, controller.signal)[Symbol.asyncIterator]()
  const first = await iterator.next()
  expect(first.value).toBe(true)

  const session = { id: sessionId } as Session
  const agent = { session } as Agent
  async function snapshot(text: string, turn: number) {
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    ctx.emit('agent/inbox/inserted', { agent, message })
    // 第一条消息排队后作品已不可读，第二条消息不能沿用前一次的定稿。
    throwOnRead = true
    const messages = [message]
    const decision = await ctx.waterfall('agent/pre-step', {
      agent, messages, turn, step: 1, signal: controller.signal, modelSelection: { provider: 'mock', model: 'mock' },
    }, async (): Promise<PreStepDecision> => ({ kind: 'enter', messages }))
    if (decision.kind !== 'enter') throw new Error('写作要求未进入模型请求')
    expect(decision.messages).toHaveLength(2)
    const block = decision.messages[1]?.content[0]
    if (block?.type !== 'text') throw new Error('缺少写作上下文')
    return block.text
  }

  try {
    const initial = await snapshot('请制作《雾港灯塔》', 1)
    expect(initial).toContain(`"documentId":"${ep1Doc}","version":2`)
    const next = await snapshot('继续查看', 2)
    expect(next).toContain(`"scriptId":"${scriptId}"`)
    expect(next).not.toContain('"finalDrafts":')
  } finally {
    controller.abort()
    await ctx.fiber.dispose()
  }
})
