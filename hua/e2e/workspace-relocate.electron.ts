/** 工作区文件夹在应用外改名后，重新关联原来的创作数据。 */
import { expandSidebar } from './helpers/sidebar.ts'
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test, type Page } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { openFirstSession, sendOrdinaryMessage } from './helpers/creation.ts'

async function openSessionRow(page: Page, key: string) {
  const row = page.locator(`[data-row-key="${key}"]`)
  await expect(row).toBeVisible()
  // 窄侧栏中，悬停时出现的操作按钮会覆盖行中心。
  await row.press('Enter')
  await expect(row).toHaveAttribute('aria-selected', 'true')
}

async function useChinese(page: Page) {
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Settings' }).click()
  await dialog.getByRole('button', { name: 'General', exact: true }).click()
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('menuitem', { name: '中文' }).click()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
}

test('移动工作区后恢复原画布、任务历史、角色和作品', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    const { page, home } = app
    await app.resizeWindow(1440, 900)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const dialog = page.getByRole('dialog')
    await useChinese(page)
    const original = join(home, '海边来信')
    await mkdir(original)
    const choose = async (name: string) => {
      await dialog.getByText(name, { exact: true }).click()
      await dialog.getByRole('button', { name: '打开 ' + name }).click()
    }
    await page.keyboard.press('ControlOrMeta+o')
    await choose('海边来信')
    const picker = button('选择工作区')
    await expect(picker).toHaveText('海边来信')
    await app.openCanvas()
    await button('新建节点').click()
    await page.locator('[data-node-kind="image_generation"]').click()
    await page.getByTestId('generation-composer').locator('textarea').first().fill('薄雾中，第一缕晨光越过海平线，灯塔下站着守塔人')
    await page.getByTestId('node-run-button').click()
    await expect(page.locator('.react-flow__node-image_generation img').first()).toBeVisible()
    await app.openAssetsBoard()
    await page.getByTestId('hua-assets-board').getByRole('button', { name: '手动新建', exact: true }).click()
    await page.getByPlaceholder(/输入清晰/u).fill('林岚')
    await page.getByPlaceholder(/补充外貌/u).fill('守塔人，身穿深蓝色雨衣')
    await button('创建资产').click()
    await expect(page.getByTestId('hua-asset-detail-panel')).toContainText('林岚')
    await expandSidebar(page)
    await button('文字创作').click()
    await page.getByTestId('playbooks-new-script-button').click()
    const modal = page.getByTestId('create-script-modal')
    await modal.getByTestId('create-script-title').fill('守塔人的清晨')
    await modal.getByTestId('create-script-story').fill('天还没亮，林岚在灯塔下捡到一封信。')
    await modal.getByRole('button', { name: '新建作品' }).click()
    await expect(page.getByTestId('script-detail-title')).toHaveText('守塔人的清晨')
    await page.getByTestId('script-detail-back').click()
    await button('新建会话').last().click()
    await expect(picker).toHaveText('海边来信')
    await picker.click()
    await expect(page.getByRole('menuitem', { name: '海边来信', exact: true })).toBeEnabled()
    await page.keyboard.press('Escape')
    await expect(picker).toHaveAttribute('aria-expanded', 'false')
    const snapshot = () => {
      const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
      try {
        return {
          projects: db.prepare('SELECT project_id FROM canvas_workspaces ORDER BY project_id').all(),
          canvases: db.prepare('SELECT id,project_id,session_id FROM canvases').all(),
          tasks: db.prepare('SELECT id,status FROM gen_tasks').all(),
        }
      } finally {
        db.close()
      }
    }
    const before = snapshot()
    expect(before.tasks).toHaveLength(1)
    await rename(original, join(home, '海边来信·终稿'))
    for (const [width, height, colorScheme] of [[1440, 900, 'light'], [1440, 900, 'dark'], [1024, 700, 'light']] as const) {
      await app.resizeWindow(width, height)
      await page.emulateMedia({ colorScheme })
      await expect(page.locator('body')).toHaveCSS('background-color',
        colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
      await picker.click()
      await expect(page.getByRole('menuitem').filter({ hasText: '海边来信' })).toContainText('找不到文件夹', { timeout: 5000 })
      await page.mouse.move(1, 1)
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(`workspace-${width}-${colorScheme}.png`) })
      await page.keyboard.press('Escape')
    }
    const captureDialog = async (name: string) => {
      await expect(dialog).toHaveCSS('width', '440px')
      await expect(dialog.getByRole('heading')).toHaveCSS('font-weight', '600')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
      await page.emulateMedia({ colorScheme: 'dark' })
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(37, 36, 33)')
      await page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '-dark.png') })
      await page.emulateMedia({ colorScheme: 'light' })
      await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(250, 249, 246)')
    }
    await page.keyboard.press('ControlOrMeta+o')
    await choose('海边来信·终稿')
    await expect(dialog).toContainText('这是移动后的工作区吗')
    await expect(dialog.getByRole('button', { name: '是，重新指定' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: '不是，单独添加' })).toBeVisible()
    await captureDialog('suggestion')
    await dialog.getByRole('button', { name: '取消' }).click()
    await expect(dialog).toHaveCount(0)
    expect(snapshot()).toEqual(before)
    await mkdir(join(home, '其他影片'))
    await picker.click()
    await page.getByRole('menuitem').filter({ hasText: '找不到文件夹' }).click()
    await expect(dialog).toContainText(original)
    await captureDialog('locate')
    await dialog.getByRole('button', { name: '重新指定文件夹' }).click()
    await choose('其他影片')
    await expect(dialog).toContainText('此文件夹无法关联')
    expect(snapshot()).toEqual(before)
    await dialog.getByRole('button', { name: '重新选择' }).click()
    await choose('海边来信·终稿')
    await expect(dialog).toHaveCount(0, { timeout: 5000 })
    await expect(picker).toHaveText('海边来信')
    await app.restart()
    await app.resizeWindow(1440, 900)
    await app.page.getByRole('button', { name: '新建会话', exact: true }).last().click()
    await app.page.getByRole('button', { name: '选择工作区' }).click()
    await app.page.getByRole('menuitem', { name: '海边来信', exact: true }).click()
    await expect(app.page.getByRole('button', { name: '选择工作区' })).toHaveText('海边来信')
    await app.reopenCanvas(/未命名画布/u)
    const node = app.page.locator('.react-flow__node-image_generation')
    await expect(node.getByRole('img').first()).toBeVisible()
    await node.click()
    await app.page.locator('[data-node-toolbar]').getByRole('button', { name: /历史/u }).click()
    await expect(app.page.locator('[data-history-task]')).toHaveCount(1)
    await app.page.locator('[data-node-history] header button').click()
    await app.openAssetsBoard()
    await expect(app.page.getByTestId('hua-assets-board')).toContainText('林岚')
    await expandSidebar(app.page)
    await app.page.getByRole('button', { name: '文字创作', exact: true }).click()
    await app.page.getByTestId(/^playbook-script-card-/u).filter({ hasText: '守塔人的清晨' }).click()
    await expect(app.page.getByTestId('script-detail-title')).toHaveText('守塔人的清晨')
    expect(snapshot()).toEqual(before)
  })
})

