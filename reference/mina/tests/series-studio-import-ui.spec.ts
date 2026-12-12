import { test, expect } from '@playwright/test'
import type { Page } from '@playwright/test'
import { deflateRawSync } from 'node:zlib'

const harness = '/src/test-harnesses/studio-import/index.html'

const crcTable = Array.from({ length: 256 }, (_unused, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

const crc32 = (data: Buffer): number => {
  let crc = 0xffffffff
  for (const byte of data) crc = (crc >>> 8) ^ (crcTable[(crc ^ byte) & 0xff]!)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * A real one-entry `.docx`, built here rather than with the app's own zip
 * library: this file runs from the repository root, where `apps/web`
 * dependencies do not resolve, and Node ships the deflater it needs.
 */
const wordFile = (paragraphs: string[]): Buffer => {
  const name = Buffer.from('word/document.xml')
  const xml = Buffer.from(`<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${paragraphs
    .map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`)
  const deflated = deflateRawSync(xml)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8)
  local.writeUInt32LE(crc32(xml), 14); local.writeUInt32LE(deflated.length, 18)
  local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26)
  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6); central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc32(xml), 16); central.writeUInt32LE(deflated.length, 20)
  central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28)
  const localSize = local.length + name.length + deflated.length
  const centralSize = central.length + name.length
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10)
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(localSize, 16)
  return Buffer.concat([local, name, deflated, central, name, end])
}

const openHarness = async (page: Page, scripts: unknown[] = []): Promise<string[]> => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => localStorage.setItem('mina.locale', 'zh-Hans'))
  await page.route('**/api/scripts?**', (route) => route.fulfill({ json: { items: scripts } }))
  await page.setViewportSize({ height: 800, width: 1280 })
  await page.goto(harness)
  await expect(page.getByRole('dialog')).toBeVisible()
  return errors
}

