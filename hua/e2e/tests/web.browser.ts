/** 真实浏览器、正式密码登录和 Host。模型沿用桌面端的本机回放。 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createInterface } from 'node:readline'
import { expect, test, type Page, type WebSocketRoute } from 'playwright/test'
import { catServer, draw, orange } from '../cat-script.ts'
import { configureByok, mediaImportEnv, waitForEditorLayout, waitForInitialSession } from '../fixtures.ts'
import { startRiverVendor } from '../fixtures/river-vendor.ts'
import { createScriptedLlmServer } from '../fixtures/three-shot-llm.ts'
import { MOCK_PNG_BASE64 } from '../fixtures/three-shot-media.ts'
import { startAccountCloud } from '../fixtures/account-cloud.ts'
import { approveSpend } from '../helpers/approval.ts'
import { captureThemes, dropVideo, openFirstSession, sendMessage, sendOrdinaryMessage, useChinese } from '../helpers/creation.ts'
import { annotateUpload, checkAnnotationWarning } from '../helpers/image-annotation.ts'
import { collageUploads } from '../helpers/image-collage.ts'
import { cropUpload } from '../helpers/image-crop.ts'
import { uploadAndSeekVideo } from '../helpers/media.ts'
import { connectAndGenerate, modelPluginAssistant, resumeAndRemove } from '../helpers/model-plugin.ts'
import { closeConnectionResult, generateImage } from '../helpers/product-ui.ts'

const sensitiveField = /refresh_?token|access_?token|device_?code|pkce_?verifier/iu

interface WebCloud {
  origin: string
  catalogKey: string
  publicKey: { kid: string; x: string }
}

interface WebOptions {
  productModels?: boolean
  releaseUrl?: string
  restart?: boolean
  replay?: Parameters<typeof configureByok>[1]
}

async function withWeb(page: Page, run: (requests: unknown[], restarted: boolean, home: string) => Promise<void>, options: WebOptions = {}, cloud?: WebCloud) {
  const home = await mkdtemp(join(tmpdir(), 'hua-e2e-web-'))
  const password = randomBytes(18).toString('hex')
  try {
    const providers = cloud || options.productModels ? undefined : await configureByok(home, options.replay)
    try {
      await launch(false)
      if (cloud || options.restart) await launch(true)
    } finally { await providers?.close() }

    async function launch(restarted: boolean) {
      const host = spawn(process.execPath, [
        '--import', 'tsx/esm', 'apps/cli/src/bin.ts', '--profile', 'hua-web',
        ...(providers ? ['--patch', providers.env.HUA_DESKTOP_MODEL_PATCH] : []), '--no-open', '--port', '0',
      ], {
        cwd: resolve(import.meta.dirname, '../../..'),
        env: { ...process.env, ...providers?.env, ...mediaImportEnv(), HOME: home,
          HUA_WEB_VERSION: '1.2.3', HUA_WEB_RELEASE_URL: options.releaseUrl ?? '',
          HUA_HOME: home, DSH_HOME: join(home, 'dsh'), HUA_CLOUD_ENVIRONMENT: 'development',
          HUA_ACCOUNT_API_BASE_URL: cloud?.origin ?? '', HUA_AI_GATEWAY_BASE_URL: cloud?.origin ?? '',
          HUA_MODEL_MODE: cloud || options.productModels ? 'real' : 'mock',
          HUA_CATALOG_PUBLIC_KEYS: cloud ? JSON.stringify({ [cloud.origin]: [{ kid: 'catalog', x: cloud.catalogKey }] }) : '{}',
          HUA_ENTITLEMENT_PUBLIC_KEYS: cloud ? JSON.stringify({ [cloud.origin]: [cloud.publicKey] }) : '{}' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      const closed = once(host, 'close')
      const startup = setTimeout(() => host.kill('SIGKILL'), 60_000)
      let startupError = ''
      host.stderr.setEncoding('utf8').on('data', (chunk: string) => { startupError = (startupError + chunk).slice(-3000) })
      const output = createInterface({ input: host.stdout })
      try {
        for await (const line of output) {
          if (!line.startsWith('hua: ')) continue
          clearTimeout(startup)
          const origin = new URL(line.slice(5)).origin
          await page.goto(origin)
          if (restarted) {
            await page.getByLabel('密码', { exact: true }).fill(password)
            await page.getByRole('button', { name: '登录' }).click()
          } else {
            await page.getByLabel('新密码', { exact: true }).fill(password)
            await page.getByLabel('再次输入新密码').fill(password)
            await page.getByRole('button', { name: '设置密码并进入' }).click()
          }
          await expect(page).toHaveURL(origin + '/')
          await run(providers?.requests ?? [], restarted, home)
          expect(sensitiveField.test(startupError)).toBe(false)
          await page.goto('about:blank')
          return
        }
        throw new Error('浏览器版在公布访问地址前退出\n' + (providers ? startupError.replaceAll(providers.env.HUA_MOCK_API_KEY, '[redacted]') : startupError))
      } finally {
        clearTimeout(startup)
        host.kill()
        const force = setTimeout(() => host.kill('SIGKILL'), 5000)
        try { await closed } finally { clearTimeout(force) }
      }
    }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 5 }) }
}

// 只切断浏览器与 Host 的连接。断线期间阻止下一条连接到达 Host。
async function interceptConnection(page: Page) {
  let connected: { client: WebSocketRoute; server: WebSocketRoute } | undefined
  let gate: Promise<void> | undefined
  await page.routeWebSocket('**/api/remote.mux', async client => {
    if (gate) await gate
    const server = client.connectToServer()
    const connection = { client, server }
    server.onMessage(message => {
      connected = connection
      client.send(message)
    })
  })
  return async (offline?: () => Promise<void>) => {
    const previous = connected
    if (!previous) throw new Error('未收到 Host 消息')
    const original = await page.evaluateHandle(() => document)
    const resume = Promise.withResolvers<void>()
    gate = resume.promise
    try {
      await Promise.all([previous.client.close({ code: 1012 }), previous.server.close({ code: 1012 })])
      await offline?.()
    } finally {
      gate = undefined
      resume.resolve()
    }
    await expect.poll(() => connected !== previous).toBe(true)
    expect(await original.evaluate(before => before === document)).toBe(true)
  }
}

