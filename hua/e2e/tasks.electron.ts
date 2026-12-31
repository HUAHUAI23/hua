/** 生成任务的侧栏入口、列表和右下角提示。图片是竖图，视频长 30 秒，由用例逐个放行或判失败。 */
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, type Locator, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { captureThemes, useChinese } from './helpers/creation.ts'
import { expandSidebar } from './helpers/sidebar.ts'

const art = (name: string) => join(import.meta.dirname, 'wlk-3', `${name}.jpg`)

/** 缓慢推近的 30 秒镜头，和真实成片一样有封面和时长。 */
async function streetVideo(): Promise<Buffer> {
  const root = process.env.HUA_FFMPEG_ROOT
  if (!root) throw new Error('Set HUA_FFMPEG_ROOT to the managed E2E bundle (see hua/e2e/README.md)')
  const directory = await mkdtemp(join(tmpdir(), 'hua-e2e-street-'))
  try {
    const file = join(directory, 'street.mp4')
    execFileSync(join(root, 'bin/ffmpeg'), [
      '-v', 'error', '-i', art('street'), '-vf', "zoompan=z='1+on/1800':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=360:s=640x360:fps=12",
      '-c:v', 'libopenh264', '-b:v', '400k', '-pix_fmt', 'yuv420p', file,
    ], { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
    return await readFile(file)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** 每条提示词对应一个等待放行的任务。同一提示词重试时重新等待。 */
async function startVendor() {
  const files: Record<string, readonly [string, Buffer]> = {
    '海岸': ['image/jpeg', await readFile(art('coast'))],
    '窗前': ['image/jpeg', await readFile(art('window'))],
    '雨夜': ['video/mp4', await streetVideo()],
  }
  const waiting = new Map<string, ((ok: boolean) => void)>()
  const videos = new Map<string, boolean | undefined>()
  const submitted: string[] = []
  const server = createServer((request, response) => {
    const json = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    }
    const { pathname } = new URL(request.url ?? '/', baseUrl)
    if (request.method === 'GET') {
      const file = files[decodeURIComponent(pathname.replace('/v1/files/', ''))]
      if (file) { response.writeHead(200, { 'content-type': file[0] }).end(file[1]); return }
      const id = pathname.replace('/v1/videos/', '')
      const ok = videos.get(id)
      json(200, ok === undefined ? { id, status: 'running' }
        : ok ? { id, status: 'succeeded', url: `${baseUrl}/files/${encodeURIComponent('雨夜')}`, seconds: 30 } : { id, status: 'failed' })
      return
    }
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const { prompt } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt: string }
      const [name] = prompt.split('，')
      if (!name) { json(400, {}); return }
      submitted.push(name)
      if (pathname === '/v1/videos') {
        const id = `job-${String(submitted.length)}`
        videos.set(id, undefined)
        waiting.set(name, ok => { videos.set(id, ok) })
        json(200, { id })
        return
      }
      const gate = Promise.withResolvers<boolean>()
      waiting.set(name, gate.resolve)
      // 同步模型提交时出错，无法确定厂商是否受理。任务转为待确认。
      if (await gate.promise) json(200, { url: `${baseUrl}/files/${encodeURIComponent(name)}` })
      else json(400, { error: 'rejected' })
    })()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('模拟厂商未能启动')
  const origin = `http://127.0.0.1:${String(address.port)}`
  const baseUrl = `${origin}/v1`
  return {
    origin, submitted,
    async finish(name: string, ok = true) {
      await expect.poll(() => waiting.has(name)).toBe(true)
      waiting.get(name)!(ok)
      waiting.delete(name)
    },
    async close() {
      for (const release of waiting.values()) release(false)
      server.closeAllConnections()
      server.close()
      await once(server, 'close')
    },
  }
}

async function generate(page: Page, kind: 'image' | 'video', title: string, prompt: string, switchService?: (name: string) => void): Promise<Locator> {
  await page.locator('.react-flow__pane').click({ position: { x: 24, y: 24 } })
  await page.getByRole('button', { name: '新建节点' }).click()
  await page.getByRole('menuitem', { name: kind === 'image' ? '生成图片' : '生成视频' }).click()
  const node = page.locator(`.react-flow__node-${kind}_generation.selected`)
  await expect(node).toHaveCount(1)
  const id = await node.getAttribute('data-id')
  const composer = page.getByTestId('generation-composer')
  await composer.getByRole('button', { name: '模型', exact: true }).click()
  await composer.locator(`[data-model-key="${kind}/river/${kind === 'image' ? 'still' : 'motion'}"]`).click()
  await composer.getByRole('textbox', { name: '提示词' }).fill(`${title}，${prompt}`)
  if (switchService) {
    const service = composer.getByRole('button', { name: '服务', exact: true })
    await service.click()
    const other = composer.locator('[data-picker=service] [popover] button[aria-pressed=false]').first()
    const chosen = await other.innerText()
    await other.focus()
    await page.keyboard.press('Enter')
    await expect(service).toBeFocused()
    await expect(service).toHaveText(chosen)
    await expect(composer.getByTestId('node-run-button')).toBeEnabled()
    await expect(composer.getByText('备案 · 无需备案')).toHaveCount(0)
    await expect(composer.getByText('我的连接')).toHaveCount(0)
    await captureThemes(page, 'generation-service')
    switchService(chosen)
  }
  await composer.getByTestId('node-run-button').click()
  await expect(page.locator(`.react-flow__node[data-id="${id}"] [data-run-status]`).first()).toBeVisible()
  return page.locator(`.react-flow__node[data-id="${id}"]`)
}

const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox()
  if (!box) throw new Error('Element is not visible')
  return box
}

async function expectClear(notice: Locator, obstacles: Locator) {
  const box = await boxOf(notice)
  for (const obstacle of await obstacles.all()) {
    if (!await obstacle.isVisible()) continue
    const other = await boxOf(obstacle)
    const apart = other.x >= box.x + box.width || other.x + other.width <= box.x
      || other.y >= box.y + box.height || other.y + other.height <= box.y
    expect(apart, `${JSON.stringify(box)} covers ${JSON.stringify(other)}`).toBe(true)
  }
}

test('侧栏任务入口显示进行中的任务，完成、失败和定位都有提示，且不遮挡画布与输入框', async () => {
  test.setTimeout(240_000)
  const vendor = await startVendor()
  try {
    await withApp(async app => {
      const { page } = app
      await app.resizeWindow(1440, 900)
      await useChinese(page)
      const entry = (at: 'sidebar' | 'leading') => page.locator(`[data-hua-tasks-entry="${at}"] > button`)
      const list = page.getByRole('dialog', { name: '生成任务' })
      const notice = page.locator('[data-hua-tasks-toast]')
      const leave = async () => {
        await expandSidebar(page)
        await page.getByRole('button', { name: '你的画布', exact: true }).click()
        await expect(page.locator('[data-canvas-surface]')).toHaveCount(0)
      }

      await app.openCanvas()
      await expect(page.locator('[data-hua-tasks-entry]')).toHaveCount(0)
      // 画布和对话用满窗口高度。
      const workspace = await boxOf(page.locator('main[data-mode]'))
      expect(Math.round(workspace.y + workspace.height)).toBe(900)

      const coast = await generate(page, 'image', '海岸', '黄昏的礁石海岸，竖幅')
      await generate(page, 'image', '窗前', '花窗前的长裙背影，竖幅')
      let chosen = ''
      const rain = await generate(page, 'video', '雨夜', '镜头沿着雨夜街道缓慢推近', name => { chosen = name })
      await expect(entry('leading')).toHaveAccessibleName('生成中 3')

      // 只用键盘打开、关闭，焦点回到入口。
      await entry('leading').focus()
      await page.keyboard.press('Enter')
      await expect(list.getByRole('listitem')).toHaveCount(3)
      await page.keyboard.press('Tab')
      await expect(list.locator(':focus')).toHaveCount(1)
      expect(chosen).toBeTruthy()
      await expect(list.getByRole('listitem').filter({ hasText: 'Motion' })).toContainText(`· ${chosen} ·`)
      await captureThemes(page, 'running-canvas')
      await page.keyboard.press('Escape')
      await expect(list).toHaveCount(0)
      await expect(entry('leading')).toBeFocused()

      // 用户正看着节点，不提示。
      await page.getByRole('button', { name: '适应视图' }).click()
      await vendor.finish('海岸')
      await expect(coast.locator('img').first()).toBeVisible()
      await expect(entry('leading')).toHaveAccessibleName('生成中 2')
      await expect(notice).toHaveCount(0)

      // 离开画布后，待确认的提示保留到用户查看，确认后才重新提交。
      await leave()
      await expect(entry('sidebar')).toHaveText('生成中 2')
      const settingsBox = await boxOf(page.getByRole('button', { name: '设置', exact: true }))
      expect((await boxOf(entry('sidebar'))).y).toBeLessThan(settingsBox.y)
      await vendor.finish('窗前', false)
      await expect(notice.and(page.locator('[data-notice-status=failed]'))).toBeVisible()
      await entry('sidebar').click()
      await expect(notice).toHaveCount(0)
      await list.locator('li[data-task-status=unknown]').getByRole('button', { name: '重试' }).click()
      expect(vendor.submitted).toHaveLength(3)
      await page.locator('[data-action=unknown-confirm]').click()
      await expect(list.locator('li[data-task-status=unknown]')).toHaveCount(0)
      await expect(list.getByRole('region', { name: '进行中' }).getByRole('listitem')).toHaveCount(2)
      await captureThemes(page, 'running-sidebar')
      await page.keyboard.press('Escape')
      // 完成的提示几秒后消失。
      await vendor.finish('窗前')
      await expect(notice).toHaveCount(1)
      await expect(notice).toHaveAttribute('data-notice-status', 'succeeded')
      await expect(notice).toHaveCount(0, { timeout: 12_000 })

      await vendor.finish('雨夜')
      await expect(notice).toBeVisible({ timeout: 60_000 })
      await expect(entry('sidebar')).toHaveText('生成任务')
      await notice.hover()
      await expect.poll(() => notice.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)
      await page.emulateMedia({ colorScheme: 'light' })
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath('finished-light.png') })
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath('finished-dark.png') })
      await page.emulateMedia({ colorScheme: 'light' })

      // 点提示定位到节点。
      await notice.locator('[data-action=toast-locate]').click()
      await expect(rain).toHaveClass(/selected/)
      await expect(notice).toHaveCount(0)

      // 全部结束后仍可从收起的入口查看结果。
      await expect(entry('leading')).toHaveAccessibleName('生成任务')
      await entry('leading').click()
      await expect(list.locator('li[data-task-status=succeeded]')).toHaveCount(3)
      await captureThemes(page, 'idle-canvas')
      await page.keyboard.press('Escape')

      // 窄窗口里失败提示停在画布工具栏和输入框上方。
      await app.resizeWindow(1024, 700)
      await generate(page, 'video', '海岸', '同一片礁石海岸，镜头缓慢推近')
      await page.getByRole('button', { name: '放大画布' }).click()
      await page.locator('.react-flow__pane').click({ position: { x: 24, y: 120 } })
      await leave()
      await vendor.finish('海岸', false)
      const reason = notice.locator('[data-notice-reason]')
      await expect(reason).toHaveText('生成失败，请检查模型连接或错误信息后重试。')
      await app.reopenCanvas()
      await expect(notice).toBeVisible()
      for (const [width, height] of [[1024, 700], [720, 640]] as const) {
        await app.resizeWindow(width, height)
        await expect(async () => {
          await expectClear(notice, page.locator('[data-composer-card], [data-canvas-toolbar], [data-canvas-dock]'))
        }).toPass({ timeout: 5_000 })
        await captureThemes(page, `failed-${width}`)
      }
      await app.resizeWindow(1440, 900)
      await captureThemes(page, 'failed')

      // 查看后失败不再提醒，重启后也不再出现。
      await notice.locator('[data-action=toast-dismiss]').click()
      await expect(entry('leading')).toHaveAccessibleName('生成任务')
      const reopened = await app.restart()
      await app.reopenCanvas()
      await expect(reopened.locator('.react-flow__node').first()).toBeVisible()
      await expect(reopened.locator('[data-hua-tasks-entry], [data-hua-tasks-toast]')).toHaveCount(0)
      expect(vendor.submitted).toEqual(['海岸', '窗前', '雨夜', '窗前', '海岸'])
    }, vendorOptions(vendor.origin))
  } finally {
    await vendor.close()
  }
})

