import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { brandString } from '@deepseek-ai/dsh-brand'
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
import * as presets from '@hua/prompt-presets'
import { expect, it, onTestFinished, vi } from 'vitest'
import { MockAdapter, textResponse } from '../../../../../packages/core/agent-loop/tests/mock-adapter.ts'
import * as freeChat from '../src/index.ts'

const sessionId = SessionId('free-chat')
const agentOptions = { provider: 'mock', model: 'mock' }

function fixture(maxTokens = 2048, maxFiles = 100) {
  const { database, path, cleanup } = openTestDatabase()
  const cwd = dirname(path)
  onTestFinished(cleanup)
  return async (restore = false) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
    await ctx.plugin(TokenMeter)
    ctx.provide('huaDb', database)
    await ctx.plugin(knowledge, { maxFiles })
    await ctx.plugin(presets)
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

it('shows only local titles and paths, without a collection selection or keyword excerpts', async () => {
  const { ctx, agent, adapter, cwd } = await fixture()()
  const otherDir = join(cwd, 'other')
  mkdirSync(join(otherDir, '知识库'), { recursive: true })
  writeFileSync(join(otherDir, '知识库', '地标.txt'), '雪山 北坡')
  const other = await ctx.agents.create({ sessionId: SessionId('other'), agentOptions, meta: { cwd: otherDir } })
  await send(agent, '雪山')
  expect(await contexts(agent)).toEqual([])
  mkdirSync(join(cwd, '知识库', '场景'), { recursive: true })
  writeFileSync(join(cwd, '知识库', '场景', '灯塔.md'), '雪山 南坡')
  await send(agent, '完全无关')
  await send(other.agent, '@知识库/地标.txt 雪山')
  await send(agent, '雪山')
  const messages = await contexts(agent)
  expect(messages).toHaveLength(2)
  for (const message of messages) {
    expect(message.source).toMatchObject({ collectionId: null, entryIds: [], presetId: null })
    expect(body(message)).toContain('{"title":"灯塔","path":"知识库/场景/灯塔.md"}')
    expect(body(message)).not.toMatch(/地标|雪山/)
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

it('replays the logged catalog and ignores legacy collection ids while refreshing paths for new input', async () => {
  const open = fixture()
  const first = await open()
  const folder = join(first.cwd, '知识库')
  mkdirSync(folder)
  writeFileSync(join(folder, '灯塔.md'), '港口 旧址')
  const { id } = first.ctx.promptPresets.create({ name: '镜头', category: '分镜', template: '请用{{风格}}写分镜。' })
  const binding = first.ctx.freeChat.setPreset(sessionId, { id, values: { 风格: '黑白' } })
  first.agent.session.append('hua/free-chat-binding', { sessionId, binding: {
    ...binding, collectionId: brandString<knowledge.CollectionId>('旧集合'),
  } }, { ignorable: true })
  await send(first.agent, '港口')
  const [recorded] = await contexts(first.agent)
  expect.assert(recorded)
  expect(body(recorded)).toContain('知识库/灯塔.md')
  expect(body(recorded)).not.toContain('港口 旧址')
  expect(first.adapter.requests[0]?.messages).toContainEqual(recorded)
  const history = first.agent.session.deriveMessages()
  first.ctx.promptPresets.delete(id)
  renameSync(join(folder, '灯塔.md'), join(folder, '新址.txt'))
  expect(await first.ctx.sessions.flush(first.agent.session)).toBe(true)
  await first.close()

  const { ctx, agent, adapter } = await open(true)
  expect(ctx.freeChat.getBinding(sessionId)).toEqual(binding)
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
  expect(text).toContain('请用黑白写分镜。')
})

it('reports file count and token truncation without splitting a path', async () => {
  for (const [budget, count] of [[2048, 2], [85, 100]] as const) {
    const { ctx, agent, cwd } = await fixture(budget, count)()
    const folder = join(cwd, '知识库')
    mkdirSync(folder)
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

it('preserves the selected preset when the catalog cannot fit the remaining budget', async () => {
  const { ctx, agent, cwd } = await fixture(48)()
  mkdirSync(join(cwd, '知识库'))
  writeFileSync(join(cwd, '知识库', '风景.md'), 'wind')
  const { id } = ctx.promptPresets.create({ name: '提示', category: '场景', template: '{{描述}}' })
  const binding = ctx.freeChat.setPreset(sessionId, { id, values: { 描述: 'a'.repeat(93) } })
  const before = agent.session.seq
  expect(() => ctx.freeChat.setPreset(sessionId, { id, values: {} })).toThrow(presets.PromptPresetError)
  expect(() => ctx.freeChat.setPreset(sessionId, { id, values: { 描述: 'a'.repeat(256) } })).toThrow(
    expect.objectContaining({ code: 'HUA_FREE_CHAT_PRESET_LIMIT' }))
  expect(agent.session.seq).toBe(before)
  expect(ctx.freeChat.getBinding(sessionId)).toEqual(binding)
  await send(agent, 'wind ' + 'long'.repeat(512))
  const [message] = await contexts(agent)
  expect.assert(message)
  expect(body(message)).toContain('a'.repeat(93))
  expect(body(message)).not.toContain('wind')
  expect(body(message).isWellFormed()).toBe(true)
  expect(ctx.tokenMeter.estimateMessage(message)).toBeLessThanOrEqual(48)
  ctx.freeChat.setPreset(sessionId, null)
  expect(ctx.freeChat.getBinding(sessionId).preset).toBeNull()
})

it('skips rejected, cancelled, and non-user steps', async () => {
  const { ctx, agent } = await fixture()()
  const catalog = vi.spyOn(ctx.knowledge, 'catalog')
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
