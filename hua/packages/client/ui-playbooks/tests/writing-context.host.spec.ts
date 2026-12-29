/** 交接使用作者发送要求时可用的定稿。 */
import { Context } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { ApiSessionAgentController } from '@deepseek-ai/dsh-api-session-controller/src/agent.ts'
import { SessionCommandController } from '@deepseek-ai/dsh-api-session-controller/src/commands.ts'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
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
  const session = { id: sessionId, header: {}, seq: 0 } as Session
  const agent = { session } as Agent
  ctx.provide('agents', { get: () => agent })
  ctx.provide('playbooks', {
    read(id: unknown) {
      if (!state.drafts || id !== scriptId) throw new Error('missing script')
      return { finalDrafts: state.drafts }
    },
  })
  const service = new WritingContext(ctx)
  const controller = new AbortController()
  const focus = {
    scriptId,
    title: '雾港灯塔',
    expectedRevision: 3,
    position: { stageId: brandString<StageId>('drafts'), stepId: brandString<StepId>('write'), episode: 1 },
    stage: '分集剧本',
    step: '剧本',
  }
  const iterator = service.follow(sessionId, focus, controller.signal)[Symbol.asyncIterator]()
  onTestFinished(async () => {
    controller.abort()
    await iterator.return?.()
    await ctx.fiber.dispose()
  })
  const first = await iterator.next()
  expect(first.value).toBe(true)

  function enqueue(text: string, rpcId?: SessionRequestId) {
    const message = createUserMessage({ content: [{ type: 'text', text }], source: rpcId ? { kind: 'user', rpcId } : { kind: 'user' } })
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

  const requestId = brandString<SessionRequestId>(uuidv7())
  async function confirm(finalDrafts: WritingHandoff['finalDrafts'], id = scriptId, rpcId = requestId) {
    const confirmation = new AbortController()
    const stream = service.confirmHandoff(sessionId, rpcId, {
      scriptId: id, text: '请制作《雾港灯塔》', finalDrafts,
    }, confirmation.signal)[Symbol.asyncIterator]()
    const ready = await stream.next()
    const closed = stream.next()
    const cancel = async () => {
      confirmation.abort()
      await closed
    }
    onTestFinished(cancel)
    return { ok: !ready.done && ready.value, cancel }
  }
  return { service, focus, confirm, requestId, state, enqueue, snapshot, agent, ctx, scriptId, controller }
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
  expect((await confirm([first])).ok).toBe(false)
  expect((await confirm([first, second])).ok).toBe(false)
  expect((await confirm([second])).ok).toBe(false)
})

it('同名作品、空选、重复选和多选中一份失效都需要重新确认', async () => {
  const { confirm, state } = await setup()
  const first = draft(1)
  const second = draft(2)
  state.drafts = [first, { ...second, version: 2 }]
  expect((await confirm([first], brandString<ScriptId>(uuidv7()))).ok).toBe(false)
  expect((await confirm([])).ok).toBe(false)
  expect((await confirm([first, first])).ok).toBe(false)
  expect((await confirm([first, second])).ok).toBe(false)
  delete state.drafts
  expect((await confirm([first])).ok).toBe(false)
})

it('不分集改稿后须重新确认新版', async () => {
  const { confirm, state } = await setup()
  const original = draft(null)
  const revised = { ...original, version: 2 }
  state.drafts = [revised]
  expect((await confirm([original])).ok).toBe(false)
  expect((await confirm([revised])).ok).toBe(true)
})

it('只把已确认的多选稿交给助手，另一条消息、改稿和中断后重入队不替换引用', async () => {
  const { confirm, state, enqueue, snapshot, ctx, agent, controller, requestId } = await setup()
  const selected = [draft(1), draft(3)]
  const other = draft(2)
  state.drafts = [...selected, other]
  expect((await confirm(selected)).ok).toBe(true)
  enqueue('继续写作')
  controller.abort()
  const message = enqueue('请制作《雾港灯塔》，保留原文', requestId)
  state.drafts = [other]
  ctx.emit('agent/inbox/claimed', { agent, message, turn: 1 })
  ctx.emit('agent/inbox/inserted', { agent, message })
  const text = await snapshot(message)
  expect(text).toContain(JSON.stringify(selected))
  expect(text).not.toContain(other.documentId)
})

