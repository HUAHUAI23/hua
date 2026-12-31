import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createScope } from '@deepseek-ai/dsh-scope'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import type { GenerationVendor } from '@hua/connections'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as skills from '../src/index.ts'

it('refuses a global mount and releases cached guides with the preset', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  expect(() => {
    skills.apply(ctx)
  }).toThrow('preset scope')
  const scope = {}
  const preset = createScope(ctx, scope)
  await preset.ctx.plugin(skills)
  expect(await ctx.skills.list()).toEqual([])
  expect(await ctx.skills.get('director-board', { scope: {} })).toBeUndefined()
  const catalog = await ctx.skills.list({ scope })
  expect(catalog.map(row => row.name)).toEqual(['director-board', 'director-brief', 'director-finish', 'director-look', 'hua-plugin', 'model-plugin'])
  for (const summary of catalog) {
    expect(summary).not.toHaveProperty('content')
    expect(summary.invocation).toEqual({ modelInvocable: true, userInvocable: false })
  }
  expect(await ctx.skills.get('director-board', { scope })).toBeDefined()
  await preset.dispose()
  expect(await ctx.skills.list({ scope })).toEqual([])
  expect(await ctx.skills.get('director-board', { scope })).toBeUndefined()
})

async function directorGuides() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(SkillRegistry)
  const scope = {}
  await createScope(ctx, scope).ctx.plugin(skills)
  return (name: string) => ctx.skills.get(name, { scope })
}

it('routes tools to versioned instructions and stops at the requested deliverable', async () => {
  const get = await directorGuides()
  for (const [name, revision, trigger, chains, evidence] of [
    ['director-brief', 4, '剧本', ['write_script', 'revise_script', 'split_text_to_canvases'], '剧本版本'],
    ['director-look', 6, '风格', ['set_style', 'extract_assets', 'asset_list', 'create_variant', 'check_visual_inputs', 'generate_asset_images', 'asset_attach_image'], '@ref'],
    ['director-board', 6, '分镜', ['write_storyboard', 'revise_storyboard', 'compile_shots', 'check_visual_inputs', 'canvas_get_defaults', 'adjustRunId', 'availableDurationSeconds'], 'PlanGraph'],
    ['director-finish', 6, '看片', ['watch_video', 'review_shots', 'check_visual_inputs'], '成片媒体引用'],
  ] as const) {
    const guide = await get(name)
    expect(guide?.description).toContain(trigger)
    expect(guide?.metadata).toEqual({ version: `${name}/v${revision}` })
    expect(guide?.content).toContain(`# ${name}/v${revision}`)
    for (const chain of chains) expect(guide?.content).toContain(chain)
    expect(guide?.content).not.toMatch(/\bchain_\w+/)
    expect(guide?.content).toContain(evidence)
    expect(guide?.content).toContain('交接示例')
  }
})