test('对话等待模型时断线，重连后只收到一次回复且能继续追问', async ({ page }) => {
  const reconnect = await interceptConnection(page)
  const prompt = '给港口的灯塔取个名字'
  const answer = '叫它望潮灯塔。'
  const followUp = '刚才取了什么名字？'
  const release = Promise.withResolvers<void>()
  const submissions: string[] = []
  await withWeb(page, async () => {
    try {
      await openFirstSession(page)
      await sendOrdinaryMessage(page, prompt)
      await expect.poll(() => submissions).toEqual([prompt])
      await reconnect()
      release.resolve()
      const turns = page.locator('[data-chat-turn]')
      await expect(turns.getByText(answer, { exact: true })).toBeVisible()
      await sendOrdinaryMessage(page, followUp)
      await expect(turns.getByText('望潮灯塔。', { exact: true })).toBeVisible()
      await expect(turns.locator('[data-message-bubble]')).toHaveText([prompt, followUp])
      expect(submissions).toEqual([prompt, followUp])
    } finally { release.resolve() }
  }, { replay: {
    llm: ({ apiKey }) => createScriptedLlmServer({ apiKey }, async blocks => {
      if (blocks.some(block => block.text === followUp)) {
        submissions.push(followUp)
        return blocks.some(block => block.text === answer) ? '望潮灯塔。' : '缺少上一轮回复'
      }
      if (!blocks.some(block => block.text === prompt)) return '灯塔命名'
      submissions.push(prompt)
      await release.promise
      return answer
    }),
  } })
})

async function startWriting(page: Page, story: string) {
  await waitForInitialSession(page)
  if (await page.getByRole('button', { name: 'Settings', exact: true }).count()) await useChinese(page)
  await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '文字创作', exact: true }).click()
  await page.getByTestId('playbooks-new-script-button').click()
  const form = page.getByTestId('create-script-modal')
  await form.getByTestId('create-script-title').fill('雾港密信')
  await form.getByTestId('create-script-story').fill(story)
  await form.getByRole('button', { name: '新建作品', exact: true }).click()
  const detail = page.getByTestId('playbook-script-detail')
  await detail.getByRole('button', { name: /^开始写作：/ }).click()
  return detail
}

test('候选稿选段建议断线后恢复，接受时不重复请求', async ({ page }) => {
  const reconnect = await interceptConnection(page)
  const story = '第一集林岚抵达雾港接下密信。第二集渡船失联。'
  const release = Promise.withResolvers<void>()
  let count = 0
  await withWeb(page, async () => {
    try {
      const detail = await startWriting(page, story)
      const editor = detail.locator('[data-slate-editor]')
      await expect(editor).toContainText('雾港码头')
      await editor.focus()
      await editor.evaluate(root => {
        const node = root.querySelector('[data-slate-string]')?.firstChild
        if (!node) throw new Error('候选稿不可用')
        window.getSelection()?.setBaseAndExtent(node, 0, node, 4)
        document.dispatchEvent(new Event('selectionchange'))
      })
      const pane = detail.getByTestId('playbooks-conversation-pane')
      const tools = pane.getByRole('group', { name: '选段助手' })
      await expect(tools).toContainText('雾港码头')
      await page.keyboard.press('Control+j')
      await expect(pane.getByRole('textbox')).toBeFocused()
      await tools.getByRole('button', { name: '润色' }).click()
      await expect.poll(() => count).toBe(1)
      await expect(tools).toContainText('继续编辑后，请到对话里查看回复')
      await reconnect()
      release.resolve()
      await expect(detail.locator('ins')).toContainText('深处')
      await expect(pane.locator('[data-message-bubble]').last()).toHaveText('雾港码头润色')
      await expect(pane.getByTestId('selection-change')).toHaveCount(1)
      await expect(pane).not.toContainText('雾港深处')
      await detail.getByTestId('manuscript-panel').getByRole('button', { name: '接受', exact: true }).click()
      await expect(editor).toContainText('雾港深处，渡船靠岸。')
      await expect(pane.getByTestId('selection-change')).toContainText('已应用')
      expect(count).toBe(1)
    } finally { release.resolve() }
  }, { replay: {
    llm: ({ apiKey }) => createScriptedLlmServer({ apiKey }, async (blocks, tools) => {
      if (tools.length && blocks.some(block => block.text?.startsWith('请修改《'))) {
        count++
        await release.promise
        return '雾港深处'
      }
      return blocks.some(block => block.text?.includes(story)) ? '雾港码头，渡船靠岸。' : '雾港密信'
    }),
  } })
})