it('第 1 集确认后附件被拒收，纯文字重发同标题第 2 集不会领走第 1 集的选择', async () => {
  const { confirm, state, enqueue, snapshot, ctx, agent, requestId } = await setup()
  const first = draft(1)
  const second = draft(2)
  state.drafts = [first, second]
  const history = '请制作《雾港灯塔》 第 2 集（第 1 版）'
  const previousId = brandString<SessionRequestId>(uuidv7())
  const previous = await confirm([second], undefined, previousId)
  expect(previous.ok).toBe(true)
  const queued = enqueue(history, previousId)
  await previous.cancel()
  const rejected = await confirm([first])
  expect(rejected.ok).toBe(true)
  ctx.provide('fileUploads', { resolve: () => undefined })
  const commands = new SessionCommandController(ctx, new ApiSessionAgentController(ctx), process.cwd())
  await expect(commands.prompt({
    sessionId: agent.session.id, requestId, mode: 'queue', content: [
      { type: 'text', text: '请制作《雾港灯塔》 第 1 集（第 1 版）' },
      { type: 'file', receiptId: brandString<Branded<'file-upload-receipt-id'>>('expired') },
    ],
  }, { kind: 'user', rpcId: requestId })).rejects.toMatchObject({ details: { reason: 'FILE_NOT_STAGED' } })
  await rejected.cancel()
  const replay = enqueue(history, brandString<SessionRequestId>(uuidv7()))
  expect(await snapshot(replay)).toContain(JSON.stringify([first, second]))
  expect(await snapshot(queued)).toContain(JSON.stringify([second]))
  expect(await snapshot(enqueue(history, requestId))).toContain(JSON.stringify([first, second]))
  const retryId = brandString<SessionRequestId>(uuidv7())
  expect((await confirm([second], undefined, retryId)).ok).toBe(true)
  expect(await snapshot(enqueue(history, retryId))).toContain(JSON.stringify([second]))
})

it('同会话相同标题并发确认，按请求领取，取消和无请求编号的消息不使用其他选择', async () => {
  const { confirm, requestId, state, enqueue, snapshot } = await setup()
  const first = draft(1)
  const second = draft(2)
  state.drafts = [first, second]
  const text = '请制作《雾港灯塔》'
  const otherId = brandString<SessionRequestId>(uuidv7())
  const a = await confirm([first])
  const b = await confirm([second], undefined, otherId)
  expect([a.ok, b.ok]).toEqual([true, true])
  expect((await confirm([second])).ok).toBe(false)
  expect(await snapshot(enqueue(text))).toContain(JSON.stringify(state.drafts))
  expect(await snapshot(enqueue(text, brandString<SessionRequestId>(uuidv7())))).toContain(JSON.stringify(state.drafts))
  await a.cancel()
  expect(await snapshot(enqueue(text, requestId))).toContain(JSON.stringify(state.drafts))
  expect(await snapshot(enqueue(text, otherId))).toContain(JSON.stringify([second]))
  expect(await snapshot(enqueue(text, otherId))).toContain(JSON.stringify(state.drafts))
})

it('切换同名作品后，历史文字使用新作品，原请求仍领取原作品的定稿', async () => {
  const { service, focus, confirm, requestId, state, enqueue, snapshot, agent } = await setup()
  const first = draft(1)
  state.drafts = [first]
  expect((await confirm([first])).ok).toBe(true)
  const other = { ...focus, scriptId: brandString<ScriptId>(uuidv7()) }
  const controller = new AbortController()
  const stream = service.follow(agent.session.id, other, controller.signal)[Symbol.asyncIterator]()
  try {
    expect((await stream.next()).value).toBe(true)
    const text = '请制作《雾港灯塔》 第 1 集（第 1 版）'
    const history = await snapshot(enqueue(text, brandString<SessionRequestId>(uuidv7())))
    expect(history).toContain(other.scriptId)
    expect(history).not.toContain(first.documentId)
    expect(await snapshot(enqueue(text, requestId))).toContain(first.documentId)
  } finally {
    controller.abort()
    await stream.return?.()
  }
})
