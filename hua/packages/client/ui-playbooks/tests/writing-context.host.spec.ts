/** 交接使用作者发送要求时可用的定稿。 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Session } from '@deepseek-ai/dsh-session'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DocumentId } from '@hua/documents/types'
import { uuidv7 } from '@hua/ids'
import type { ScriptId, StageId, StepId } from '@hua/playbooks/types'
import { expect, it, onTestFinished } from 'vitest'
import type { WritingHandoff } from '../src/types.ts'
import { WritingContext } from '../src/index.ts'

function draft(episode: number | null) {
  return { episode, documentId: brandString<DocumentId>(uuidv7()), version: 1 }
}

async function setup() {
  const ctx = new Context()
  const sessionId = brandString<SessionId>('session-writing')
  const scriptId = brandString<ScriptId>(uuidv7())
  const state: { drafts?: WritingHandoff['finalDrafts'] } = {}
  ctx.provide('remoteAccess', {})
  ctx.provide('typert', { registerService: () => () => {} })
  ctx.provide('typertGateway', { register: () => () => {} })
  ctx.provide('agents', {})
  ctx.provide('playbooks', {
    read(id: unknown) {
      if (!state.drafts || id !== scriptId) throw new Error('missing script')
      return { finalDrafts: state.drafts }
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
  onTestFinished(async () => {
    controller.abort()
    await iterator.return?.()
    await ctx.fiber.dispose()
  })
  const first = await iterator.next()
  expect(first.value).toBe(true)

  const session = { id: sessionId } as Session
  const agent = { session } as Agent
  function enqueue(text: string) {
    const message = createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })
    ctx.emit('agent/inbox/inserted', { agent, message })
    return message
  }
  async function snapshot(message: ReturnType<typeof enqueue>, turn = 1) {
    const messages = [message]
    const decision = await ctx.waterfall('agent/pre-step', {
      agent, messages, turn, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'mock', model: 'mock' },
    }, async (): Promise<PreStepDecision> => ({ kind: 'enter', messages }))
    if (decision.kind !== 'enter') throw new Error('写作要求未进入模型请求')
    expect(decision.messages).toHaveLength(2)
    const block = decision.messages[1]?.content[0]
    if (block?.type !== 'text') throw new Error('缺少写作上下文')
    return block.text
  }

  function confirm(finalDrafts: WritingHandoff['finalDrafts'], id = scriptId) {
    return service.confirmHandoff(sessionId, { scriptId: id, text: '请制作《雾港灯塔》', finalDrafts })
  }
  return { confirm, state, enqueue, snapshot, agent, ctx, scriptId, controller }
}

it('普通写作请求仍在入队时固定有效定稿，作品读取失败时保留位置', async () => {
  const { state, enqueue, snapshot, scriptId } = await setup()
  const first = draft(1)
  state.drafts = [first]
  const queued = enqueue('查看当前稿件')
  delete state.drafts
  expect(await snapshot(queued)).toContain(first.documentId)
  const next = await snapshot(enqueue('继续查看'), 2)
  expect(next).toContain(`"scriptId":"${scriptId}"`)
  expect(next).not.toContain('"finalDrafts":')
})

it('独立分集删掉第一集后，原第二集前移且版本相同也不能替换所选稿件', async () => {
  const { confirm, state } = await setup()
  const first = draft(1)
  const second = draft(2)
  state.drafts = [{ ...second, episode: 1 }]
  expect(confirm([first])).toBe(false)
  expect(confirm([first, second])).toBe(false)
  expect(confirm([second])).toBe(false)
})

it('同名作品、空选、重复选和多选中一份失效都需要重新确认', async () => {
  const { confirm, state } = await setup()
  const first = draft(1)
  const second = draft(2)
  state.drafts = [first, { ...second, version: 2 }]
  expect(confirm([first], brandString<ScriptId>(uuidv7()))).toBe(false)
  expect(confirm([])).toBe(false)
  expect(confirm([first, first])).toBe(false)
  expect(confirm([first, second])).toBe(false)
  delete state.drafts
  expect(confirm([first])).toBe(false)
})

it('不分集改稿后须重新确认新版', async () => {
  const { confirm, state } = await setup()
  const original = draft(null)
  const revised = { ...original, version: 2 }
  state.drafts = [revised]
  expect(confirm([original])).toBe(false)
  expect(confirm([revised])).toBe(true)
})

it('只把已确认的多选稿交给助手，另一条消息、改稿和中断后重入队不替换引用', async () => {
  const { confirm, state, enqueue, snapshot, ctx, agent, controller } = await setup()
  const selected = [draft(1), draft(3)]
  const other = draft(2)
  state.drafts = [...selected, other]
  expect(confirm(selected)).toBe(true)
  enqueue('继续写作')
  controller.abort()
  const message = enqueue('请制作《雾港灯塔》，保留原文')
  state.drafts = [other]
  ctx.emit('agent/inbox/claimed', { agent, message, turn: 1 })
  ctx.emit('agent/inbox/inserted', { agent, message })
  const text = await snapshot(message)
  expect(text).toContain(JSON.stringify(selected))
  expect(text).not.toContain(other.documentId)
})