for (const doneOffline of [false, true]) {
  test('写作时断线，' + (doneOffline ? '断线期间已写完，重连后显示候选稿' : '重连后接着显示全部正文') + '且只请求一次', async ({ page }) => {
    const reconnect = await interceptConnection(page)
    const story = '第一集林岚抵达雾港接下密信。第二集渡船失联。'
    const resume = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const ending = doneOffline ? '断线期间写完的结尾。' : '重连后写完的结尾。'
    let requests = 0
    async function* chunks() {
      yield '断线前写出的开头。\n\n'
      await resume.promise
      yield '断线期间写出的段落。\n\n'
      await finish.promise
      yield ending
    }
    await withWeb(page, async (_requests, _restarted, home) => {
      try {
        const detail = await startWriting(page, story)
        const live = detail.getByTestId('live-manuscript')
        await expect(live).toContainText('断线前写出的开头')
        await reconnect(async () => {
          resume.resolve()
          if (doneOffline) finish.resolve()
          const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
          try {
            const run = db.prepare('SELECT state, partial_text FROM script_runs')
            if (doneOffline) await expect.poll(() => run.get()?.state).toBe('awaiting_checkpoint')
            else await expect.poll(() => run.get()?.partial_text).toContain('断线期间写出的段落')
          } finally { db.close() }
        })
        if (!doneOffline) {
          await expect(live).toContainText('断线期间写出的段落')
          await expect(live).toContainText('断线前写出的开头')
          await captureThemes(page, 'writing-reconnected')
          finish.resolve()
        }
        await expect(detail.getByTestId('manuscript-panel').getByText('候选稿', { exact: true })).toBeVisible()
        for (const part of ['断线前写出的开头', '断线期间写出的段落', ending]) {
          await expect(detail.getByTestId('manuscript-panel')).toContainText(part)
        }
        await expect(detail.getByRole('button', { name: /^确认并继续：/ })).toBeEnabled()
        const card = detail.getByTestId('writing-change')
        await expect(card).toHaveCount(1)
        await card.click()
        await expect(page.getByTestId('writing-comparison')).toContainText('空白 → 候选稿')
        await expect(page.getByTestId('writing-comparison')).toContainText(ending)
        await page.keyboard.press('Escape')
        expect(requests).toBe(1)
      } finally {
        resume.resolve()
        finish.resolve()
      }
    }, { replay: {
      llm: ({ apiKey }) => createScriptedLlmServer({ apiKey }, blocks => {
        if (!blocks.some(block => block.text?.includes(story))) return '雾港密信'
        requests += 1
        return { chunks: chunks() }
      }),
    } })
  })
}

test('异步生图轮询时断线，重连后任务和画布对话继续且只提交一次', async ({ page }) => {
  const reconnect = await interceptConnection(page)
  const release = Promise.withResolvers<void>()
  let polling = false
  await withWeb(page, async requests => {
    try {
      await page.getByRole('navigation', { name: 'Global panels' }).getByRole('button', { name: 'Canvas', exact: true }).click()
      await page.getByRole('list').getByRole('button', { name: 'New canvas' }).click()
      await waitForEditorLayout(page, /Untitled canvas/)
      await sendMessage(page.locator('main[data-mode] aside [data-composer-input][contenteditable=true]'), draw)
      await approveSpend(page)
      await expect.poll(() => polling).toBe(true)
      const node = page.locator('.react-flow__node-image_generation')
      await expect(node.locator('[data-run-status="running"]').first()).toBeVisible()
      await reconnect()
      release.resolve()
      await expect(page.getByText('橘猫已生成', { exact: true })).toBeVisible()
      await expect(page.locator('[data-message-bubble]').filter({ hasText: draw })).toHaveCount(1)
      await expect(page.locator('[data-card-kind="image"][data-task-status="succeeded"]')).toHaveCount(1)
      await expect(node.getByRole('img')).toBeVisible()
      expect(requests).toMatchObject([{ prompt: orange }])
    } finally { release.resolve() }
  }, { replay: {
    llm: catServer,
    asyncImage: true,
    beforePoll: () => {
      polling = true
      return release.promise
    },
  } })
})

test('全局资产上传大视频，首次预览可拖动并分段读取原件末尾', async ({ page }) => {
  await withWeb(page, async (_, _restarted, home) => {
    const { url, size, marker } = await uploadAndSeekVideo(page, home)
    const start = size - marker.length
    const tail = await page.request.get(url, { headers: { Range: `bytes=${start}-` } })
    expect(tail.status()).toBe(206)
    expect(tail.headers()['content-range']).toBe(`bytes ${start}-${size - 1}/${size}`)
    expect(await tail.body()).toEqual(marker)
  })
})

