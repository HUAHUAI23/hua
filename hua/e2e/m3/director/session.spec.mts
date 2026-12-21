import { SessionId } from '@deepseek-ai/dsh-session'
import { estimateContent, estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { expect, it, vi } from 'vitest'
import { budgetRecording, edit, shots } from '../../../evals/director/rain.ts'
import { Playback, replay } from '../../../evals/run.ts'
import { directorId, directorPersona } from '../../../packages/agent/presets/src/index.ts'
import { host, route } from '../../../packages/agent/presets/tests/host.ts'

it('第二镜手改只注入一次，预算拒绝保留计划，更新指南后从 Session 恢复', async () => {
  const { ctx, open, create, start } = await host({ director: true, sessionBudget: { USD: 0, CNY: 0 } })
  const agent = await open('rain')
  await ctx.agentPresets.select(agent, directorId)
  const { id } = ctx.canvas.create({ title: '雨夜送信' })
  ctx.canvas.bindSession(id, agent.session.id)
  const person = { author: 'person', clientId: 'board' } as const
  const { created } = ctx.canvas.apply(id, shots.map((prompt, i) => ({
    op: 'add_node', tempId: 'shot' + i,
    node: { nodeType: 'image_generation', title: '镜' + (i + 1), prompt, model: openAIImageSpec.key },
  })), person)
  const nodeId = created.shot1!
  const adapter = new Playback(budgetRecording(nodeId))
  const stream = adapter.stream.bind(adapter)
  let plan = ctx.canvas.read(id)
  vi.spyOn(adapter, 'stream').mockImplementation(async function* (request) {
    if (!adapter.requests.length) {
      ctx.canvas.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'image_generation', prompt: edit } }], person)
      plan = ctx.canvas.read(id)
    }
    yield* stream(request)
  })
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const run = await replay(agent, adapter)
  dispose()
  expect(run.tools).toEqual(adapter.recording.tools)
  expect(run.errors).toEqual(adapter.recording.errors)
  expect(JSON.stringify(run.results[2])).toContain('Session budget exceeded')
  expect(create).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
  expect(ctx.canvas.read(id)).toEqual(plan)
  expect(run.facts).toEqual([expect.any(Number), expect.any(Number), 0, 0])
  expect(new Set(run.prefixes).size).toBe(1)
  const users = run.events.flatMap(e => e.type === 'user/message' ? [e.data] : [])
  const facts = users.filter(m => m.source.kind === 'hua-facts')
  const catalog = users.filter(m => m.source.kind === 'skill-catalog')
  expect(catalog).toHaveLength(1)
  expect(facts).toHaveLength(2)
  expect(JSON.stringify(facts[1]!.content)).toContain(edit)
  expect(adapter.requests.map(r => r.messages.filter(m => m.id === facts[1]!.id).length)).toEqual([0, 1, 1, 1])
  const persona = estimateContent([{ type: 'text', text: directorPersona }])
  expect(persona).toBeLessThanOrEqual(400)
  expect(estimateMessage(catalog[0]!)).toBeLessThanOrEqual(300)
  expect(run.facts[0]!).toBeLessThanOrEqual(300)
  expect(run.facts[1]!).toBeLessThanOrEqual(200)
  expect(estimateMessage(run.results[0]!)).toBeLessThanOrEqual(1200)
  for (const summary of run.results.slice(1)) expect(estimateMessage(summary)).toBeLessThanOrEqual(400)
  console.log({ persona, catalog: estimateMessage(catalog[0]!), facts: run.facts, results: run.results.map(estimateMessage),
    first: run.firstTokens, total: run.inputTokens })
  expect({ tools: run.tools, facts: facts.map(m => m.content.map(b => b.type === 'text' ? b.text.replaceAll(nodeId, '<shot2>').replaceAll(id, '<canvas>') : b.type)),
    catalog: catalog[0]!.content, guide: run.results[0]!.content, refusal: run.results[2]!.content }).toMatchSnapshot()
  const messages = agent.session.deriveMessages()
  const name = 'director-board'
  expect(JSON.stringify(run.results[0])).toContain('# director-board/v2')
  const replacement = vi.spyOn(ctx.skills, 'get').mockResolvedValue({
    name, description: '新版', invocation: { modelInvocable: true, userInvocable: false },
    source: 'bundled', provider: 'replacement', content: '# director-board/v3', metadata: { version: 'director-board/v3' },
  })
  ctx.canvas.apply(id, [{ op: 'update_node', nodeId, patch: { nodeType: 'image_generation', prompt: '正午' } }], person)
  const data = await ctx.sessionData.create(SessionId('restored'), { agentPreset: directorId }, { seed: structuredClone(run.events) })
  const restored = await ctx.agents.createFromData(data, {
    mode: 'restore', setup: async scoped => { await ctx.agentPresets.mount(scoped, directorId) },
  })
  expect(restored.agent.session.deriveMessages()).toEqual(messages)
  expect(replacement).not.toHaveBeenCalled()
})

it('热启动绑定导演并发现四份指南', async () => {
  const { ctx, open } = await host({ director: true })
  const samples = []
  for (let i = 0; i <= 50; i++) {
    const agent = await open('binding-' + i)
    const before = performance.now()
    await ctx.agentPresets.select(agent, directorId)
    const catalog = await ctx.skills.list({ scope: agent })
    if (i) samples.push(performance.now() - before)
    expect(catalog.map(s => s.name)).toEqual(['director-board', 'director-brief', 'director-finish', 'director-look'])
  }
  const p95 = samples.sort((a, b) => a - b)[47]!
  console.log({ p95 })
  expect(p95).toBeLessThanOrEqual(100)
})
