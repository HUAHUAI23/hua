/** `dsh hua-run`：在命令行完成任务，与桌面版共用画布、角色、会话和生成设置。 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { configureByok, withApp } from './fixtures.ts'
import { collectInvocations, createScriptedLlmServer } from './fixtures/three-shot-llm.ts'
import { useChinese } from './helpers/creation.ts'
import { enabledPlugins, finalOf, huaRun, type HuaRunOptions } from './helpers/hua-run.ts'

type ByokOptions = NonNullable<Parameters<typeof configureByok>[1]>

const drawn = '图片已生成。'
const refused = '没有生成图片。'

const chooseImage = { name: 'canvas_set_default', input: { kind: 'image', model: 'image/openai/gpt-image-1' } }
const addLighthouse = { name: 'canvas_add_nodes', input: {
  nodes: [{ nodeType: 'image_generation', title: '灯塔', prompt: '雾中的白色灯塔', model: 'image/openai/gpt-image-1' }],
} }
const addedNode = (text = '') => /^([a-f0-9-]+) \[image_generation\]/mu.exec(text)?.[1]

/** 建一个生图节点并提交，收到结果通知后答复。 */
const drawScript: NonNullable<ByokOptions['llm']> = options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
  const calls = collectInvocations(blocks)
  if (!calls.length) return addLighthouse
  const nodeId = addedNode(calls[0]?.text)
  if (!nodeId) return `没有找到节点：${calls[0]?.text ?? ''}`
  if (calls.length === 1) return chooseImage
  if (calls.length === 2) return { name: 'generate_image', input: { nodeId } }
  if (calls[2]?.failed) return refused
  return blocks.some(block => block.text?.includes('媒体 ID：')) ? drawn : '已提交，等待结果。'
})

async function withHome(run: (options: HuaRunOptions & { requests: unknown[] }) => Promise<void>, options: ByokOptions = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hua-run-')))
  try {
    const providers = await configureByok(home, options)
    const workspace = join(home, '雾港')
    await mkdir(workspace)
    try {
      await run({ home, workspace, env: providers.env, requests: providers.requests })
    } finally {
      await providers.close()
    }
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 })
  }
}

function rows(home: string, sql: string) {
  const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}

test('命令行与桌面版先后使用同一工作区，互相看到画布、角色和会话', async () => {
  test.setTimeout(240_000)
  const episodes = ['第 1 集 雾港', '第 2 集 回信']
  const done = '已拆成两张画布，并建立了角色林岚。'
  const hello = '打个招呼'
  const tools: Record<'desktop' | 'cli', readonly string[]> = { desktop: [], cli: [] }
  await withApp(async app => {
    await useChinese(app.page)
    await app.openCanvas()
    await app.chat(hello)
    await expect(app.page.getByText('你好，我在。', { exact: true })).toBeVisible()
    const workspace = String(rows(app.home, 'SELECT path FROM canvas_workspaces')[0]!.path)
    await writeFile(join(workspace, '剧本.md'), `${episodes[0]}\n守塔人林岚在码头拾起一封信。\n${episodes[1]}\n林岚拆开信封。\n`)
    const cli = { home: app.home, workspace, env: app.env }

    const occupied = await huaRun(['--json', '拆分剧本'], cli)
    expect(occupied.code).toBe(3)
    expect(occupied.stderr).toContain('不能加载 --patch')
    expect(JSON.parse(occupied.stdout)).toMatchObject({ type: 'error' })

    await app.restart(undefined, async () => {
      const result = await huaRun(['--json', '拆分剧本，并建立角色林岚'], cli)
      expect(result.code, result.stderr).toBe(0)
      const final = finalOf(result)
      expect(final).toMatchObject({ workspace, text: done, reason: { kind: 'completed' } })
      expect(final.canvases.map(canvas => canvas.title)).toEqual(episodes)
      expect(result.stdout).toContain('未命名画布')
    })
    await expect(app.page.locator('[data-row-key^="session:"]').filter({ hasText: '拆分剧本' })).toBeVisible()
    await app.reopenCanvas(/第 1 集 雾港/u)
    await expect(app.page.locator('.react-flow__node').filter({ hasText: '守塔人林岚' })).toBeVisible()
    await app.openAssetsBoard()
    await app.expectAssetVisible('林岚')
  }, {
    asyncProviders: {},
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, (blocks, available) => {
      if (blocks.some(block => block.text?.includes(hello))) {
        if (available.length) tools.desktop = available
        return '你好，我在。'
      }
      if (!blocks.some(block => block.text?.includes('拆分剧本'))) return options.defaultReply
      if (available.length) tools.cli = available
      const calls = collectInvocations(blocks)
      const failed = calls.find(call => call.failed)
      if (failed) return failed.text
      if (!calls.length) return { name: 'list_canvases', input: {} }
      if (calls.length === 1) return { name: 'split_text_to_canvases', input: {
        source: { kind: 'file', id: '剧本.md' },
        parts: [{ title: episodes[0], start: episodes[0], end: episodes[1] }, { title: episodes[1], start: episodes[1] }],
      } }
      if (calls.length === 2) return { name: 'create_asset', input: { type: 'character', name: '林岚', description: '守塔人' } }
      return done
    }),
  })
  // 模型实际收到的工具。命令行不多出工具，只缺云端账号类：登录凭据由桌面主进程保存，命令行没有登录状态。
  expect(tools.desktop.length).toBeGreaterThan(50)
  expect(tools.cli.filter(name => !tools.desktop.includes(name))).toEqual([])
  expect(tools.desktop.filter(name => !tools.cli.includes(name)).sort()).toEqual([
    'list_orders', 'list_plans', 'list_transactions', 'read_account', 'read_balance', 'read_membership',
  ])
})