test('浏览器上传图片标注后可撤销和重做，交给助手不自动发送', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '画布', exact: true }).click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await annotateUpload(page, false)
    await checkAnnotationWarning(page)
    expect(requests).toHaveLength(0)
  })
})

test('浏览器多图拼图支持换序、撤销和来源更新', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '画布', exact: true }).click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await collageUploads(page)
    expect(requests).toHaveLength(0)
  })
})

test('浏览器上传图片裁切后保留原图，支持单步撤销和重做', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    await page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '画布', exact: true }).click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await cropUpload(page)
    expect(requests).toHaveLength(0)
  })
})

test('个人浏览器版支持文字创作、原件下载、画布编辑、生成和成片', async ({ page }) => {
  await withWeb(page, async requests => {
    await useChinese(page)
    // Linux 上的 Playwright WebKit 也以 Mac 浏览器身份访问。
    const mac = await page.evaluate(() => navigator.userAgent.includes('Macintosh'))
    const modifier = mac ? 'Meta' : 'Control'
    const nav = page.getByRole('navigation', { name: '全局面板' })
    const panel = (name: string) => nav.getByRole('button', { name, exact: true })
    await expect(panel('画布')).toBeVisible()
    await panel('文字创作').click()
    await page.getByTestId('playbooks-new-script-button').click()
    const form = page.getByTestId('create-script-modal')
    await form.getByTestId('create-script-title').fill('灯塔来信')
    await form.getByTestId('create-script-story').fill('天色将明，码头上的渔船陆续离港。')
    await form.getByRole('button', { name: '新建作品', exact: true }).click()
    await page.getByRole('button', { name: '故事资料', exact: true }).click()
    const materials = page.getByTestId('writing-materials')
    const source = materials.locator('[contenteditable="true"]')
    await expect(source).toContainText('码头上的渔船')
    await source.click()
    await page.keyboard.press(modifier + '+End')
    await page.keyboard.type('远处的灯塔又闪了一下。')
    await expect(materials.getByRole('button', { name: '保存', exact: true })).toBeEnabled()
    await page.keyboard.press(modifier + '+s')
    await expect(materials.getByText('v2', { exact: true })).toBeVisible()
    await expect(source).toContainText('远处的灯塔又闪了一下。')
    await expect(page.getByTestId('document-editor-dialog')).toHaveCount(0)
    await captureThemes(page, 'writing')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('writing-materials')).toHaveCount(0)
    await panel('资产').click()
    const library = page.getByTestId('hua-library')
    const file = { name: '海港.png', mimeType: 'image/png', buffer: Buffer.from(MOCK_PNG_BASE64.scene, 'base64') }
    const chooser = page.waitForEvent('filechooser')
    await library.getByRole('button', { name: '上传', exact: true }).click()
    await (await chooser).setFiles(file)
    await expect(library.getByRole('listitem')).toHaveCount(1)
    await library.evaluate((element, bytes) => {
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '海港.png', { type: 'image/png' }))
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }))
    }, MOCK_PNG_BASE64.shot1)
    await expect(library.getByRole('listitem')).toHaveCount(2)
    await library.getByRole('button', { name: file.name, exact: true }).last().click()
    const details = page.getByRole('dialog')
    await expect(details.getByRole('button', { name: '另存为…' })).toHaveCount(0)
    const download = page.waitForEvent('download')
    await details.getByRole('button', { name: '下载', exact: true }).click()
    expect(await readFile(await (await download).path())).toEqual(file.buffer)
    await page.keyboard.press('Escape')
    await panel('画布').click()
    await page.getByRole('list').getByRole('button', { name: '新建画布' }).click()
    await expect(page.locator('[data-sidebar-collapsed]')).toHaveCount(1)
    await expect(page.locator('[data-shell-leading] button')).toHaveCount(2)
    await expect(nav).toBeHidden()
    await page.locator('[data-sidebar-opener]').click()
    await expect(panel('画布')).toBeVisible()
    // 导航先显示，收起按钮还会随侧栏展开而移动。
    await expect(page.locator('[data-sidebar-animating]')).toHaveCount(0)
    await page.locator('[data-sidebar-toggle]').click()
    await expect(nav).toBeHidden()
    const pane = page.locator('.react-flow__pane')
    await page.getByRole('button', { name: '快捷键说明' }).click()
    const guide = page.getByRole('dialog', { name: '快捷键与画布操作' })
    const label = mac ? '⌘' : 'Ctrl'
    await expect(guide.getByText('创建副本').locator('..').locator('kbd')).toHaveText([label, 'D'])
    await expect(guide.getByText('放大', { exact: true }).locator('..').locator('kbd')).toHaveText([label, '+'])
    await expect(guide.getByText('缩小', { exact: true }).locator('..').locator('kbd')).toHaveText([label, '−'])
    await captureThemes(page, 'shortcuts')
    await page.keyboard.press('Escape')
    await pane.click()
    const percent = page.getByRole('button', { name: '缩放百分比' })
    for (const prefix of [modifier + '+', '']) {
      await page.keyboard.press(prefix + '=')
      await expect(percent).toHaveText('120%')
      await page.keyboard.press(prefix + '-')
      await expect(percent).toHaveText('100%')
    }
    await pane.evaluate((element, bytes) => {
      // Firefox 为合成事件创建独立的剪贴板，构造后再填入文件。
      const paste = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })
      if (!paste.clipboardData) throw new Error('无法创建粘贴事件')
      paste.clipboardData.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], '灯塔.png', { type: 'image/png' }))
      element.dispatchEvent(paste)
    }, MOCK_PNG_BASE64.character)
    const images = page.locator('.react-flow__node-local_upload')
    await expect(images).toHaveCount(1)
    for (const shortcut of [modifier + '+d', 'Shift+d']) {
      await images.locator('footer').click()
      await page.keyboard.press(shortcut)
      await expect(images).toHaveCount(2)
      await page.keyboard.press(modifier + '+z')
      await expect(images).toHaveCount(1)
    }
    await page.keyboard.press(modifier + '+z')
    await expect(images).toHaveCount(0)
    const node = await generateImage(page, '画一只猫')
    await expect(page.locator('[data-node-toolbar] a[download]')).toBeVisible()
    await expect.poll(() => node.getByRole('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
    // 节点就在眼前，完成后不再提示。任务入口保留，可查看结果。
    await expect(page.locator('[data-hua-tasks-toast]')).toHaveCount(0)
    await page.locator('[data-hua-tasks-entry]').getByRole('button', { name: /^(Generation tasks|生成任务)$/ }).click()
    await expect(page.locator('li[data-task-status=succeeded]')).toHaveCount(1)
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-hua-tasks-list]')).toHaveCount(0)
    expect(requests).toHaveLength(1)
    await captureThemes(page, 'generation')
    await page.keyboard.press('Escape')
    await dropVideo(page, 1)
    await dropVideo(page, 2)
    await page.getByTestId('canvas-compose').click()
    const dialog = page.getByTestId('canvas-compose-dialog')
    const clips = dialog.getByRole('checkbox')
    await clips.first().check()
    await clips.last().check()
    await dialog.getByRole('button', { name: '添加片段 (2)' }).click()
    await dialog.getByRole('button', { name: '合成', exact: true }).click()
    const movie = dialog.getByRole('link', { name: '下载成片' })
    await expect(movie).toBeVisible({ timeout: 60_000 })
    const player = dialog.getByLabel('最近成片')
    await expect(player).toHaveJSProperty('videoWidth', 1920)
    await expect(movie).toHaveAttribute('href', await player.getAttribute('src') ?? '')
    await captureThemes(page, 'movie')
    const result = page.waitForEvent('download')
    await movie.click()
    const video = await result
    expect(video.suggestedFilename()).toBe('未命名画布 1.mp4')
    expect((await readFile(await video.path())).toString('ascii', 4, 8)).toBe('ftyp')
    expect(requests).toHaveLength(1)
  })
})