it.each(['director-brief', 'director-look', 'director-board', 'director-finish'])('publishes the packaged %s body with its catalog description', async (name) => {
  const get = await directorGuides()
  const guide = await get(name)
  const file = await readFile(new URL(`../${name}/SKILL.md`, import.meta.url), 'utf8')
  const [header, ...body] = file.replaceAll('\r\n', '\n').trim().split('\n\n')
  expect(header).toBe(`---\nname: ${name}\ndescription: ${guide?.description}\n---`)
  expect(guide?.content).toBe(`# ${String(guide?.metadata?.version)}\n\n${body.join('\n\n')}`)
  expect(guide?.content).not.toMatch(/输出协议|systemProtocol|outputProtocol|```json/)
})

it('hands an existing final script to look without a new screenplay run', async () => {
  const get = await directorGuides()
  const guide = await get('director-brief')
  const example = guide?.content.split('## 交接示例')[1]
  expect(example).toContain('只要剧本时，给出文档位置和版本后停止')
  expect(example).toContain('跳过 `write_script`，交给 `director-look`')
  expect(example).toContain('《夜渡》（文档 D7，第 3 版），15 秒')
})

it('pauses on conflicting styles and ambiguous identities before applying candidates', async () => {
  const get = await directorGuides()
  const guide = await get('director-look')
  const paragraphs = guide?.content.split('\n')
  const conflict = paragraphs?.find(line => line.includes('写实参考'))
  expect(conflict).toContain('等用户选择')
  const ambiguous = paragraphs?.find(line => line.includes('同名待确认'))
  expect(ambiguous).toContain('送信人 @char_lin 和船夫 @char_boat')
  expect(ambiguous).toContain('等待用户确认，不按名称合并或写入')
})

it('withholds compilation until the selected candidate has a verified binding', async () => {
  const get = await directorGuides()
  const guide = await get('director-look')
  const unbound = guide?.content.split('\n').find(line => line.includes('渡口只有候选编号'))
  expect(unbound).toContain('逐项确认')
  expect(unbound).toContain('核对清单与 `asset_read`')
  expect(unbound).toContain('不得交给 `compile_shots` 编译')
  const handoff = guide?.content.split('## 交接示例')[1]
  expect(handoff).toContain('D7 第 3 版')
  expect(handoff).toContain('S4 修订 2')
  expect(handoff).toContain('已确认并绑定送信人 @char_lin、渡口 @scene_ferry、信件 @prop_letter')
  expect(handoff).toContain('到分镜为止')
})

it('hands off a versioned storyboard with unique shots and a checked duration before compilation', async () => {
  const get = await directorGuides()
  const content = (await get('director-board'))?.content ?? ''
  const [board, preview] = content.split('## 选镜与预览')
  expect(board).toContain('已有有效分镜时直接核对其版本，跳过重写')
  expect(board).toContain('只要分镜时交付并停止，不编译或生成')
  expect(board).not.toContain('compile_shots')
  expect(preview).toContain('compile_shots')

  const example = content.split('\n').find(line => line.includes('《夜渡》')) ?? ''
  expect(example).toContain('分镜 B8 第 2 版，共 3 镜')
  const shots = [...example.matchAll(/(sh_[a-z0-9]+) (\d+) 秒/g)]
  expect(shots).toHaveLength(3)
  expect(new Set(shots.map(match => match[1])).size).toBe(3)
  expect(shots.reduce((total, match) => total + Number(match[2]), 0)).toBe(15)
  expect(example).toContain('合计 15 秒')
  expect(example).toContain('未编译、未插入、未生成')
})

it('keeps blocked or manually edited shots off the canvas outside the confirmed range', async () => {
  const get = await directorGuides()
  const content = (await get('director-board'))?.content ?? ''
  const [preview, insertion] = content.slice(content.indexOf('## 选镜与预览')).split('## 确认插入')
  expect(preview).toContain('`shotIds`')
  expect(preview).toContain('只要预览就停在这里')
  expect(preview).toContain('整份计划暂停插入')
  expect(preview).toContain('保留手改和已接受素材，不直接覆盖')
  expect(preview).toContain('只重编用户确认的范围')
  expect(preview).not.toContain('chain_apply')
  expect(insertion).toContain('用户明确要求插入时，调用 `compile_shots`')
  expect(insertion).toContain('插入只写画布草稿，不自动运行流程或生成视频')
  expect(insertion).toContain('另有执行授权且费用审批通过后')
})

it('limits a paid redo to the authorized shot and keeps the other accepted versions', async () => {
  const get = await directorGuides()
  const guide = await get('director-finish')
  expect(guide?.description).toContain('重做镜头')
  const [generation, tracking] = (guide?.content ?? '').split('## 跟踪原任务')
  expect(generation).toContain('只对用户明确授权的镜头调用 `flow_run`')
  expect(generation).toContain('仅当整组生成节点都获准时才用 `groupId`')
  expect(generation).toContain('每次生成和重做都重新估价，经费用策略放行后才派发')
  const example = tracking?.split('## 交接示例')[1]?.split('\n').find(line => line.includes('《夜渡》'))
  expect(example).toContain('只授权重做第二镜 sh_c3d4')
  expect(example).toContain('重新估价获批后只提交节点 N2')
  expect(example).toContain('第一镜 sh_a1b2 和第三镜 sh_e5f6 保留原版')
})

it('queries the original flow and task without resubmitting an uncertain result', async () => {
  const get = await directorGuides()
  const content = (await get('director-finish'))?.content ?? ''
  const tracking = content.split('## 跟踪原任务')[1]?.split('## 看片与审阅')[0]
  expect(tracking).toContain('`check_task`')
  expect(tracking).toContain('`genTaskId` 作为 `check_task` 的 `taskId`')
  expect(tracking).toContain('按原调用和任务 ID 只读查询')
  expect(tracking).toContain('「待核实」，请用户核实，禁止重发或换 ID 重试')
  expect(tracking).toContain('仅对已确认失败且获准重做的镜头重新估价')
  const timeout = content.split('\n').find(line => line.includes('流程 F2'))
  expect(timeout).toContain('任务 T2，查询超时，结果待核实')
  expect(timeout).toContain('继续查原任务 T2，未重新提交')
})

it('ties watch evidence to the reviewed shot and trims the selected version in source milliseconds', async () => {
  const get = await directorGuides()
  const content = (await get('director-finish'))?.content ?? ''
  const [review, handoff = ''] = content.split('## 选版与成片')
  expect(review).toContain('无法判断，请用户补充可读素材')
  expect(review).toContain('只要看片时交付观察后停止')
  expect(review).toContain('同一作品内成功的看片运行 ID')
  expect(review).toContain('多镜观察无法唯一归到镜号时暂停核实')
  expect(review).toContain('等用户选择保留、修改或重做')
  expect(handoff).toContain('仅将选定的可用片段按 `shotIds` 顺序交给 `compose_final_cut`')
  const selection = handoff.match(/选用 (M\d+) 的 (\d+)–(\d+) 秒/)
  if (!selection) throw new Error('Missing source range in the selected shot')
  const [, mediaId, from, to] = selection
  const clips = [...handoff.matchAll(/(M\d+)（(\d+)–(\d+) 毫秒）/g)]
  expect(clips.map(clip => clip[1])).toEqual(['M1', 'M2', 'M3'])
  expect(clips[1]?.slice(1)).toEqual([mediaId, String(Number(from) * 1000), String(Number(to) * 1000)])
})

it('withholds delivery until the same composition succeeds with an output media receipt', async () => {
  const get = await directorGuides()
  const content = (await get('director-finish'))?.content ?? ''
  const [instructions, example = ''] = content.split('## 交接示例')
  expect(instructions).toContain('按合成 `taskId` 用 `check_task` 查进度')
  expect(instructions).toContain('只有本次合成状态为 `succeeded` 且回执含成片媒体引用 `outputMediaId` 时才报告交付')
  const [pending, delivered] = example.split('> C7 查询成功')
  expect(pending).toContain('任务 C7 已受理，尚无成片媒体回执，暂不能交付')
  expect(pending).not.toContain('M7')
  expect(delivered).toContain('状态为 succeeded，成片媒体 ID 为 M7')
})

it('keeps external revisions on the chosen node and exports the whole canvas to a fresh directory', async () => {
  const get = await directorGuides()
  const guide = await get('director-finish')
  expect(guide?.description).toContain('Blender')
  expect(guide?.content).toContain('原上传节点的 `nodeId`')
  expect(guide?.content).toContain('导出/<画布名>')
  expect(guide?.content).toContain('第 1 集 (2)')
  expect(guide?.content).toContain('导出整张画布时省略 `nodeIds` 和 `kinds`')
})

it('distinguishes local composition from an explicit editor handoff', async () => {
  const get = await directorGuides()
  const guide = await get('director-finish')
  expect(guide?.description).toContain('剪映')
  const handoff = guide?.content.split('## 交给剪映继续编辑')[1]?.split('## 交接示例')[0]
  expect(handoff).toContain('默认用 hua 的 `compose_final_cut`，不打开剪映')
  expect(handoff).toContain('canvas_export_media')
  expect(handoff).toContain('subtitles.srt')
  expect(handoff).toContain('cua.getApp')
  expect(handoff).toContain('直接把文件夹拖入剪映')
  expect(handoff).toContain('会员素材的使用、开通会员和发布由用户完成')
  expect(handoff).toContain('不读取或修改已有草稿')
})

it.each([
  ['hua-plugin', 'example', 4, ['canvas_read', 'canvas_add_nodes', 'generate_image', 'plugin_manager', 'list_models', 'model-plugin']],
  ['model-plugin', 'template', 5, ['ctx.mediaReview.register', 'setup', 'submit', 'find', 'inspect', 'remove', 'channels', 'authHeaders', 'sign', 'settings', 'plugin_manager', 'install_bundle', 'list_models', 'canvas_add_nodes', 'generate_video', 'check_task']],
] as const)('gives the assistant every %s file and its usage instructions', async (name, folder, revision, terms) => {
  const get = await directorGuides()
  const guide = await get(name)
  expect(guide?.metadata?.version).toBe(`${name}/v${revision}`)
  const example = new URL(`../${name}/${folder}/`, import.meta.url)
  const files = await readdir(example, { recursive: true, withFileTypes: true })
  for (const file of files.filter(entry => entry.isFile())) {
    const source = await readFile(join(file.parentPath, file.name), 'utf8')
    expect(guide?.content).toContain(source.trim())
  }
  for (const term of terms) expect(guide?.content).toContain(`\`${term}\``)
})