test('桌面版持有工作区时命令行在同一个 Host 新建画布并继续会话', async () => {
  test.setTimeout(180_000)
  const ready = Promise.withResolvers<void>()
  const edited = Promise.withResolvers<void>()
  await withApp(async app => {
    await useChinese(app.page)
    await app.openCanvas()
    const workspace = String(rows(app.home, 'SELECT path FROM canvas_workspaces')[0]!.path)
    const cli = { home: app.home, workspace, env: app.env, desktop: true }
    const result = await huaRun(['--json', '新建雾港'], cli)
    expect(result.code, result.stderr + result.stdout).toBe(0)
    const final = finalOf(result)
    expect(final).toMatchObject({ workspace, text: '已经建好。', reason: { kind: 'completed' } })
    expect(final.canvases.map(canvas => canvas.title)).toContain('命令行雾港')
    await app.page.getByRole('button', { name: '你的画布', exact: true }).click()
    await app.page.getByRole('list').getByTitle('命令行雾港').click()
    await app.waitForNode('灯塔')

    // 让窗口和命令行在同一张已打开的画布上先后写入，窗口无须重启或重新加载。
    const pending = huaRun(['--json', '--continue', '继续之前的话题'], cli)
    try {
      const early = await Promise.race([ready.promise, pending])
      expect(early, early?.stderr).toBeUndefined()
      await app.page.getByRole('button', { name: '新建节点', exact: true }).click()
      await app.page.locator('[data-node-kind="text"]').click()
      await expect(app.page.locator('.react-flow__node-text')).toBeVisible()
    } finally {
      edited.resolve()
    }
    const next = await pending
    expect(next.code, next.stderr).toBe(0)
    expect(finalOf(next)).toMatchObject({ sessionId: final.sessionId, text: '上次创建了雾港。' })
    await app.waitForNode('码头')
    await expect(app.page.locator('.react-flow__node-text')).toBeVisible()
    expect(rows(app.home, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, async blocks => {
      const text = blocks.map(block => block.text).join(' ')
      if (!text.includes('新建雾港')) return options.defaultReply
      const calls = collectInvocations(blocks)
      if (text.includes('继续之前的话题')) {
        if (calls.length > 2) return '上次创建了雾港。'
        ready.resolve()
        await edited.promise
        return { name: 'canvas_add_nodes', input: { nodes: [{ ...addLighthouse.input.nodes[0], title: '码头' }] } }
      }
      if (!calls.length) return { name: 'create_canvas', input: { title: '命令行雾港' } }
      if (calls.length === 1) return addLighthouse
      return calls.find(call => call.failed)?.text ?? '已经建好。'
    }),
  })
})

test('命令行断开后桌面版继续轮询，重新接入只取回原结果', async () => {
  test.setTimeout(180_000)
  const polled = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await withApp(async app => {
    await useChinese(app.page)
    await app.openCanvas()
    const workspace = String(rows(app.home, 'SELECT path FROM canvas_workspaces')[0]!.path)
    const cli = { home: app.home, workspace, env: app.env, desktop: true }
    const denied = await huaRun(['--json', '画一张灯塔'], cli)
    expect(denied.code, denied.stderr).toBe(2)
    expect(app.requests).toHaveLength(0)
    let stop = () => {}
    const sent = huaRun(['--json', '--allow-spend', '画一张灯塔'], {
      ...cli, onStart: child => { stop = () => { child.kill('SIGINT') } },
    })
    try {
      const early = await Promise.race([polled.promise, sent])
      expect(early, early?.stderr).toBeUndefined()
      const busy = await huaRun(['--json', '--continue', '重复画'], cli)
      expect(busy.code, busy.stderr).toBe(3)
      expect(busy.stderr).toContain('正在执行另一条')
      expect(rows(app.home, 'SELECT status,attempt FROM gen_tasks')).toMatchObject([{ status: 'running', attempt: 1 }])
    } finally {
      stop()
      release.resolve()
    }
    const stopped = await sent
    expect(stopped.code, stopped.stderr).toBe(130)
    const resumed = await huaRun(['--resume', '--json', '--export', '桌面结果'], cli)
    expect(resumed.code, resumed.stderr).toBe(0)
    const final = finalOf(resumed)
    expect(final.tasks).toMatchObject([{ status: 'succeeded' }])
    expect(final.exported).toHaveLength(1)
    expect(await readFile(final.exported![0]!)).toEqual(await readFile(final.files[0]!))
    expect(app.requests).toHaveLength(1)
    expect(rows(app.home, 'SELECT status,attempt FROM gen_tasks')).toMatchObject([{ status: 'succeeded', attempt: 1 }])
  }, {
    llm: drawScript, asyncImage: true,
    beforePoll: async () => { polled.resolve(); await release.promise },
  })
})

test('内置、图片回放与异步回放插件按加载器的模块名注册预留厂商', async () => {
  const image = new URL('./image-provider.mjs', import.meta.url).href
  const replay = new URL('./async-provider-plugin.mjs', import.meta.url).href
  const ark = '@hua/generation-volcengine-ark'
  for (const { options, openai, volcengine } of [
    { options: { builtInGeneration: true }, openai: '@hua/generation-openai-images', volcengine: ark },
    { options: {}, openai: image, volcengine: ark },
    { options: { asyncProviders: {} }, openai: replay, volcengine: replay },
  ]) {
    await withHome(async cli => {
      const result = await huaRun(['--json', '你好'], cli)
      expect(result.code, result.stderr).toBe(0)
      expect(rows(cli.home, "SELECT vendor_id, module FROM hua_vendor_plugins WHERE vendor_id IN ('openai', 'volcengine') ORDER BY vendor_id")).toEqual([
        { vendor_id: 'openai', module: openai },
        { vendor_id: 'volcengine', module: volcengine },
      ])
    }, options)
  }
})

test('命令行不启用界面插件和网页服务，Host 插件与桌面版一致', async () => {
  const home = await mkdtemp(join(tmpdir(), 'hua-run-'))
  try {
    const [cli, desktop, web] = await Promise.all([
      enabledPlugins('hua-run', home), enabledPlugins('hua', home), enabledPlugins('hua-web', home),
    ])
    for (const name of ['@hua/generation-google-genai', '@hua/generation-openai-images', '@hua/generation-volcengine-ark']) {
      expect([cli, desktop, web].every(profile => profile.has(name))).toBe(true)
    }
    const isClient = (name: string) => /\/client$|\/(?:dsh-client-)?ui-/u.test(name)
    expect(desktop.size).toBeGreaterThan(150)
    expect(desktop.has('@hua/ui-knowledge')).toBe(true)
    expect([...cli].filter(isClient)).toEqual([])
    expect(cli.has('@deepseek-ai/dsh-host-webserver')).toBe(false)
    expect(cli.has('@hua/credentials-keychain')).toBe(true)
    expect([...desktop].filter(name => !cli.has(name) && !isClient(name)).sort()).toEqual([
      // 命令行可以使用随包的凭据进程，但不启用桌面云端账号。
      '@hua/account', '@hua/account-platform', '@deepseek-ai/dsh-mcp-account',
      // 依赖 DeepSeek 账号，桌面版中也不会启动。
      '@deepseek-ai/dsh-llm-deepseek-api-key', '@deepseek-ai/dsh-web-deepseek-api', '@deepseek-ai/dsh-web-search-deepseek',
      // 网页服务，以及只为窗口提供内容的插件。
      '@deepseek-ai/dsh-api-remotes', '@deepseek-ai/dsh-client-hmr', '@deepseek-ai/dsh-client-locale',
      '@deepseek-ai/dsh-client-modules', '@deepseek-ai/dsh-client-resources', '@deepseek-ai/dsh-client-script-realm',
      '@deepseek-ai/dsh-client-script-realm-iframe', '@deepseek-ai/dsh-client-shortcuts', '@deepseek-ai/dsh-cordis-client-runner',
      '@deepseek-ai/dsh-harness-dev-context', '@deepseek-ai/dsh-hmr', '@deepseek-ai/dsh-host-directory-picker-auto',
      '@deepseek-ai/dsh-host-open-in-app', '@deepseek-ai/dsh-host-webserver', '@deepseek-ai/dsh-shared-texture',
      '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-web-app/startup',
    ].sort())
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('允许直接生成时返回图片文件，密钥不出现在输出和会话记录中', async () => {
  await withHome(async cli => {
    const result = await huaRun(['--json', '--allow-spend', '画一张灯塔'], cli)
    expect(result.code, result.stderr).toBe(0)
    const final = finalOf(result)
    expect(final.text).toBe(drawn)
    expect(final.tasks).toMatchObject([{ status: 'succeeded' }])
    expect(final.canvases).toHaveLength(1)
    expect(final.files).toEqual(final.tasks[0]!.files)
    expect((await readFile(final.files[0]!)).subarray(1, 4).toString()).toBe('PNG')

    // 逐次确认的设置没有改变，下一次运行仍需要确认。
    const next = await huaRun(['画一张灯塔'], cli)
    expect(next.code).toBe(2)
    expect(cli.requests).toHaveLength(1)

    const secret = cli.env.HUA_MOCK_API_KEY!
    const saved = await readdir(join(cli.home, 'dsh'), { recursive: true, withFileTypes: true })
    const texts = await Promise.all(saved.filter(file => file.isFile()).map(file => readFile(join(file.parentPath, file.name), 'utf8')))
    for (const text of [result.stdout, result.stderr, next.stdout, next.stderr, ...texts]) expect(text.includes(secret)).toBe(false)
  }, { llm: drawScript })
})

test('在非 Git 工作区写入 Markdown 后，文字和 JSON 均列出实际文件', async () => {
  await withHome(async cli => {
    for (const json of [true, false]) {
      const path = join(cli.workspace, json ? '剧本.md' : '分镜.md')
      const result = await huaRun([...json ? ['--json'] : [], json ? '写剧本' : '写分镜'], cli)
      expect(result.code, result.stderr).toBe(0)
      expect(await readFile(path, 'utf8')).toBe('灯塔')
      if (json) expect(finalOf(result).files).toEqual([path])
      else expect(result.stdout).toContain(`文件：${path}`)
    }
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (collectInvocations(blocks).length) return '已写入。'
      const file = blocks.some(block => block.text?.includes('写剧本')) ? '剧本.md' : '分镜.md'
      return { name: 'write', input: { file_path: file, content: '灯塔' } }
    }),
  })
})

test('新建生成任务无法从桌面取密钥时说明原因，不向厂商提交', async () => {
  await withHome(async cli => {
    const result = await huaRun(['--json', '--allow-spend', '画一张灯塔'], {
      ...cli, env: { ...cli.env, HUA_MOCK_IMAGE_DESKTOP_CREDENTIALS: '1' },
    })
    expect(result.code, result.stderr).toBe(1)
    expect(finalOf(result).tasks, result.stderr).toMatchObject([{
      status: 'failed', errorCode: 'HUA_GEN_CONNECTION_MISSING', message: expect.stringContaining('允许命令行使用已保存的密钥'),
    }])
    expect(cli.requests).toHaveLength(0)
  }, { llm: drawScript })
})

test('不能在终端确认时停止，不提交生成', async () => {
  await withHome(async cli => {
    const result = await huaRun(['画一张灯塔'], cli)
    expect(result.code).toBe(2)
    expect(result.stderr).toMatch(/操作：generate_image[\s\S]*模型：[\s\S]*数量：1[\s\S]*参考费用：/u)
    expect(result.stderr).toContain('--allow-spend')
    expect(cli.requests).toEqual([])
    expect(rows(cli.home, 'SELECT id FROM gen_tasks')).toEqual([])
  }, { llm: drawScript })
})

test('桌面版设为直接生成时不再确认', async () => {
  await withHome(async cli => {
    await mkdir(join(cli.home, 'profiles/hua'), { recursive: true })
    await writeFile(join(cli.home, 'profiles/hua/cordis.patch.yml'), '- id: hua-policy\n  config: { autonomy: full_auto }\n')
    const result = await huaRun(['画一张灯塔'], cli)
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain(drawn)
    expect(result.stderr).not.toContain('需要确认生成')
    expect(cli.requests).toHaveLength(1)
  }, { llm: drawScript })
})

test('在终端确认后生成，拒绝时不提交', async () => {
  await withHome(async cli => {
    const rejected = await huaRun(['画一张灯塔'], { ...cli, answers: ['n'] })
    expect(rejected.code, rejected.stdout).toBe(0)
    expect(rejected.stdout).toContain(refused)
    expect(cli.requests).toEqual([])
    const approved = await huaRun(['画一张灯塔'], { ...cli, answers: ['y'] })
    expect(approved.code, approved.stdout).toBe(0)
    expect(approved.stdout).toContain(drawn)
    const file = /文件：(\S+)/u.exec(approved.stdout)?.[1]
    expect(file && existsSync(file)).toBe(true)
    expect(cli.requests).toHaveLength(1)
  }, { llm: drawScript })
})

test('助手提问时没有界面可以回答，任务继续而不是一直等待', async () => {
  await withHome(async cli => {
    const result = await huaRun(['帮我定个风格'], cli)
    expect(result.code, result.stderr).toBe(0)
    expect(result.stdout).toContain('按默认风格继续。')
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const [asked] = collectInvocations(blocks)
      if (!asked) return { name: 'ask_user_question', input: { questions: [{ id: 'style', header: '风格', question: '用哪种风格？', options: [{ label: '水彩' }, { label: '写实' }] }] } }
      return asked.failed ? '按默认风格继续。' : `没有预期的结果：${asked.text ?? ''}`
    }),
  })
})