test('添加改名目录时确认关联，原对话可继续发送消息', async () => {
  await withApp(async app => {
    const { page, home } = app
    const add = async (folder: string) => {
      await page.keyboard.press('ControlOrMeta+o')
      const dialog = page.getByRole('dialog')
      await dialog.getByText(folder, { exact: true }).click()
      await dialog.getByRole('button', { name: 'Open ' + folder }).click()
    }
    const original = join(home, '北岸')
    await mkdir(original)
    await add('北岸')
    const picker = page.getByRole('button', { name: 'Choose workspace' })
    await expect(picker).toHaveText('北岸')
    await sendOrdinaryMessage(page, '海边灯塔的清晨')
    const replies = page.locator('[data-ordinary=true]').getByText('Hua mock reply', { exact: true })
    await expect(replies).toHaveCount(1)
    const selected = page.locator('[data-row-key^="session:"][aria-selected=true]')
    const key = await selected.getAttribute('data-row-key')
    if (!key) throw new Error('未找到原工作区会话')
    await rename(original, join(home, '北岸第二季'))
    await add('北岸第二季')
    await page.getByRole('button', { name: 'Yes, reconnect' }).click()
    await expect(picker).toHaveText('北岸')
    await writeFile(original, '旧路径已被占用')
    const restored = await app.restart()
    await openSessionRow(restored, key)
    const history = restored.locator('[data-ordinary=true]').getByText('Hua mock reply', { exact: true })
    await expect(history).toHaveCount(1)
    await sendOrdinaryMessage(restored, '继续写守塔人的故事')
    await expect(restored.getByRole('button', { name: /^Completed in/u })).toHaveCount(2)
    await expect(history).toHaveCount(2)
  })
})

