/** 录制会话覆盖换片子时问与不问，以及同意后在新工作区开始。 */
import { mkdir, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { LlmAdapter, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { WorkspaceId, type Workspace } from '@deepseek-ai/dsh-workspace'
import { assert, expect, it, vi } from 'vitest'
import { workspaceRecordings as recorded, type Recording } from '../../../../evals/recordings.ts'
import { Playback, replay } from '../../../../evals/run.ts'
import { host, route } from './host.ts'

const person = { author: 'person' } as const

/** 新工作区的对话与原对话同时请求模型，按转交语分开回放。 */
class Split extends LlmAdapter {
  constructor(private readonly origin: Playback, private readonly started: Playback) { super() }
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> { return this.origin.resolveModel(provider, model) }
  override stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    const relayed = request.messages.some(message => message.role === 'user' && message.source?.kind === 'agent-message')
    return (relayed ? this.started : this.origin).stream(request)
  }
}

async function setup() {
  const base = await host()
  const { ctx, home, open } = base
  const items: (Workspace & { sessionIds: SessionId[] })[] = []
  const unused = () => Promise.reject(new Error('本用例不修改已登记的工作区'))
  const register = async (path: string, title = basename(path)) => {
    const item: (typeof items)[number] = {
      id: WorkspaceId(`w${items.length}`), title, path, createdAt: String(items.length), updatedAt: String(items.length),
      sessionIds: [], getSessionHeaders: () => [], status: () => Promise.resolve('ok'),
      setTitle: unused, attachSession: unused, insertSessionBefore: unused, detachSession: unused,
    }
    items.push(item)
    return item
  }
  await register(join(home, 'current'), '当前')
  ctx.provide('workspaceRegistry', {
    list: () => items, create: register, resolveByPath: async (path: string) => items.find(item => item.path === path),
  } as Partial<Context['workspaceRegistry']> as Context['workspaceRegistry'])
  ctx.provide('workspaceController', {
    createDirectory: async (title: string) => {
      const path = join(home, title)
      await mkdir(path)
      return path
    },
  } as Partial<Context['workspaceController']> as Context['workspaceController'])
  const rename = vi.fn()
  Object.assign(ctx.sessionController, {
    rename,
    create: async ({ workspaceId }: { workspaceId: WorkspaceId }) => {
      const sessionId = SessionId(`started-${workspaceId}`)
      items.find(item => item.id === workspaceId)!.sessionIds.push(sessionId)
      await open(sessionId)
      return { sessionId }
    },
    resolveAgent: async (id: SessionId) => ({ agent: ctx.agents.get(id) }),
  })
  const enter = async (id: string) => {
    items[0]!.sessionIds.push(SessionId(id))
    return open(id)
  }
  const [workspace] = ctx.canvas.workspaces!()
  assert(workspace)
  const scope = { kind: 'project', id: workspace.projectId } as const
  const fill = () => {
    ctx.documents.create(scope, { title: '夜渡', content: '送信人阿林在渡口等船。', kind: 'script', author: 'person' })
    ctx.storyAssets.upsert(scope, { type: 'character', name: '阿林', description: '送信人' }, person)
  }
  const play = async (agent: Agent, recording: Recording, started = new Playback(recorded.started)) => {
    const adapter = new Playback(recording)
    const dispose = ctx.llm.registerAdapter([route.provider], new Split(adapter, started))
    const from = (await agent.session.readEvents()).length
    await replay(agent, adapter)
    const events = (await agent.session.readEvents()).slice(from)
    const tools = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
    const values = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
    expect(tools).toEqual(recording.tools)
    expect(values.filter(item => item.isError)).toEqual([])
    const texts = values.map(({ content: [block] }) => block?.type === 'text' ? block.text : '')
    return { texts, dispose, read: () => JSON.parse(texts[0] ?? '') as Record<string, unknown>, adapter }
  }
  return { ...base, items, enter, fill, play, scope, rename }
}

it('已有另一部片子时只问一句，同意后新建工作区，由程序逐字转交剧本并在其中开始', async () => {
  const { ctx, home, enter, fill, play, items, scope, rename } = await setup()
  fill()
  const agent = await enter('other')
  const asked = await play(agent, recorded.otherFilm)
  asked.dispose()
  expect(asked.read()).toMatchObject({ empty: false, keepHere: false, documents: ['夜渡'], assets: ['阿林'], others: [] })
  expect(items).toHaveLength(1)

  const started = new Playback(recorded.started)
  const { texts, dispose } = await play(agent, recorded.agree, started)
  const next = ctx.agents.get(SessionId('started-w1'))
  assert(next)
  await next.whenIdle()
  dispose()
  expect(items[1]).toMatchObject({ title: '雪线', path: join(home, '雪线') })
  expect(texts[0]).toContain(`已新建工作区「雪线」，位置 ${join(home, '雪线')}`)
  expect(rename).toHaveBeenCalledWith({ sessionId: next.id, title: '雪线' })
  const events = await next.session.readEvents()
  const relayed = events.flatMap(event => event.type === 'user/message' && event.data.source.kind === 'agent-message' ? [event.data] : [])
  expect(relayed).toHaveLength(1)
  expect(relayed[0]).toMatchObject({
    source: { form: 'relay', senderSessionId: agent.id },
    content: [{ type: 'text' }, { type: 'text', text: recorded.otherFilm.prompt }],
  })
  const [read] = events.flatMap(event => event.type === 'tool/result' ? event.data.message.content : [])
  assert(read?.type === 'text')
  expect(JSON.parse(read.text)).toMatchObject({ title: '雪线', empty: true, others: [{ workspaceId: scope.id, title: '当前' }] })
  expect(started.requests).toHaveLength(2)
  expect(ctx.documents.list(scope).map(item => item.title)).toEqual(['夜渡'])
})

it('用户说就在这里做之后，本工作区的其他对话换片子也不再问', async () => {
  const { enter, fill, play, items } = await setup()
  fill()
  const agent = await enter('stay')
  for (const recording of [recorded.otherFilm, recorded.stay]) (await play(agent, recording)).dispose()
  const later = await play(await enter('later'), recorded.afterStay)
  later.dispose()
  expect(later.read()).toMatchObject({ empty: false, keepHere: true })
  expect(items).toHaveLength(1)
})

it.each(['emptyWorkspace', 'sameFilm', 'chat', 'casual'] as const)('%s 不询问，也不新建工作区', async name => {
  const { enter, fill, play, items } = await setup()
  if (name !== 'emptyWorkspace') fill()
  const result = await play(await enter(name), recorded[name])
  result.dispose()
  expect(items).toHaveLength(1)
  if (recorded[name].tools[0] !== 'read_workspace') return
  expect(result.read()).toMatchObject({ empty: name === 'emptyWorkspace', keepHere: false })
  const system = result.adapter.requests[0]?.messages.find(message => message.role === 'system')
  expect(JSON.stringify(system)).toContain('空工作区、同一部片子的后续内容、随手生成和闲聊都不问')
})

it('最近新建的空画布不会挡住更早的有内容画布', async () => {
  const { ctx, enter, play, scope } = await setup()
  const { id } = ctx.canvas.create({ title: '夜渡分镜', projectId: scope.id })
  ctx.canvas.apply(id, [{ op: 'add_node', tempId: 'a', node: { nodeType: 'text', title: '第一镜', text: '渡口' } }], { ...person, clientId: 'test' })
  await sleep(5)
  for (let index = 0; index < 20; index += 1) ctx.canvas.create({ title: `空${index}`, projectId: scope.id })
  expect(ctx.canvas.list({ projectId: scope.id }).findIndex(item => item.id === id)).toBe(20)
  const result = await play(await enter('blank-canvases'), recorded.sameFilm)
  result.dispose()
  expect(result.read()).toMatchObject({ empty: false, canvases: ['夜渡分镜'] })
})

it('找不到要转交的消息、目录不是用户给出的、名称或目录已被占用时不新建，也不留下目录', async () => {
  const { ctx, home, enter, items } = await setup()
  const agent = await enter('reject')
  const mine = join(home, 'films', 'snow')
  const prompt = `剧本在这里，放到 ${mine}，或者 ${join(home, 'current')}，相对目录 films。`
  const attempt = async (args: object, message = prompt) => {
    const adapter = new Playback({ prompt: message, replies: [{ name: 'create_workspace', args }, '好。'], tools: [], errors: [] })
    const dispose = ctx.llm.registerAdapter([route.provider], adapter)
    const { results } = await replay(agent, adapter)
    dispose()
    const last = results.at(-1)
    return `${last?.isError ? 'error' : 'ok'} ${JSON.stringify(last?.content)}`
  }
  expect(await attempt({ title: '雪线', messages: ['没说过的话'] })).toMatch(/^error .*没有找到/)
  expect(await attempt({ title: '雪线', directory: join(home, 'elsewhere') })).toMatch(/^error .*用户在对话中给出/)
  for (const directory of [join(home, 'films'), mine.slice(0, -2)]) {
    expect(await attempt({ title: '雪线', directory })).toMatch(/^error .*用户在对话中给出/)
  }
  expect(await attempt({ title: '雪线', directory: '/' }, '参考 https://example.com，日/夜各一场')).toMatch(/^error .*根目录/)
  await expect(stat(join(home, 'films'))).rejects.toThrow()
  expect(await attempt({ title: '雪线', directory: 'films' })).toMatch(/^error .*完整的目录/)
  expect(await attempt({ title: ' ' })).toMatch(/^error .*1 至 80/)
  expect(await attempt({ title: '当前' })).toMatch(/^error .*已有名为/)
  expect(await attempt({ title: '雪线', directory: join(home, 'current') })).toMatch(/^error .*已经是工作区/)
  expect(items).toHaveLength(1)
  expect(await attempt({ title: '雪线', directory: mine })).toMatch(/^ok .*请用户在左侧打开/)
  expect(items[1]).toMatchObject({ title: '雪线', path: mine })
  ctx.sessionController.create = async () => { throw new Error('offline') }
  expect(await attempt({ title: '潮声', messages: ['剧本在这里'] })).toMatch(/^ok .*没能自动开始对话.*不要再次新建/)
  expect(items.map(item => item.title)).toEqual(['当前', '雪线', '潮声'])
})
