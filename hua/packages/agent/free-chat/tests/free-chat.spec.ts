import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { openTestDatabase } from '@hua/db'
import * as knowledge from '@hua/knowledge'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../../../packages/core/agent-loop/tests/mock-adapter.ts'
import * as freeChat from '../src/index.ts'

const sessionId = SessionId('free-chat')
const agentOptions = { provider: 'mock', model: 'mock' }

function fixture(maxTokens = 2048, maxFiles = 100) {
  const { database, path, cleanup } = openTestDatabase()
  const cwd = dirname(path)
  vi.stubEnv('HUA_HOME', cwd)
  onTestFinished(() => { vi.unstubAllEnvs(); cleanup() })
  return async (restore = false) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
    await ctx.plugin(TokenMeter)
    ctx.provide('huaDb', database)
    await ctx.plugin(knowledge, { maxFiles })
    await ctx.plugin(freeChat, { maxTokens })
    await mountAgentLoopTestHarness(ctx)
    ctx.systemPrompt.section({ name: 'persona', order: 1, text: '固定身份' })
    const adapter = new MockAdapter(Array.from({ length: 5 }, () => textResponse('收到')))
    ctx.llm.registerAdapter(['mock'], adapter)
    const handle = restore
      ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), { mode: 'restore', agentOptions })
      : await ctx.agents.create({ sessionId, agentOptions, meta: { cwd } })
    return { ctx, adapter, cwd, agent: handle.agent, close: async () => {
      await handle.dispose()
      await ctx.fiber.dispose()
    } }
  }
}

function user(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

async function send(agent: Agent, text: string) {
  agent.followup(user(text))
  await agent.whenIdle()
}

async function contexts(agent: Agent) {
  return (await agent.session.readEvents()).flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'hua-free-chat' ? [event.data] : [])
}

function body(message: UserMessage) {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
}

function attach(ctx: Context, id = sessionId, name = '港口') {
  const library = ctx.knowledge.createLibrary({ name })
  ctx.knowledge.reference({ kind: 'conversation', id }, library.id, true)
  const folder = join(ctx.knowledge.root, library.id, '知识库')
  mkdirSync(folder, { recursive: true })
  return { folder, library }
}

it('isolates two conversations in the same directory and ignores workspace files', async () => {
  const { ctx, agent, adapter, cwd } = await fixture()()
  mkdirSync(join(cwd, '知识库'))
  writeFileSync(join(cwd, '知识库', '私密.txt'), '雪山')
  const other = await ctx.agents.create({ sessionId: SessionId('other'), agentOptions, meta: { cwd } })
  const { folder } = attach(ctx, other.agent.session.id, '山脉')
  writeFileSync(join(folder, '地标.txt'), '雪山 北坡')
  await send(agent, '雪山')
  expect(await contexts(agent)).toEqual([])
  const here = attach(ctx)
  mkdirSync(join(here.folder, '场景'))
  writeFileSync(join(here.folder, '场景', '灯塔.md'), '雪山 南坡')
  await send(agent, '完全无关')
  await send(other.agent, '@知识库/地标.txt 雪山')
  await send(agent, '雪山')
  const messages = await contexts(agent)
  expect(messages).toHaveLength(2)
  for (const message of messages) {
    expect(body(message)).toContain('知识库/场景/灯塔.md')
    expect(body(message)).not.toMatch(/地标|雪山|私密/)
  }
  const [context] = await contexts(other.agent)
  expect.assert(context)
  expect(body(context)).toContain('知识库/地标.txt')
  expect(body(context)).not.toMatch(/灯塔|雪山/)
  expect(adapter.requests).toHaveLength(4)
  const systems = adapter.requests.map(request => request.messages.find(message => message.role === 'system')?.content)
  expect(JSON.stringify(systems[0])).toContain('固定身份')
  expect(systems.every(system => JSON.stringify(system) === JSON.stringify(systems[0]))).toBe(true)
})

it('injects only the restored parent’s current references into a delegated request', async () => {
  const open = fixture()
  const first = await open()
  const { folder, library } = attach(first.ctx)
  writeFileSync(join(folder, '灯塔.md'), '沿岸的灯')
  await first.ctx.knowledgeFiles.setAlways(library.id, '知识库/灯塔.md', true)
  await send(first.agent, '查阅灯塔')
  expect(await first.ctx.sessions.flush(first.agent.session)).toBe(true)
  await first.close()

  const { ctx, cwd } = await open(true)
  const id = SessionId('child')
  const child = await ctx.agents.create({ sessionId: id, agentOptions, meta: { parentSession: sessionId, origin: 'subagent', cwd } })
  writeFileSync(join(attach(ctx, id, '其他').folder, '私密.md'), '不可见')
  await send(child.agent, '找资料')
  const [message] = await contexts(child.agent)
  expect.assert(message)
  expect(body(message)).toContain('沿岸的灯')
  expect(body(message)).not.toContain('私密')
  ctx.knowledge.reference({ kind: 'conversation', id: sessionId }, library.id, false)
  await send(child.agent, '重新查找')
  expect(await contexts(child.agent)).toEqual([message])
})