test('部署机说明、密码管理和升级提示只在浏览器版出现', async ({ page, request }) => {
  let checks = 0
  let offline = false
  const releases = createServer((_req, res) => {
    checks++
    if (offline) { res.writeHead(503).end(); return }
    res.end(JSON.stringify({ version: '1.10.0' }))
  })
  releases.listen(0, '127.0.0.1')
  try {
    await once(releases, 'listening')
    const address = releases.address()
    if (!address || typeof address === 'string') throw new Error('更新源未能启动')
    await withWeb(page, async () => {
      expect((await request.head(new URL('/auth', page.url()).href)).status()).toBe(401)
      expect(checks).toBe(0)
      await useChinese(page)
      await page.getByRole('button', { name: '设置', exact: true }).click()
      const settings = page.getByRole('dialog')
      await settings.getByRole('button', { name: '账号', exact: true }).click()
      await expect(settings.getByText('云端账号暂未开放，可使用自己的模型密钥')).toBeVisible()
      await expect(settings.getByRole('button', { name: '登录', exact: true })).toHaveCount(0)
      await expect(settings.getByRole('button', { name: '电脑操作' })).toHaveCount(0)
      await settings.getByRole('button', { name: '远程连接', exact: true }).click()
      await expect(settings.getByText(/作用于部署 hua 的电脑/)).toBeVisible()
      await expect(settings.getByText(/发现新版本 1.10.0/)).toBeVisible()
      await expect(settings.getByText('sh install-hua-web.sh')).toBeVisible()
      await captureThemes(page, 'web-settings')
      const devicePage = page.waitForEvent('popup')
      await settings.getByRole('link', { name: '管理密码与设备' }).click()
      const devices = await devicePage
      await expect(devices.getByRole('heading', { name: '密码与设备' })).toBeVisible()
      await expect(devices.getByText(/作用于部署 hua 的电脑/)).toBeVisible()
      await devices.getByRole('link', { name: '返回 hua', exact: true }).click()
      await expect(devices).toHaveURL(new URL('/', page.url()).href)
      await devices.close()
      await expect(settings).toBeVisible()
      offline = true
      await settings.getByRole('button', { name: '通用', exact: true }).click()
      await settings.getByRole('button', { name: '远程连接', exact: true }).click()
      await expect(settings.getByRole('alert')).toContainText('暂时无法检查更新')
      await expect(settings.getByText('sh install-hua-web.sh')).toHaveCount(0)
      await expect(settings.getByRole('link', { name: '管理密码与设备' })).toBeVisible()
    }, { releaseUrl: 'http://127.0.0.1:' + String(address.port) })
  } finally { releases.close() }
})

