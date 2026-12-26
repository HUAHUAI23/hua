import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import McpServerManager from '@deepseek-ai/dsh-mcp-manager'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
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
  const roots = { hua: 'skills', user: '.agents-home/skills', project: '.agents/skills' }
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
    { name: 'mcp__editor__generate_image', args: {} }, { name: 'mcp__editor__computer_click', args: {} }, '结束']
  const playback = new Playback({ prompt: '查看轨道', replies, tools: [], errors: [] })
  const stop = ctx.llm.registerAdapter([route.provider], playback)
  const result = await replay(agent, playback)
  stop()
  expect(result.errors).toEqual([1, 4, 5])
  expect(JSON.stringify(result.results[0])).toContain('fixture-guide')
  expect(JSON.stringify(result.results[3])).toContain('fixture-track')
  expect(answers).toHaveBeenCalledTimes(2)
  disable()
  await unlink(join(home, 'skills/hua/SKILL.md'))
  await vi.waitFor(async () => {
    expect(ctx.tools.get(name, agent)).toBeUndefined()
    expect(await ctx.skills.get('test-hua', lookup)).toBeUndefined()
  }, { timeout: 5000 })
}, 20000)