test('设备号变化后重启，原会话可以继续发送并打开已有画布', async () => {
  await withApp(async app => {
    const { page, home } = app
    await openFirstSession(page)
    await sendOrdinaryMessage(page, '海边灯塔的清晨')
    await expect(page.getByRole('button', { name: /^Completed in/u })).toHaveCount(1)
    const key = await page.locator('[data-row-key^="session:"][aria-selected=true]').getAttribute('data-row-key')
    if (!key) throw new Error('未找到原工作区会话')
    await app.openCanvas()
    const file = join(home, 'dsh', 'storages', 'workspace.json')
    const restored = await app.restart(undefined, async () => {
      const text = await readFile(file, 'utf8')
      const changed = text.replace(/("directoryKey"\s*:\s*")\d+:/gu, '$1' + '999999999999:')
      expect(changed).not.toBe(text)
      await writeFile(file, changed)
    })
    await openSessionRow(restored, key)
    const history = restored.locator('[data-ordinary=true]').getByText('Hua mock reply', { exact: true })
    await expect(history).toHaveCount(1)
    await sendOrdinaryMessage(restored, '再写一段')
    await expect(restored.getByRole('button', { name: /^Completed in/u })).toHaveCount(2)
    await expect(history).toHaveCount(2)
    await app.reopenCanvas()
    expect(await readFile(file, 'utf8')).not.toContain('999999999999:')
  })
})

test('工作区被拒绝访问或移走时，区分授权提示和会话、画布的重新指定入口', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    const { page, home } = app
    await useChinese(page)
    const dialog = page.getByRole('dialog')
    const original = join(home, '灯塔')
    const moved = join(home, '灯塔终稿')
    await mkdir(original)
    await page.keyboard.press('ControlOrMeta+o')
    const choose = async () => {
      await dialog.getByRole('list').getByRole('button', { name: '灯塔', exact: true }).click()
      await dialog.getByRole('button', { name: '打开 灯塔' }).click()
    }
    await choose()
    await expect(page.getByRole('button', { name: '选择工作区' })).toHaveText('灯塔')
    await sendOrdinaryMessage(page, '海边灯塔的清晨')
    await expect(page.locator('[data-ordinary=true]').getByText('Hua mock reply', { exact: true })).toHaveCount(1)
    const key = await page.locator('[data-row-key^="session:"][aria-selected=true]').getAttribute('data-row-key')
    if (!key) throw new Error('未找到原工作区会话')
    await app.openCanvas()
    const session = page.locator(`[data-row-key="${key}"]`)
    await expandSidebar(page)
    await openSessionRow(page, key)
    await expect(page.locator('[data-ordinary=true]').getByText('Hua mock reply', { exact: true })).toBeVisible()
    const start = page.getByRole('button', { name: '新建会话', exact: true }).last()
    await chmod(original, 0)
    try {
      await start.click()
      await expect(dialog).toContainText('系统设置')
      await expect(dialog).not.toContainText('找不到文件夹')
      await page.screenshot({ path: test.info().outputPath('permission.png') })
      await dialog.getByRole('button', { name: '取消' }).click()
    } finally {
      await chmod(original, 0o700)
    }
    await rename(original, moved)
    const locate = dialog.getByRole('button', { name: '重新指定文件夹' })
    const checkRecovery = async () => {
      await expect(locate).toBeVisible()
      await expect(dialog).toContainText(original)
      await expect(dialog).toContainText('文件夹可能被移动或改名')
      await expect(page.locator('body')).not.toContainText(/gateway\/|workspace\//u)
    }
    await start.click()
    await checkRecovery()
    await dialog.getByRole('button', { name: '取消' }).click()
    await app.reopenCanvas()
    await checkRecovery()
    await page.screenshot({ path: test.info().outputPath('canvas-recovery.png') })
    await dialog.getByRole('button', { name: '取消' }).click()
    await expandSidebar(page)
    await openSessionRow(page, key)
    await checkRecovery()
    await dialog.getByRole('button', { name: '取消' }).click()
    const conversation = page.locator('[data-ordinary=true]')
    const input = conversation.locator('[data-composer-input][contenteditable=true]')
    const send = conversation.getByRole('button', { name: '发送消息', exact: true })
    await input.fill('继续写守塔人的故事')
    await send.click()
    await checkRecovery()
    await expect(input).toHaveText('继续写守塔人的故事')
    await rename(moved, original)
    await locate.click()
    await choose()
    await expect(dialog).toHaveCount(0)
    await expect(session).toHaveAttribute('aria-selected', 'true')
    await expect(input).toHaveText('继续写守塔人的故事')
    await send.click()
    await expect(conversation.getByText('Hua mock reply', { exact: true })).toHaveCount(2)
  })
})