function vendorOptions(origin: string) {
  return {
    mediaImport: true,
    patch: `
- id: hua-image-replay
  disabled: true
- insert:
    - id: hua-tasks-vendor
      name: ${JSON.stringify(join(import.meta.dirname, 'tasks-vendor.mjs'))}
      config:
        origin: ${JSON.stringify(origin)}
`,
  }
}

test('任务列表只把滚动区内的结果记为已读，历史和合并提示也保留未看到的失败', async () => {
  test.setTimeout(240_000)
  const vendor = await startVendor()
  try {
    await withApp(async app => {
      const { page } = app
      await app.resizeWindow(1440, 900)
      await useChinese(page)
      await app.openCanvas()
      // 留一条更早的成功结果，让默认列表有「查看全部历史」入口。
      await generate(page, 'image', '海岸', '海岸竖幅')
      await vendor.finish('海岸')
      const entry = page.locator('[data-hua-tasks-entry="sidebar"] > button')
      await expect(page.locator('[data-hua-tasks-entry="leading"] > button')).toHaveAttribute('data-generating', '0')
      const names = Array.from({ length: 19 }, (_, i) => `雨夜${i}`)
      for (const name of names) await generate(page, 'video', name, '雨夜的街道')
      await expandSidebar(page)
      await page.getByRole('button', { name: '你的画布', exact: true }).click()
      await expect(page.locator('[data-canvas-surface]')).toHaveCount(0)
      const list = page.locator('[data-hua-tasks-list]')
      const failures = list.locator('li[data-task-status=failed]')
      const notice = page.locator('[data-notice-status=failed]')
      const unread = async (count: number) => {
        await expect(entry).toHaveAttribute('data-attention', String(count))
        await expect(notice).toContainText(`${count} 个任务需要处理`)
      }
      for (const name of names.slice(0, 8)) await vendor.finish(name, false)
      await unread(8)
      await entry.click()
      await expect(failures).toHaveCount(8)
      await expect(failures.first()).not.toBeInViewport()
      await unread(8)
      await vendor.finish(names[8]!, false)
      await expect(failures).toHaveCount(9)
      await expect(failures.first()).not.toBeInViewport()
      await unread(9)

      // 滚动到只显示两条失败，核对本机写入的已读记录。
      await failures.nth(1).evaluate(row => row.scrollIntoView({ block: 'end' }))
      await expect(failures.nth(1)).toBeInViewport()
      await expect(failures.nth(2)).not.toBeInViewport()
      await unread(7)
      const ids = await failures.evaluateAll(rows => rows.map(row => row.getAttribute('data-task-id')))
      const seen = await page.evaluate((): string[] => JSON.parse(localStorage.getItem('hua.tasks.seen-failures') ?? '[]'))
      expect(seen.map(key => key.split(':')[0])).toEqual(ids.slice(0, 2))
      await page.keyboard.press('Escape')
      await entry.click()
      await expect(failures).toHaveCount(9)
      await expect(failures.last()).toHaveAttribute('data-task-id', ids[8]!)
      await unread(7)

      await list.locator('[data-action=toggle-history]').click()
      await expect(list).toHaveAttribute('data-hua-tasks-list', 'history')
      await unread(7)
      await list.locator('[data-filter-tab=attention]').click()
      await expect(failures.last()).not.toBeInViewport()
      await expect.poll(async () => Number(await entry.getAttribute('data-attention'))).toBeLessThan(7)
      const remaining = Number(await entry.getAttribute('data-attention'))
      expect(remaining).toBeGreaterThan(1)
      await unread(remaining)
      const visible = ids.length - remaining
      await expect(failures.nth(visible - 1).locator('[data-task-result]')).toBeInViewport({ ratio: 0.5 })
      await expect(failures.nth(visible).locator('[data-task-result]')).not.toBeInViewport({ ratio: 0.5 })
      await notice.locator('[data-action=toast-locate]').click()
      await expect(list).toHaveAttribute('data-hua-tasks-list', 'recent')
      await expect(failures.nth(visible)).toBeInViewport()
      await expect.poll(async () => Number(await entry.getAttribute('data-attention'))).toBeLessThan(remaining)
    }, vendorOptions(vendor.origin))
  } finally {
    await vendor.close()
  }
})
