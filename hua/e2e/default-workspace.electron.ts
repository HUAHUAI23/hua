/** Fresh product profile with isolated Linux account directories. */
import { DatabaseSync } from 'node:sqlite'
import { realpathSync, statSync } from 'node:fs'
import { chmod, mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'

test.skip(process.platform !== 'linux', 'Linux XDG account fixture')

async function prepareHome(home: string, state: 'normal' | 'missing' | 'readonly') {
  const documents = join(home, 'Documents')
  if (state === 'missing') return
  await mkdir(join(home, '.config'), { recursive: true })
  await writeFile(join(home, '.config/user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n')
  await mkdir(documents)
  if (state === 'readonly') await chmod(documents, 0o555)
}

for (const state of ['normal', 'missing', 'readonly'] as const) {
  test(`首次启动自动创建可写工作区 · ${state}`, async () => {
    await withApp(async ({ page, home }) => {
      await page.getByRole('button', { name: /^(New session|新建会话)$/u }).first().click()
      const base = state === 'normal' ? join(home, 'Documents') : home
      const path = join(base, 'deepseek-harness', 'default-workspace')
      await expect.poll(() => statSync(path, { throwIfNoEntry: false })?.isDirectory()).toBe(true)
      await writeFile(join(path, 'draft.txt'), '初稿')
      await expect(page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u })).toHaveText(/Default workspace|默认工作区/u)
    }, { models: 'product', prepareHome: home => prepareHome(home, state) })
  })
}

test('默认位置均不可用时直接选择系统文件夹，取消后可重试并保留画布页输入', async () => {
  await withApp(async ({ page, home, electron }) => {
    const chosen = join(home, 'drafts')
    await mkdir(chosen)
    await electron().evaluate(({ dialog }, path) => {
      let canceled = true
      dialog.showOpenDialog = async () => {
        if (canceled) {
          canceled = false
          return { canceled: true, filePaths: [] }
        }
        return { canceled: false, filePaths: [path] }
      }
    }, chosen)
    const notice = page.getByRole('alert').filter({ hasText: /Check that the default folder is writable|请检查默认目录是否可写/u })
    const choose = notice.getByRole('button', { name: /Choose folder|选择文件夹/u })
    await expect(choose).toBeVisible()
    await page.getByRole('button', { name: /^(Search sessions|搜索会话)$/u }).click()
    const search = page.getByPlaceholder(/Search session names|搜索会话名称/u)
    await search.fill('雨后山茶')
    await page.screenshot({ path: test.info().outputPath('recovery.png') })
    await choose.click()
    await expect(choose).toBeVisible()
    await choose.click()
    await expect(notice).toBeHidden()
    await expect(search).toHaveValue('雨后山茶')
    await expect(page.getByRole('button', { name: /^(New canvas|新建画布)$/u })).toBeVisible()
    await page.getByRole('button', { name: /^(New session|新建会话)$/u }).first().click()
    await expect(page.getByRole('button', { name: /^(Choose workspace|选择工作区)$/u })).toHaveText('drafts')
  }, {
    models: 'product',
    prepareHome: async home => { await writeFile(join(home, 'deepseek-harness'), 'occupied') },
  })
})

test('默认目录恢复可写后重试只新建一张画布', async () => {
  await withApp(async ({ page, home }) => {
    await page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name: /^(Canvas|画布)$/u }).click()
    await page.getByRole('list').getByRole('button', { name: /^(New canvas|新建画布)$/u }).click()
    const failure = page.getByRole('alert').filter({ hasText: /default workspace is writable|默认工作区可写/u })
    await expect(failure).toBeVisible()
    await unlink(join(home, 'deepseek-harness'))
    await failure.getByRole('button', { name: /^(Retry|重试)$/u }).click()
    await expect(page.getByRole('heading', { name: /Untitled canvas 1|未命名画布 1/u })).toBeVisible()
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const rows = db.prepare('SELECT path FROM canvases LEFT JOIN canvas_workspaces USING (project_id)').all()
      expect(rows).toEqual([{ path: realpathSync(join(home, 'deepseek-harness', 'default-workspace')) }])
    } finally {
      db.close()
    }
  }, {
    models: 'product',
    prepareHome: async home => { await writeFile(join(home, 'deepseek-harness'), 'occupied') },
  })
})

test('重启后画布首页和立即新建的画布都使用上次选择的非默认工作区', async () => {
  await withApp(async app => {
    const { page, home } = app
    const folder = join(home, '北岸')
    await mkdir(folder)
    await page.keyboard.press('ControlOrMeta+o')
    const dialog = page.getByRole('dialog')
    await dialog.getByText('北岸', { exact: true }).click()
    await dialog.getByRole('button', { name: 'Open 北岸' }).click()
    await expect(page.getByRole('button', { name: 'Choose workspace' })).toHaveText('北岸')
    await app.openCanvas()

    const restored = await app.restart()
    const gallery = restored.getByRole('list')
    await expect(gallery.getByTitle('Untitled canvas 1', { exact: true })).toBeVisible()
    await restored.screenshot({ path: test.info().outputPath('restored-home.png') })
    const next = await app.restart()
    await next.getByRole('list').getByRole('button', { name: 'New canvas' }).click()
    await expect(next.getByRole('heading', { name: 'Untitled canvas 2' })).toBeVisible()
    const db = new DatabaseSync(join(home, 'hua.db'), { readOnly: true })
    try {
      const rows = db.prepare('SELECT path FROM canvases LEFT JOIN canvas_workspaces USING (project_id)').all()
      expect(rows).toEqual([{ path: realpathSync(folder) }, { path: realpathSync(folder) }])
    } finally {
      db.close()
    }
  })
})