test('助手按接口文档接入模型，填密钥后生图和生视频，重启后继续，再停用和卸载', async ({ page }) => {
  test.setTimeout(240_000)
  const vendor = await startRiverVendor()
  const assistant = modelPluginAssistant(vendor)
  try {
    await withWeb(page, async (_requests, restarted) => {
      const canvases = page.getByRole('navigation', { name: '全局面板' }).getByRole('button', { name: '画布', exact: true })
      const list = page.getByRole('list')
      if (restarted) {
        await canvases.click()
        await list.getByTitle(/未命名画布 1/).click()
        await waitForEditorLayout(page, /未命名画布 1/)
        await resumeAndRemove(page, vendor, assistant.received)
        return
      }
      // 没有系统钥匙串的服务器，首次保存密钥前要在 /auth 同意使用文件主密钥。
      const home = page.url()
      await page.goto(new URL('/auth', home).href)
      await page.getByRole('button', { name: '同意使用文件主密钥' }).click()
      await expect(page.getByRole('alert')).toContainText('已启用文件主密钥')
      await page.goto(home)
      await useChinese(page)
      await canvases.click()
      await list.getByRole('button', { name: '新建画布' }).click()
      await waitForEditorLayout(page, /未命名画布/)
      await connectAndGenerate(page, vendor)
    }, { restart: true, replay: { llm: assistant.llm, vendorOrigin: new URL(vendor.baseUrl).origin } })
  } finally { await vendor.close() }
})

test.describe('云端账号', () => {
  test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  test('浏览器通过云端短码确认，重启后恢复会员额度并可退出', async ({ page }) => {
    await verifyWebSignIn(page)
  })
})

async function captureAuthorization(page: Page, name: string) {
  await expect(page.locator('.brand')).toHaveText('hua')
  await expect(page.locator('.brand svg path')).toHaveCount(4)
  await captureThemes(page, name)
}

