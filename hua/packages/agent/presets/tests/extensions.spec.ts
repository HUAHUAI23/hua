import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { managerProfile } from '../../../../../packages/mcp/mcp-manager/tests/profile-fixture.ts'
import McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
import { ExtensionSettings } from '../src/extensions.ts'
import { host, route } from './host.ts'

function respond(line: string) {
  const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params: { protocolVersion: string } }
  if (id === undefined) return
  const result = method === 'initialize'
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
    : method === 'tools/list'
      ? { tools: ['list_tracks', 'generate_image', 'computer_click'].map(name => ({ name, inputSchema: { type: 'object' } })) }
      : { content: [{ type: 'text', text: 'fixture-track' }] }
  return JSON.stringify({ jsonrpc: '2.0', id, result })
}

async function serveHttp() {
  const server = createServer((req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    let line = ''
    req.setEncoding('utf8')
    req.on('data', (part: string) => { line += part })
    req.on('end', () => {
      const result = respond(line)
      if (result) res.writeHead(200, { 'Content-Type': 'application/json' }).end(result)
      else res.writeHead(202).end()
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected local port')
  return { transport: 'streamable-http', url: `http://127.0.0.1:${address.port}/mcp` } as const
}

it.each(['stdio', 'http'])('loads a new skill and invokes an approved %s tool in a running conversation', async transport => {
  const { ctx, open, home } = await host({ filmServices: true, localSkills: true })
  const agent = await open('extensions')
  const lookup = { scope: agent, cwd: home }
  expect(await ctx.skills.get('test-hua', lookup)).toBeUndefined()
  const settings = new ExtensionSettings(ctx)
  await settings.installSkill('test-hua', 'sample', 'fixture-guide')
  await expect(settings.installSkill('test-hua', 'dup', 'replace')).rejects.toThrow()
  await expect(settings.installSkill('../escape', 'invalid', 'escape')).rejects.toThrow()
  const roots = { user: '.agents-home/skills', project: '.agents/skills' }
  for (const [key, dir] of Object.entries(roots)) {
    const folder = join(home, dir, key)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, 'SKILL.md'), `---\nname: test-${key}\ndescription: sample\n---\nfixture-guide`)
  }
  await vi.waitFor(async () => {
    const names = (await ctx.skills.list(lookup)).map(item => item.name)
    expect(names).toEqual(expect.arrayContaining(['test-hua', 'test-user', 'test-project']))
  }, { timeout: 5000 })
  await ctx.plugin(McpServerManager, {})
  const entry = transport === 'http' ? await serveHttp() : {
    transport: 'stdio' as const, command: process.execPath,
    args: ['-e', `require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const result = (${respond.toString()})(line)
      if (result) console.log(result)
    })`],
  }
  const disable = ctx.mcpManager.register('editor', entry)
  const name = 'mcp__editor__list_tracks'
  await vi.waitFor(() => { expect(ctx.tools.get(name, agent)).toBeDefined() }, { timeout: 5000 })
  const answers = vi.fn().mockResolvedValueOnce('rejected').mockResolvedValue('allowed-session')
  agent.ctx.on('approval/request', answers)
  const call = { name, args: {} }
  const replies = [{ name: 'skill', args: { name: 'test-hua' } }, call, call, call,
    { name, args: { action: 'computer_use' } }, { name: 'mcp__editor__generate_image', args: {} }, { name: 'mcp__editor__computer_click', args: {} }, '结束']
  const playback = new Playback({ prompt: '查看轨道', replies, tools: [], errors: [] })
  const stop = ctx.llm.registerAdapter([route.provider], playback)
  const result = await replay(agent, playback)
  stop()
  expect(result.errors).toEqual([1, 4, 5, 6])
  expect(JSON.stringify(result.results[0])).toContain('fixture-guide')
  expect(JSON.stringify(result.results[3])).toContain('fixture-track')
  expect(answers).toHaveBeenCalledTimes(2)
  disable()
  const installed = await settings.listSkills()
  expect(installed.map(skill => skill.source).sort()).toEqual(['hua', 'project', 'user'])
  const selected = installed.find(skill => skill.source === 'hua')!
  await settings.changeSkill(selected.id, 'disable')
  await expect(settings.changeSkill(selected.id, 'remove')).rejects.toThrow()
  const disabled = (await settings.listSkills()).find(skill => !skill.enabled)!
  expect(disabled.name).toBe('test-hua')
  await vi.waitFor(async () => {
    expect(ctx.tools.get(name, agent)).toBeUndefined()
    expect(await ctx.skills.get('test-hua', lookup)).toBeUndefined()
  }, { timeout: 5000 })
  await settings.changeSkill(disabled.id, 'enable')
  const enabled = (await settings.listSkills()).find(skill => skill.name === 'test-hua')!
  expect(enabled.enabled).toBe(true)
  await settings.changeSkill(enabled.id, 'remove')
  expect(await settings.listSkills()).toHaveLength(2)
}, 20000)

it('edits the live MCP profile and keeps the token out of configuration and diagnostics', async () => {
  const ctx = new Context()
  await mountAgentLoopTestDependencies(ctx)
  const values = new Map<string, string>()
  ctx.provide('credentials', {
    async set(key: string, value: string) { values.set(key, value) },
    async unset(key: string) { values.delete(key) },
    async resolve(key: string) { return { value: values.get(key), source: 'keychain' } },
  } as never)
  const { profile } = await managerProfile(ctx, { id: 'mcp-manager' })
  const settings = new ExtensionSettings(ctx)
  const server = await serveHttp()
  const input = { name: 'drafts', transport: server.transport, endpoint: server.url, secret: 'fixture-token', args: [], variable: '' }
  await expect(settings.installServer({ ...input, endpoint: server.url + '?token=private' })).rejects.toThrow()
  expect(values.size).toBe(0)
  await settings.installServer(input)
  await vi.waitFor(() => { expect(ctx.tools.get('mcp__drafts__list_tracks')).toBeDefined() }, { timeout: 5000 })
  expect([...values.values()]).toEqual([input.secret])
  const config = await readFile(profile.patchPath, 'utf8')
  expect(config).toContain('credential:HUA_MCP_')
  expect(config).not.toContain(input.secret)
  expect(JSON.stringify(ctx.mcpManager.list())).not.toContain(input.secret)
  await expect(settings.installServer(input)).rejects.toThrow()
  await settings.changeServer(input.name, 'disable')
  await vi.waitFor(() => { expect(ctx.tools.get('mcp__drafts__list_tracks')).toBeUndefined() })
  await settings.changeServer(input.name, 'enable')
  await vi.waitFor(() => { expect(ctx.tools.get('mcp__drafts__list_tracks')).toBeDefined() }, { timeout: 5000 })
  await settings.changeServer(input.name, 'remove')
  expect(values.size).toBe(0)
  await vi.waitFor(() => { expect(ctx.tools.get('mcp__drafts__list_tracks')).toBeUndefined() })
}, 20000)