test('按工作区继续上次会话，缺失时不创建空会话', async () => {
  await withHome(async cli => {
    const missing = await huaRun(['--json', '--continue', '接着写'], cli)
    expect(missing.code).toBe(1)
    expect(missing.stderr).toContain('找不到此工作区')
    const first = await huaRun(['--json', '记住灯塔'], cli)
    expect(first.code, first.stderr).toBe(0)
    const next = await huaRun(['--json', '--continue', '接着写'], cli)
    expect(next.code, next.stderr).toBe(0)
    expect(finalOf(next)).toMatchObject({ sessionId: finalOf(first).sessionId, text: '灯塔亮了。' })
  }, {
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      const text = blocks.map(block => block.text).join(' ')
      return text.includes('记住灯塔') && text.includes('接着写') ? '灯塔亮了。' : '记住了。'
    }),
  })
})

test('等待生成时按 Ctrl+C 退出，在另一会话结束后恢复原任务并导出，不重复提交', async () => {
  test.setTimeout(180_000)
  const polled = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  await withHome(async cli => {
    let stop = () => {}
    const interrupted = huaRun(['--json', '--allow-spend', '画一张灯塔'], { ...cli, onStart: child => { stop = () => { child.kill('SIGINT') } } })
    const early = await Promise.race([polled.promise, interrupted])
    expect(early, early?.stderr).toBeUndefined()
    stop()
    const stopped = await interrupted
    expect(stopped.code).toBe(130)
    expect(stopped.stdout).toContain('"status":"running"')
    const { sessionId } = JSON.parse(stopped.stdout.split('\n')[0]!) as { sessionId: string }
    const task = () => rows(cli.home, 'SELECT status,provider_task_id,attempt FROM gen_tasks')
    expect(task()).toMatchObject([{ status: 'running', attempt: 1 }])
    expect(task()[0]!.provider_task_id).toBeTruthy()
    release.resolve()

    const later = await huaRun(['--json', '你好'], cli)
    expect(later.code, later.stderr).toBe(0)
    expect(task()).toMatchObject([{ status: 'running', attempt: 1 }])
    expect(cli.requests).toHaveLength(1)
    expect(finalOf(later).tasks).toEqual([])
    // 前一个会话的结果不在这次任务中送达，也不会为它再次调用模型。
    expect(rows(cli.home, "SELECT state FROM gen_task_deliveries WHERE state != 'pending'")).toEqual([])

    const args = ['--json', '--resume', '--session-id', sessionId, '--export', '成果']
    const locked = join(cli.home, 'credentials.enc')
    await writeFile(locked, '桌面版密文', { flag: 'wx' })
    const unavailable = await huaRun(args, cli)
    expect(unavailable.code, unavailable.stderr).toBe(1)
    expect(unavailable.stderr).toContain('桌面版保存的密钥')
    expect(task()).toMatchObject([{ status: 'running', attempt: 1 }])
    expect(await readFile(locked, 'utf8')).toBe('桌面版密文')
    await rm(locked)

    const resumed = await huaRun(args, cli)
    expect(resumed.code, resumed.stderr).toBe(0)
    expect(resumed.stdout).toContain('"status":"succeeded"')
    const final = finalOf(resumed)
    expect(final).toMatchObject({ sessionId, tasks: [{ status: 'succeeded' }] })
    expect(final.exported).toHaveLength(1)
    expect(final.exported![0]).toContain(join(cli.workspace, '成果'))
    expect(await readFile(final.exported![0]!)).toEqual(await readFile(final.files[0]!))
    await writeFile(final.exported![0]!, '用户已编辑')
    const again = await huaRun(args, cli)
    expect(again.code, again.stderr).toBe(0)
    expect(await readFile(final.exported![0]!, 'utf8')).toBe('用户已编辑')
    expect(finalOf(again).exported).not.toEqual(final.exported)
    expect(task()).toMatchObject([{ status: 'succeeded', attempt: 1 }])
    expect(cli.requests).toHaveLength(1)
  }, {
    asyncImage: true,
    beforePoll: async () => {
      polled.resolve()
      await release.promise
    },
    llm: options => createScriptedLlmServer({ apiKey: options.apiKey }, blocks => {
      if (blocks.some(block => block.text?.includes('你好'))) return '你好。'
      const calls = collectInvocations(blocks)
      if (!calls.length) return addLighthouse
      const nodeId = addedNode(calls[0]?.text)
      if (calls.length === 1) return chooseImage
      return calls.length === 2 ? { name: 'generate_image', input: { nodeId } } : '已提交，等待结果。'
    }),
  })
})