async function verifyWebSignIn(page: Page) {
  test.skip(process.env.HUA_WEB_CLOUD_E2E !== '1', '需要 Bun 和 cloud/api 依赖，使用隔离的本机认证服务')
  page.setDefaultTimeout(25_000)
  const commerce = await startAccountCloud({
    userId: '019b0000-0000-7000-8000-000000000001', accountId: '019b0000-0000-7000-8000-000000000002',
  })
  const server = spawn('bun', ['cloud/api/test/web-device-server.ts', commerce.origin], {
    cwd: resolve(import.meta.dirname, '../../..'), stdio: ['ignore', 'pipe', 'inherit'],
  })
  const closed = new Promise<void>(resolve => server.once('close', () => resolve()))
  let startupFailure: Error | undefined
  server.on('error', error => { startupFailure = error })
  const startup = setTimeout(() => server.kill('SIGKILL'), 20_000)
  try {
    const output = createInterface({ input: server.stdout })
    const { value } = await output[Symbol.asyncIterator]().next()
    const endpoint = typeof value === 'string' && /^(http:\/\/127\.0\.0\.1:\d+) ([\w-]{43})$/u.exec(value)
    if (!endpoint) throw new Error('隔离云端未能启动', { cause: startupFailure })
    clearTimeout(startup)
    const cloud = { origin: endpoint[1]!, catalogKey: endpoint[2]!, publicKey: commerce.publicKey }
    let leaked = false
    const inspect = (frame: { payload: string | Buffer }) => {
      if (sensitiveField.test(frame.payload.toString())) leaked = true
    }
    page.on('websocket', connection => {
      connection.on('framereceived', inspect)
      connection.on('framesent', inspect)
    })
    await withWeb(page, async (_requests, restarted, home) => {
      const openSettings = page.getByRole('button', { name: /^(Settings|设置)$/u })
      const settings = page.getByRole('dialog')
      const openAccount = async () => {
        await expect(openSettings).toBeVisible()
        if (await page.getByRole('button', { name: 'Settings', exact: true }).count()) await useChinese(page)
        await openSettings.click()
        await settings.getByRole('button', { name: '账号', exact: true }).click()
        return settings.getByRole('region', { name: 'hua 账号' })
      }
      if (!restarted) {
        await page.goto(new URL('/auth', page.url()).href)
        const consent = page.getByRole('button', { name: '同意使用文件主密钥' })
        if (await consent.count()) {
          await page.getByRole('link', { name: '返回 hua' }).click()
          const unconfigured = await openAccount()
          await unconfigured.getByRole('button', { name: '登录', exact: true }).click()
          await expect(unconfigured.getByRole('alert')).toContainText('模型密钥的保存方式')
          await expect(unconfigured.getByRole('link', { name: '打开验证页面' })).toHaveCount(0)
          await captureThemes(page, 'credential-setup')
          await page.goto(new URL('/auth', page.url()).href)
          await consent.click()
          await expect(page.getByRole('alert')).toContainText('已启用文件主密钥')
        }
        await page.getByRole('link', { name: '返回 hua' }).click()
      }
      const account = await openAccount()
      if (!restarted) {
        await account.getByRole('button', { name: '登录', exact: true }).click()
        const code = await account.getByText(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/u).innerText()
        await expect(account.getByText('短码 10 分钟内有效')).toBeVisible()
        const open = account.getByRole('link', { name: '打开验证页面' })
        const cancel = account.getByRole('button', { name: '取消登录' })
        await expect(cancel).toBeEnabled()
        await expect(open).toHaveCSS('background-color', 'rgb(31, 30, 27)')
        await expect(cancel).toHaveCSS('background-color', 'rgb(250, 249, 246)')
        await expect(open).toHaveCSS('box-sizing', 'border-box')
        await captureThemes(page, 'device-login')
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin })
        await account.getByRole('button', { name: '复制', exact: true }).click()
        await expect(account.getByText('已复制', { exact: true })).toBeVisible()
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code)
        const opened = page.waitForEvent('popup')
        await open.click()
        const verify = await opened
        await expect(verify).toHaveURL(cloud.origin + '/auth/device')
        await captureAuthorization(verify, 'cloud-code')
        await verify.locator('[name=user_code]').fill(code)
        await verify.getByRole('button').click()
        await expect(verify.locator('[name=username]')).toBeVisible()
        await captureAuthorization(verify, 'cloud-login')
        await verify.locator('[name=username]').fill('test@example.com')
        await verify.locator('[name=password]').fill('correct-password')
        await verify.getByRole('button').click()
        await expect(verify.locator('dt')).toHaveText(['云端账号：', '设备：', '申请时间：'])
        await expect(verify.locator('dd')).toHaveText([
          '林青', /^hua 网页版 · (Linux|macOS|Windows) · [\da-f]{6}$/u, /GMT\+8 \d\d:\d\d:\d\d · (刚刚|\d+分钟前)/u,
        ])
        await expect(verify.locator('main')).toContainText(code)
        await expect(verify.locator('main')).toContainText('会员和额度')
        await captureAuthorization(verify, 'cloud-confirm')
        await verify.locator('button:not([formaction])').click()
        await expect(verify.locator('h1')).toHaveText('设备已授权')
        await captureAuthorization(verify, 'cloud-result')
        await verify.close()
      }
      await expect(account.getByText('林青', { exact: true })).toBeVisible()
      await expect(account.getByText('78,800')).toBeVisible()
      await expect(account.getByText('专业版', { exact: true })).toBeVisible()
      await expect(account.getByRole('alert')).toHaveCount(0)
      expect(await readFile(join(home, 'credentials.enc'), 'utf8')).not.toMatch(/refreshToken|access_token|林青/u)
      if (!restarted) {
        await captureThemes(page, 'cloud-account')
        await settings.getByRole('button', { name: '助手模型' }).click()
        const llm = settings.locator('[data-capability="llm"]').getByRole('button', { name: '云端 AI', exact: true })
        await expect(llm).toBeEnabled()
        await llm.click()
        await expect(llm).toHaveAttribute('aria-pressed', 'true')
        await expect(settings.getByText(/专业版 · 可用 78,800 额度/u)).toBeVisible()
      } else {
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: '新建会话', exact: true }).first().click()
        const chat = page.locator('[data-phase="hero"]')
        await chat.getByRole('button', { name: /选择模型/u }).click()
        await page.getByRole('menuitemradio', { name: /Web test/u }).click()
        await chat.locator('[data-composer-input][contenteditable="true"]').fill('测试云端连接')
        await chat.getByRole('button', { name: '发送消息', exact: true }).click()
        await expect(page.locator('[data-conversation-content]').getByText('云端回放已收到消息')).toBeVisible()
        await openSettings.click()
        await settings.getByRole('button', { name: '账号', exact: true }).click()
        await account.getByRole('button', { name: '退出登录' }).click()
        await expect(account.getByText('登录后查看会员与额度')).toBeVisible()
        await expect(account.getByText('78,800')).toHaveCount(0)
      }
    }, {}, cloud)
    expect(leaked).toBe(false)
  } finally {
    clearTimeout(startup)
    server.kill()
    const force = setTimeout(() => server.kill('SIGKILL'), 5000)
    try { await closed } finally {
      clearTimeout(force)
      await commerce.stop()
    }
  }
}