test('a pasted feature-length script scrolls inside the paste box', async ({ page }) => {
  const errors = await openHarness(page)
  const dialog = page.getByRole('dialog')
  const paste = dialog.getByRole('textbox', { name: '' }).first()

  // Set through the native setter: Playwright's fill types a 30k-character
  // script one commit at a time, which is the test being slow, not the box.
  await paste.evaluate((element, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
    setter?.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  }, '第 1 集\n阿岚站在码头上。\n'.repeat(2_000))

  // The regression: an auto-sizing textarea grew with the pasted script until
  // the dialog ran past the bottom of the window.
  const box = (await dialog.boundingBox())!
  expect(box.height).toBeLessThanOrEqual(800)
  expect(box.y).toBeGreaterThanOrEqual(0)
  expect(await paste.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await expect(dialog.getByText('/ 500,000 字符')).toBeVisible()
  await expect(dialog.getByRole('button', { name: '导入并分集' })).toBeEnabled()
  expect(errors).toEqual([])
})

test('episode length is set in minutes and seconds, by preset or by stepper', async ({ page }) => {
  const errors = await openHarness(page)
  const dialog = page.getByRole('dialog')
  const duration = dialog.getByRole('group', { name: '单集时长' })
  const minutes = duration.getByRole('spinbutton', { name: '分钟' })
  const seconds = duration.getByRole('spinbutton', { name: '秒' })

  await expect(minutes).toHaveValue('3')
  await expect(dialog.getByText('每集约 3 分钟。')).toBeVisible()

  await dialog.getByRole('button', { name: '1 分 30 秒' }).click()
  await expect(minutes).toHaveValue('1')
  await expect(seconds).toHaveValue('30')
  await expect(dialog.getByText('每集约 1 分 30 秒。')).toBeVisible()

  // Seconds step by 5 and stop at the ends of their range rather than wrapping.
  await duration.getByRole('button', { name: '增加' }).nth(1).click()
  await expect(seconds).toHaveValue('35')
  await minutes.fill('12')
  await expect(dialog.getByText('每集约 12 分 35 秒。')).toBeVisible()

  await seconds.fill('0')
  await expect(duration.getByRole('button', { name: '减少' }).nth(1)).toBeDisabled()
  expect(errors).toEqual([])
})

test('reads Word, text and Markdown files and names the formats it refuses', async ({ page }) => {
  const errors = await openHarness(page)
  const dialog = page.getByRole('dialog')
  const paste = dialog.getByRole('textbox', { name: '' }).first()
  const file = page.locator('input[type=file]')

  await file.setInputFiles({ buffer: wordFile(['第 1 集', '阿岚：你来了。']), name: '开场.docx', mimeType: '' })
  await expect(paste).toHaveValue('第 1 集\n阿岚：你来了。')
  await expect(dialog.getByText('已读取《开场.docx》，可以直接修改。')).toBeVisible()

  await file.setInputFiles({ buffer: Buffer.from('# 第 2 集'), name: 'next.md', mimeType: 'text/markdown' })
  await expect(paste).toHaveValue('# 第 2 集')

  await file.setInputFiles({ buffer: Buffer.from('%PDF-1.7'), name: 'script.pdf', mimeType: 'application/pdf' })
  await expect(dialog.getByRole('alert')).toContainText('只支持 Word（.docx）、TXT 和 Markdown')
  // A refused file must not replace what the writer already has in the box.
  await expect(paste).toHaveValue('# 第 2 集')
  expect(errors).toEqual([])
})

const episodes = (numbers: number[]): string => numbers.map((number) =>
  `第${number}集\n${number}-1 日/外 山门\n△门开了。\n甲：原话。\n`).join('\n')

test('a script that writes the same episodes twice is resolved before it is submitted', async ({ page }) => {
  const errors = await openHarness(page)
  const dialog = page.getByRole('dialog')
  const paste = dialog.getByRole('textbox', { name: '' }).first()
  const kept = episodes([1, 2, 3, 4])

  // 家父镇北王: an alternate ending, under the label its author wrote.
  await paste.fill(`${kept}\n【结局第二版本（不上船）】\n\n${episodes([3, 4])}`)

  await expect(dialog.getByText('识别到 6 集')).toBeVisible()
  await expect(dialog.getByText('第 3–4 集写了两遍')).toBeVisible()
  await expect(dialog.getByText('【结局第二版本（不上船）】')).toBeVisible()
  await expect(dialog.getByText('默认两段都导入，后一段将成为第 5–6 集。')).toBeVisible()
  // Nothing about this blocks the import; both takes go in unless told otherwise.
  await expect(dialog.getByRole('button', { name: '导入并分集' })).toBeEnabled()

  await dialog.getByRole('button', { name: '不导入这一段' }).click()
  await expect(paste).toHaveValue(`${kept}\n`)
  await expect(dialog.getByText('识别到 4 集')).toBeVisible()

  await dialog.getByRole('button', { name: '撤销' }).click()
  await expect(dialog.getByText('第 3–4 集写了两遍')).toBeVisible()
  expect(errors).toEqual([])
})

test('the workbench tab explains an empty library and ranges a chosen script', async ({ page }) => {
  const errors = await openHarness(page)
  const dialog = page.getByRole('dialog')

  await dialog.getByRole('tab', { name: /从剧本工作台导入/ }).click()
  await expect(dialog.getByText('还没有已完成的剧本。先去剧本工作台写一部，完成后就能导入。')).toBeVisible()
  await expect(dialog.getByRole('link', { name: '打开剧本工作台' })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '导入并分集' })).toBeDisabled()
  expect(errors).toEqual([])
})

test('a finished script imports by episode range', async ({ page }) => {
  const now = '2026-09-07T00:00:00.000Z'
  const errors = await openHarness(page, [{
    accountId: 'account', batchSize: 5, createdAt: now, id: 'script_done', locale: 'zh-Hans',
    status: 'completed', title: '夏日回信', totalEpisodes: 12, updatedAt: now,
  }])
  const dialog = page.getByRole('dialog')

  await dialog.getByRole('tab', { name: /从剧本工作台导入/ }).click()
  await dialog.getByRole('combobox').click()
  await page.getByRole('option', { name: /夏日回信/ }).click()

  await expect(dialog.getByText('将导入第 1 集到第 12 集，共 12 集。')).toBeVisible()
  const range = dialog.getByRole('spinbutton', { name: '起始集' })
  await range.fill('3')
  await expect(dialog.getByText('将导入第 3 集到第 12 集，共 10 集。')).toBeVisible()

  await dialog.getByRole('button', { name: '导入并分集' }).click()
  await expect(page.getByTestId('submitted')).toContainText('"from":3')
  await expect(page.getByTestId('submitted')).toContainText('"to":12')
  expect(errors).toEqual([])
})