it('does not use local references when parent sessions are missing or cyclic', async () => {
  const { ctx, cwd } = await fixture()()
  const child = async (id: string, parent: string) => {
    const handle = await ctx.agents.create({
      sessionId: SessionId(id), agentOptions, meta: { parentSession: SessionId(parent), origin: 'subagent', cwd },
    })
    writeFileSync(join(attach(ctx, handle.agent.id, id).folder, '私密.md'), '不可见')
    return handle.agent
  }
  const a = await child('a', 'b')
  await send(a, '找资料')
  await child('b', 'a')
  await send(a, '找资料')
  expect(await contexts(a)).toEqual([])
})

it('replays the logged catalog and refreshes paths for new input', async () => {
  const open = fixture()
  const first = await open()
  const { folder, library } = attach(first.ctx)
  writeFileSync(join(folder, '灯塔.md'), '港口 旧址')
  await first.ctx.knowledgeFiles.setAlways(library.id, '知识库/灯塔.md', true)
  await send(first.agent, '港口')
  const [recorded] = await contexts(first.agent)
  expect.assert(recorded)
  expect(body(recorded)).toContain('知识库/灯塔.md')
  expect(body(recorded)).toContain('港口 旧址')
  expect(first.adapter.requests[0]?.messages).toContainEqual(recorded)
  const history = first.agent.session.deriveMessages()
  await first.ctx.knowledgeFiles.setAlways(library.id, '知识库/灯塔.md', false)
  renameSync(join(folder, '灯塔.md'), join(folder, '新址.txt'))
  expect(await first.ctx.sessions.flush(first.agent.session)).toBe(true)
  await first.close()

  const { agent, adapter } = await open(true)
  expect(agent.session.deriveMessages()).toEqual(history)
  await send(agent, '港口')
  expect(adapter.requests[0]?.messages.slice(0, history.length)).toEqual(history)
  const messages = await contexts(agent)
  expect(messages).toHaveLength(2)
  expect(messages[0]).toEqual(recorded)
  const refreshed = messages[1]
  expect.assert(refreshed)
  expect(refreshed.content).toMatchObject([{ type: 'text' }])
  const text = body(refreshed)
  expect(text).toContain('知识库/新址.txt')
  expect(text).not.toContain('灯塔')
})

it('reports file count and token truncation without splitting a path', async () => {
  for (const [budget, count] of [[2048, 2], [85, 100]] as const) {
    const { ctx, agent } = await fixture(budget, count)()
    const { folder } = attach(ctx)
    for (let i = 0; i < 12; i++) writeFileSync(join(folder, `笔记${i}.md`), '不应发送的正文')
    await send(agent, '找笔记')
    const [message] = await contexts(agent)
    expect.assert(message)
    expect(body(message)).toContain('清单不完整')
    const rows = body(message).split('\n').slice(1)
    expect(rows.length).toBeLessThan(12)
    if (count === 2) expect(rows).toHaveLength(2)
    for (const line of rows) expect(JSON.parse(line)).toHaveProperty('path')
    expect(ctx.tokenMeter.estimateMessage(message)).toBeLessThanOrEqual(budget)
  }
})

it('omits the catalog when even the truncation notice exceeds the budget', async () => {
  const { agent, ctx } = await fixture(1)()
  writeFileSync(join(attach(ctx).folder, '灯塔.md'), '港口')
  await send(agent, '查找灯塔')
  expect(await contexts(agent)).toEqual([])
})

it('skips rejected, cancelled, and non-user steps', async () => {
  const { ctx, agent } = await fixture()()
  const catalog = vi.spyOn(ctx.knowledgeFiles, 'catalog')
  for (const mode of ['reject', 'cancel', 'empty']) {
    const messages = mode === 'empty' ? [] : [user('港口')]
    const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      messages, turn: 1, step: 1, modelSelection: agentOptions,
      signal: mode === 'cancel' ? AbortSignal.abort() : new AbortController().signal,
    }, async () => mode === 'reject' ? { kind: 'reject' } : { kind: 'enter', messages })
    expect(decision.kind).toBe(mode === 'reject' ? 'reject' : 'enter')
  }
  expect(catalog).not.toHaveBeenCalled()
})

it('names every skipped reference and keeps shorter full text ahead of a limited catalog', async () => {
  const { ctx, agent } = await fixture(420, 1)()
  const { folder, library } = attach(ctx)
  for (const [name, text] of [['长篇', '巨浪'.repeat(2000)], ['短篇', '全文必须送达'], ['失联', '意外']] as const) {
    writeFileSync(join(folder, name + '.md'), text)
    await ctx.knowledgeFiles.setAlways(library.id, '知识库/' + name + '.md', true)
  }
  renameSync(join(folder, '失联.md'), join(folder, '另存.md'))
  await send(agent, '参考一下')
  const [message] = await contexts(agent)
  expect.assert(message)
  expect(body(message)).toMatch(/长篇.md.*超出预算/u)
  expect(body(message)).toMatch(/失联.md.*无法读取/u)
  expect(body(message)).toContain('全文必须送达')
  expect(body(message)).not.toMatch(/巨浪|意外/u)
  expect(ctx.tokenMeter.estimateMessage(message)).toBeLessThanOrEqual(420)
})