test('没有连接模型时说明去哪里设置', async () => {
  await withHome(async cli => {
    await writeFile(join(cli.home, 'providers.yml'), '[]\n')
    const result = await huaRun(['--json', '你好'], cli)
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stdout)).toMatchObject({ type: 'error' })
    expect(result.stdout).toContain('请先在桌面版的设置中连接模型')
  })
})

test('需要桌面版保存的密钥时说明原因，不读取也不改动密文', async () => {
  await withHome(async cli => {
    const file = join(cli.home, 'credentials.enc')
    await writeFile(file, 'sealed')
    await mkdir(join(cli.home, 'profiles/hua'), { recursive: true })
    await writeFile(join(cli.home, 'profiles/hua/cordis.patch.yml'), `
- id: agent-default-model
  config: { provider: saved, model: saved-model }
- id: llm-pi-ai
  config:
    providers:
      saved: { displayName: Saved, api: anthropic-messages, baseURL: 'http://127.0.0.1:9', apiKeyEnv: SAVED_KEY, models: [{ id: saved-model }] }
`)
    await writeFile(join(cli.home, 'providers.yml'), '[]\n')
    const digest = async () => createHash('sha256').update(await readFile(file)).digest('hex')
    const before = await digest()
    const result = await huaRun(['--json', '你好'], cli)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('允许命令行使用已保存的密钥')
    expect(await digest()).toBe(before)
  })
})
