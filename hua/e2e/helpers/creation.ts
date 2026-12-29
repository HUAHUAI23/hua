/** 创作走查使用同一套桌面语言和主题。 */
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { loadSampleShotMp4, SAMPLE_SHOT_MP4_PATH } from '../fixtures/three-shot-media.ts'
import { expect, test, type Locator, type Page } from 'playwright/test'

/**
 * 等默认工作区的空白会话出现在侧栏后再打开，并等待回放模型和访问模式就绪。
 * @param page - 首次启动后显示画布首页的主窗口。
 * @returns 已选中的会话行和可编辑的普通对话输入框。
 */
export async function openFirstSession(page: Page) {
  const row = page.locator('[data-row-key^="session:"]')
  await expect(row).toBeVisible()
  await page.getByRole('button', { name: /^(New session|新建会话)$/u }).last().click()
  await expect(row).toHaveAttribute('aria-selected', 'true')
  const conversation = page.locator('[data-ordinary=true]')
  const input = conversation.locator('[data-composer-input][contenteditable=true]')
  await expect(input).toBeVisible()
  await expect(conversation.getByRole('button', { name: /^(Select model, current |选择模型，当前 )mock-model$/u }))
    .toHaveAttribute('aria-busy', 'false')
  await expect(conversation.getByRole('button', { name: /^(Access mode|访问模式)/u })).toBeEnabled()
  return { row, input }
}

async function enterDraft(input: Locator, prompt: string) {
  // 切换会话时编辑器可能先获得焦点，再恢复光标。等光标落在新草稿里再整段输入。
  await expect(input).toBeEmpty()
  await input.click()
  await expect.poll(() => input.evaluate(element => {
    const selection = window.getSelection()
    return element === document.activeElement && selection?.isCollapsed && element.contains(selection.anchorNode)
  })).toBe(true)
  await input.page().keyboard.insertText(prompt)
  await expect(input).toHaveText(prompt)
}

/**
 * 模型刷新期间仍可编辑草稿，发送解锁前按回车不会提交。只提交一次并核对当前对话中的消息。
 * @param page - 显示普通会话且草稿应为空的窗口。
 * @param prompt - 输入框中的纯文本草稿。
 * @param via - 用例覆盖的发送操作。
 * @param expectedBubble - 发送后的气泡全文，默认与草稿相同。单选画布节点时包含自动附上的引用。
 */
export async function sendOrdinaryMessage(page: Page, prompt: string, via: 'click' | 'Enter' = 'click', expectedBubble = prompt) {
  const conversation = page.locator('[data-ordinary=true]')
  const input = conversation.locator('[data-composer-input][contenteditable=true]')
  await enterDraft(input, prompt)
  const send = conversation.getByRole('button', { name: /^(Send message|发送消息)$/u })
  await expect(send).toBeEnabled()
  if (via === 'Enter') await input.press('Enter')
  else await send.click()
  await expect(input).toBeEmpty()
  await expect(conversation.locator('[data-message-bubble]').last()).toHaveText(expectedBubble)
}

/**
 * 刷新模型时仍可编辑草稿。等发送按钮可用再提交，确认对应的用户消息只出现一次。
 * @param input - 当前对话的输入框。
 * @param text - 本次对话中唯一的纯文字消息。
 */
export async function sendMessage(input: Locator, text: string) {
  const page = input.page()
  await enterDraft(input, text)
  await page.getByRole('button', { name: /^(Send message|发送消息)$/u }).click()
  await expect(page.locator('[data-message-bubble]').filter({ hasText: text })).toHaveCount(1)
}

/** @param page - 新建用户目录后打开的主窗口。 */
export async function useChinese(page: Page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  const settings = page.getByRole('dialog')
  await settings.getByRole('button', { name: 'General', exact: true }).click()
  await settings.getByRole('button', { name: 'English', exact: true }).click()
  await page.getByRole('menuitem', { name: '中文' }).click()
  await expect(settings.getByRole('button', { name: '通用', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
}

/**
 * @param page - 跟随系统主题的主窗口。
 * @param name - 当前操作和窗口尺寸。
 * @param check - 每次主题生效后、截图前执行的界面检查。
 */
export async function captureThemes(page: Page, name: string, check?: () => Promise<void>) {
  await page.mouse.move(1, 1)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(page.locator('body')).toHaveCSS('background-color',
      colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
    await check?.()
    await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`${name}-${colorScheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

/** @returns 从画布导出、按镜号拼接并导回成片的助手调用。数字文件名兼容 FFmpeg 安全模式。 */
export function cutShots() {
  const root = process.env.HUA_FFMPEG_ROOT
  const manifest = 'for (const [i, item] of require("./manifest.json").items.entries()) { const name = i + ".mp4"; require("node:fs").copyFileSync(item.fileName, name); console.log("file", name) }'
  return [
    { name: 'canvas_export_media', input: { directory: 'shots', kinds: ['video'] } },
    { name: 'bash', input: {
      command: `cd shots && node -e '${manifest}' > list.txt && LD_LIBRARY_PATH='${root}/lib' '${root}/bin/ffmpeg' -v error -f concat -safe 1 -i list.txt -vf 'setpts=N/(12*TB)' -r 12 -c:v libvpx-vp9 -lossless 1 ../cut.webm`,
      description: '按清单顺序无损拼接镜头',
    } },
    { name: 'canvas_import_media', input: { files: [{ path: 'cut.webm', title: '顺剪成片' }] } },
  ]
}

/** @param file - 应按分镜顺序包含两段完整样片的成片。 */
export function expectShotSequence(file: string) {
  const root = process.env.HUA_FFMPEG_ROOT!
  const decode = (path: string) => execFileSync(join(root, 'bin/ffmpeg'), [
    '-v', 'error', '-i', path, '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
  ], { env: { ...process.env, LD_LIBRARY_PATH: join(root, 'lib') } })
  const frames = [SAMPLE_SHOT_MP4_PATH, join(import.meta.dirname, '../fixtures/sample-shot-2.mp4')].map(decode)
  expect(decode(file).equals(Buffer.concat(frames))).toBe(true)
}

/**
 * @param page - 打开画布的桌面窗口。
 * @param shot - 两段位置与镜号相反的样片之一。
 * @param video - 指定时长的样片，默认使用对应镜号的两秒视频。
 */
export async function dropVideo(page: Page, shot: 1 | 2, video?: Buffer) {
  const name = `S0${shot}.mp4`
  await page.locator('.react-flow__pane').evaluate((pane, file) => {
    const box = pane.getBoundingClientRect()
    const dataTransfer = new DataTransfer()
    const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0))
    dataTransfer.items.add(new File([bytes], file.name, { type: 'video/mp4' }))
    pane.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, dataTransfer,
      clientX: box.left + box.width * file.x, clientY: box.top + box.height / 3,
    }))
  }, { name, base64: (video ?? await loadSampleShotMp4(shot)).toString('base64'), x: shot === 2 ? 0.2 : 0.65 })
  const node = page.locator('.react-flow__node-local_upload').filter({ hasText: name })
  await expect(node.locator('video')).toHaveJSProperty('videoWidth', 128)
}