it('explains spending and restart results for interface plugins', async () => {
  const guide = await (await directorGuides())('hua-plugin')
  expect(guide?.content).toMatch(/「生成前问我」或「直接生成」/)
  expect(guide?.content).toContain('restart-required')
})

it('tests the independent relay before asking for installation', async () => {
  const get = await directorGuides()
  for (const name of ['hua-plugin', 'model-plugin']) {
    expect((await get(name))?.content).toContain('不改安装目录')
  }
  const content = (await get('model-plugin'))!.content
  expect(content).toContain("protocol: 'volcengine'")
  expect(content).toMatch(/模拟的 `context.transport.request`[^]*停下等用户明确同意[^]*`install_bundle`/)
  expect(content).toContain('密钥不得进入对话、日志、源码或测试')
})

it('keeps the key out of the conversation and out of the plugin', async () => {
  const guide = await (await directorGuides())('model-plugin')
  expect(guide?.content).toContain('不要向用户要密钥')
  expect(guide?.content).toContain('「设置 → 生成服务 → 添加服务」')
})

describe('model plugin template', () => {
  const directory = new URL('../model-plugin/template/', import.meta.url)
  const connection = 'http://127.0.0.1:9234/v1'

  async function vendor() {
    const template = await import(new URL('index.js', directory).href) as { apply: (ctx: object) => void }
    const register = vi.fn<(vendor: GenerationVendor) => () => void>(() => () => {})
    template.apply({ effect: (run: () => unknown) => run(), connections: { registerGenerationVendor: register } })
    return register.mock.calls[0]![0]
  }

  /** 回放厂商响应，并记录请求地址。 */
  function upstream(...responses: readonly Response[]) {
    const urls: string[] = []
    const pending = [...responses]
    const transport = { request: async (input: RequestInfo | URL) => {
      urls.push(new Request(input).url)
      return pending.shift() ?? Response.error()
    } }
    const context = { baseUrl: connection, transport, submissionToken: 'token', providerTaskId: 'job' }
    return { urls, transport, context }
  }
  const task = { config: { prompt: '清晨', ratio: '16:9' }, media: [] }

  it('loads without any package outside Node', async () => {
    const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8')) as Record<string, unknown>
    for (const field of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
      expect(manifest).not.toHaveProperty(field)
    }
    const source = await readFile(new URL('index.js', directory), 'utf8')
    const imports = [...source.matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(match => match[1])
    expect(imports.filter(name => !name?.startsWith('node:'))).toEqual([])
  })

  it.each([
    [Response.json({ data: [] }), 'ok'],
    [Response.json({}), 'unverified'],
    [new Response('', { status: 401 }), 'auth'],
    [new Response('', { status: 503 }), 'unavailable'],
  ])('reports connection test %# as %s', async (response, outcome) => {
    const { probe } = await vendor()
    if (typeof probe !== 'function') throw new Error('River must provide a connection test function')
    const { transport, urls } = upstream(response)
    const signal = new AbortController().signal
    expect(await probe({ kind: 'image', format: 'river-v1', baseUrl: connection, transport, signal })).toMatchObject({ outcome })
    expect(urls).toEqual([connection + '/models'])
  })

  it('leaves HTTPS results to Hua and reads a local result through the connection', async () => {
    const start = (await vendor()).models[0]!.callers[0]!.start
    const remote = upstream(Response.json({ url: 'https://cdn.example/still.png' }))
    expect(await start(task as never, remote.context as never)).toMatchObject({ outputs: [{ url: 'https://cdn.example/still.png' }] })
    expect(remote.urls).toEqual([connection + '/images'])
    const png = Buffer.from('\x89PNG', 'latin1')
    const local = upstream(Response.json({ url: connection + '/files/still.png' }), new Response(png))
    expect(await start(task as never, local.context as never)).toMatchObject({
      outputs: [{ url: 'data:image/png;base64,' + png.toString('base64') }],
    })
    expect(local.urls).toEqual([connection + '/images', connection + '/files/still.png'])
  })

  it.each([
    ['\x89PNG\r\n', 'image/png'], ['\xff\xd8\xff\xe0', 'image/jpeg'], ['GIF89a', 'image/gif'], ['RIFF\n\0\0\nWEBPVP8 ', 'image/webp'],
    ['\0\0\n\x18ftypmp42', 'video/mp4'], ['\x1a\x45\xdf\xa3', 'video/webm'],
    ['<html>', undefined], ['RIFF\0\0\0\0WAVE', undefined], ['', undefined],
  ])('reads the type of a local result %j from its bytes', async (content, mime) => {
    const poll = (await vendor()).models[1]!.callers[0]!.poll!
    const bytes = Buffer.from(content, 'latin1')
    const { context } = upstream(
      Response.json({ id: 'job', status: 'succeeded', url: connection + '/files/result', seconds: 4 }),
      new Response(bytes, { headers: { 'content-type': 'image/png; name=still.png' } }))
    const result = poll(task as never, context as never)
    if (mime) expect(await result).toMatchObject({ outputs: [{ url: `data:${mime};base64,${bytes.toString('base64')}` }] })
    else await expect(result).rejects.toThrow('River 返回的文件')
  })

  async function pollSeconds(seconds: unknown) {
    const poll = (await vendor()).models[1]!.callers[0]!.poll!
    const { context } = upstream(Response.json({ id: 'job', status: 'succeeded', url: 'https://cdn.example/a.mp4', seconds }))
    return poll(task as never, context as never)
  }

  it.each([[4, 4], [0.5, 0.5], ['4', 4], ['4.5', 4.5]])('reports video seconds %j as the number %d', async (seconds, expected) => {
    expect((await pollSeconds(seconds)).usage).toStrictEqual({ durationSeconds: expected })
  })

  it.each([
    { seconds: undefined }, { seconds: null }, { seconds: true }, { seconds: [4] }, { seconds: {} }, { seconds: 0 }, { seconds: -1 },
    { seconds: '' }, { seconds: ' ' }, { seconds: '0' }, { seconds: '-4' }, { seconds: '4s' }, { seconds: '0x4' }, { seconds: 'Infinity' },
    { seconds: '9'.repeat(400) },
  ])('rejects the video receipt $seconds', async ({ seconds }) => {
    await expect(pollSeconds(seconds)).rejects.toThrow('River 没有返回有效的视频时长')
  })

  it.each([
    [{ id: 'job', status: 'running' }, { status: 'running', providerTaskId: 'job' }],
    [{ id: 'job', status: 'failed' }, { status: 'failed', providerTaskId: 'job' }],
    [{ id: 'job', status: 'succeeded', url: 'https://cdn.example/a.mp4', seconds: 4 }, { status: 'succeeded', usage: { durationSeconds: 4 } }],
    [{ id: 'job', status: 'expired' }, undefined],
    [{ id: 'other', status: 'running' }, undefined],
  ])('reads the video receipt %j', async (receipt, expected) => {
    const poll = (await vendor()).models[1]!.callers[0]!.poll!
    const { context, urls } = upstream(Response.json(receipt))
    const result = poll(task as never, context as never)
    if (expected) expect(await result).toMatchObject(expected)
    else await expect(result).rejects.toThrow('River')
    expect(urls).toEqual([connection + '/videos/job'])
  })
})