test('自定义对话模型与厂商清单共存，获取列表、单次测试、按名称添加并发送', async ({ page }) => {
  page.setDefaultTimeout(15_000)
  const calls: string[] = []
  const server = createServer((request, response) => {
    if (request.method === 'GET' && request.url === '/v1/models') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'studio-chat' }, { id: 'studio-vision' }] }))
      return
    }
    let body = ''
    request.setEncoding('utf8').on('data', (chunk: string) => { body += chunk })
    request.on('end', () => {
      const { model } = JSON.parse(body) as { model: string }
      calls.push(model)
      if (model === 'studio-vision') {
        response.writeHead(404)
        response.end('model_not_found')
        return
      }
      const chunk = {
        id: 'uf6', object: 'chat.completion.chunk', created: 1, model,
        choices: [{ index: 0, delta: { role: 'assistant', content: '山间的风吹过松林。' }, finish_reason: 'stop' }],
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.end(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`)
    })
  })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing provider port')
    await withWeb(page, async () => {
      await page.goto(new URL('/auth', page.url()).href)
      const consent = page.getByRole('button', { name: '同意使用文件主密钥' })
      if (await consent.count()) {
        await consent.click()
        await expect(page.getByRole('alert')).toContainText('已启用文件主密钥')
      }
      await page.getByRole('link', { name: '返回 hua' }).click()
      await useChinese(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('新建会话').first().click()
      await button('请选择模型').click()
      await page.getByRole('menuitem', { name: '添加或管理模型' }).click()
      await button('新增连接').click()
      const dialog = page.getByRole('dialog', { name: '新增连接' })
      await dialog.getByRole('radio', { name: /^OpenAI GPT/u }).click()
      await button('继续').click()
      await dialog.getByLabel('API 密钥', { exact: true }).fill('official-only')
      await dialog.getByRole('radio', { name: /^中转站/u }).click()
      await expect(dialog.getByLabel('API 密钥', { exact: true })).toHaveValue('')
      await dialog.getByLabel('地址', { exact: true }).fill(`http://127.0.0.1:${address.port}/v1`)
      await dialog.getByLabel('API 密钥', { exact: true }).fill('test-only')
      await captureThemes(page, 'form')
      await button('获取可用模型').click()
      await expect(dialog.getByText(/已获取 2 个模型/u)).toBeVisible()
      const models = dialog.getByRole('group', { name: '模型', exact: true })
      const listed = models.getByRole('checkbox', { name: 'studio-vision' })
      const catalogModel = models.getByRole('checkbox', { name: /^Chat Latest/u })
      await expect(models.getByRole('checkbox', { name: 'studio-chat' })).toBeChecked()
      await expect(listed).toBeChecked()
      await expect(models.getByRole('checkbox', { name: /^全部清单模型/u })).not.toBeChecked()
      await expect(catalogModel).not.toBeChecked()
      await captureThemes(page, 'list')
      expect(calls).toEqual([])
      await button('测试 studio-vision').click()
      await expect(dialog.getByText(/找不到这个模型/u)).toBeVisible()
      await captureThemes(page, 'failure')
      await listed.uncheck()
      await catalogModel.check()
      await button('上一步').click()
      await button('继续').click()
      await button('获取可用模型').click()
      await expect(dialog.getByText(/已获取 2 个模型/u)).toBeVisible()
      await expect(listed).not.toBeChecked()
      await expect(catalogModel).toBeChecked()
      await catalogModel.uncheck()
      await button('保存连接').click()
      await closeConnectionResult(dialog)
      await button('返回').click()
      const draft = page.locator('[data-composer-input][contenteditable=true]')
      await draft.fill('写一句山林旁白')
      await expect(button('发送消息')).toBeEnabled()
      await expect(button('选择模型，当前 studio-chat')).toHaveAttribute('aria-busy', 'false')
      await button('选择模型，当前 studio-chat').click()
      await expect(page.locator('[data-model-menu]')).toHaveAttribute('aria-busy', 'false', { timeout: 8000 })
      await page.getByRole('menuitem', { name: /^模型/u }).click()
      await expect(page.getByRole('menuitemradio', { name: 'studio-chat' })).toBeAttached()
      await page.getByRole('searchbox', { name: '搜索模型…' }).fill('mountain-v2')
      await expect(page.locator('[data-model-menu]')).toContainText('添加这个模型', { timeout: 8000 })
      await captureThemes(page, 'menu')
      await page.getByRole('menuitem', { name: '添加这个模型' }).click()
      const edit = page.getByRole('dialog', { name: '编辑连接' })
      await expect(edit.getByLabel('模型名', { exact: true })).toHaveValue('mountain-v2')
      await edit.getByLabel('显示名称（可选）').fill('山林助手')
      await edit.getByRole('checkbox', { name: '支持看图' }).check()
      await captureThemes(page, 'add')
      await button('确认添加').click()
      await button('保存连接').click()
      await closeConnectionResult(edit)
      await button('返回').click()
      expect(calls).toEqual(['studio-vision'])
      await expect(button('选择模型，当前 studio-chat')).toHaveAttribute('aria-busy', 'false')
      await button('选择模型，当前 studio-chat').click()
      await expect(page.locator('[data-model-menu]')).toHaveAttribute('aria-busy', 'false', { timeout: 8000 })
      await page.getByRole('menuitem', { name: /^模型/u }).click()
      await page.getByRole('menuitemradio', { name: '山林助手' }).click()
      await expect(button('选择模型，当前 山林助手')).toBeVisible()
      await expect(draft).toHaveText('写一句山林旁白')
      await button('发送消息').click()
      await expect(page.locator('[data-conversation-content]').getByText('山间的风吹过松林。')).toBeVisible()
      expect(calls).toContain('mountain-v2')
    }, { productModels: true })
  } finally {
    server.closeAllConnections()
    await new Promise<void>(resolve => { server.close(() => { resolve() }) })
  }
})
