/** 桌面上的工作区切换、纯文字创作与旧数据恢复。 */
import { expandSidebar } from './helpers/sidebar.ts'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, test } from 'playwright/test'
import { withApp } from './fixtures.ts'
import { openFirstSession, useChinese } from './helpers/creation.ts'

test('工作区隔离，同域画布共用角色，旧资产重启后归属稳定', async () => {
  test.setTimeout(150_000)
  await withApp(async app => {
    await app.resizeWindow(1440, 900)
    await useChinese(app.page)
    const panel = async (name: RegExp) => {
      await expandSidebar(app.page)
      await app.page.getByRole('navigation', { name: /^(Global panels|全局面板)$/u }).getByRole('button', { name }).click()
    }
    const button = (name: RegExp) => app.page.getByRole('button', { name, exact: true })
    const showAllWorkspaces = async () => {
      await button(/Filter by workspace|按工作区筛选/u).click()
      await app.page.getByRole('menuitem', { name: /^(All workspaces|全部工作区)$/u }).click()
    }
    const shot = (name: string) => app.page.screenshot({ animations: 'disabled', path: test.info().outputPath(name + '.png') })
    const captureCopy = async (name: string) => {
      await app.page.mouse.move(1, 1)
      for (const colorScheme of ['dark', 'light'] as const) {
        await app.page.emulateMedia({ colorScheme })
        await expect(app.page.locator('body')).toHaveCSS('background-color',
          colorScheme === 'dark' ? 'rgb(37, 36, 33)' : 'rgb(250, 249, 246)')
        await shot(name + '-' + colorScheme)
      }
    }
    const rows = (sql: string, ...params: string[]) => {
      const db = new DatabaseSync(join(app.home, 'hua.db'), { readOnly: true })
      try { return db.prepare(sql).all(...params) } finally { db.close() }
    }
    const scripts = app.page.getByTestId(/^playbook-script-card-/u)
    const write = async (title: string) => {
      await panel(/^(Writing|文字创作)$/u)
      await expect(app.page.getByRole('button', { name: /Filter by workspace|按工作区筛选/u })).toHaveCount(0)
      await app.page.getByTestId('playbooks-new-script-button').click()
      const modal = app.page.getByTestId('create-script-modal')
      await modal.getByTestId('create-script-title').fill(title)
      await modal.getByTestId('create-script-story').fill('风雪将至，林岚收到了来自海边的信。')
      await modal.getByRole('button', { name: /^(Create work|新建作品)$/u }).click()
      await expect(app.page.getByTestId('script-detail-title')).toHaveText(title)
      await app.page.getByTestId('script-detail-back').click()
      await expect(scripts.filter({ hasText: title })).toHaveCount(1)
    }
    const role = async (description: string, hasScript: boolean) => {
      await app.openCanvas()
      await app.openAssetsBoard()
      const guide = app.page.getByTestId('hua-assets-empty')
      await expect(guide.getByRole('button')).toHaveText(hasScript ? '让助手从剧本里提取' : '手动新建')
      await expect(guide.getByRole('alert')).toHaveCount(0)
      await app.page.getByTestId('hua-assets-board').getByRole('button', { name: /^(Create manually|手动新建)$/u }).click()
      await app.page.getByPlaceholder(/Enter a clear name|输入清晰/u).fill('林岚')
      await app.page.getByPlaceholder(/Describe appearance|补充外貌/u).fill(description)
      await button(/^(Create asset|创建资产)$/u).click()
      await expect(app.page.getByTestId('hua-asset-detail-panel')).toContainText('林岚')
    }
    // 先在空白会话中核对工作区，写作不改变该会话。
    const { row: session } = await openFirstSession(app.page)
    const workspace = button(/^(Choose workspace|选择工作区)$/u)
    await expect(workspace).toHaveText(/^(Default workspace|默认工作区)$/u)
    const original = await session.getAttribute('data-row-key')
    if (!original) throw new Error('未找到默认工作区的会话')
    await write('海边来信')
    expect(rows('SELECT id FROM canvases')).toHaveLength(0)
    const library = app.page.getByTestId('hua-library')
    const roles = library.getByTestId(/^hua-library-story-/u)
    const copyButton = roles.getByRole('button', { name: /^(Copy to workspace…|复制到工作区…)$/u })
    await role('守塔人', true)
    await panel(/^(Assets|资产)$/u)
    await expect(roles).toContainText('林岚')
    await expect(copyButton).toHaveCount(0)
    await app.openCanvas()
    const [first, second] = rows('SELECT id,project_id FROM canvases ORDER BY created_at,id')
    expect(first?.project_id).toBeTruthy()
    expect(second?.project_id).toBe(first?.project_id)
    expect(rows('SELECT scope_id FROM story_assets')).toEqual([{ scope_id: first?.project_id }])

    const path = join(app.home, '雪原')
    await mkdir(path)
    await app.page.keyboard.press('ControlOrMeta+o')
    const picker = app.page.getByRole('dialog')
    await picker.getByText('雪原', { exact: true }).click()
    await picker.getByRole('button', { name: /^(Open|打开) 雪原$/u }).click()
    await expect(workspace).toHaveText('雪原')
    await expect(session).toHaveAttribute('aria-selected', 'true')
    await expect(session).not.toHaveAttribute('data-row-key', original)
    await role('列车长', true)
    const snow = rows('SELECT project_id FROM canvas_workspaces WHERE path=?', path)[0]?.project_id
    expect(snow).toBeTruthy()
    expect(rows("SELECT scope_id FROM story_assets WHERE description='列车长'")).toEqual([{ scope_id: snow }])
    await panel(/^(Assets|资产)$/u)
    await expect(roles).toHaveCount(2)
    const workspaceFilter = library.getByRole('button', { name: /^(Workspace |工作区 )/u })
    await workspaceFilter.click()
    await app.page.getByRole('menuitem', { name: '雪原' }).click()
    await expect(roles).toHaveCount(1)
    await library.getByRole('button', { name: /^(Canvas |所属画布 )/u }).click()
    await app.page.getByRole('menuitem', { name: /Untitled canvas|未命名画布/u }).click()
    await library.getByRole('searchbox').fill('列车长')
    await expect(roles).toHaveCount(1)
    await expect(roles).toContainText('雪原')
    await expect(copyButton).toBeVisible()
    await workspaceFilter.click()
    await app.page.getByRole('menuitem', { name: /^(All workspaces|全部工作区)$/u }).click()
    await library.getByRole('searchbox').fill('守塔人')
    await expect(roles).toHaveCount(1)
    await expect(roles).not.toContainText('雪原')
    await captureCopy('copy-asset')
    await copyButton.click()
    const copy = app.page.getByTestId('hua-assets-copy-dialog')
    const target = copy.getByRole('button', { name: /Destination workspace|目标工作区/u })
    await expect(target).toContainText('雪原')
    await target.click()
    await expect(app.page.getByRole('menuitem')).toHaveCount(1)
    await app.page.getByRole('menuitem', { name: '雪原' }).click()
    await copy.getByRole('button', { name: /^(Copy|复制)$/u }).click()
    await expect(copy).toContainText(/already exists|同名资产/u)
    await expect(copy.getByRole('alert')).toContainText('雪原')
    await copy.getByRole('textbox').fill('守塔人林岚')
    await expect(copy.getByRole('alert')).toHaveCount(0)
    await captureCopy('copy-dialog')
    await copy.getByRole('button', { name: /^(Copy|复制)$/u }).click()
    await expect(app.page.getByRole('status').filter({ hasText: '守塔人林岚' })).toContainText('雪原')
    await workspaceFilter.click()
    await app.page.getByRole('menuitem', { name: '雪原' }).click()
    await expect(roles).toContainText('守塔人林岚')
    await library.getByRole('searchbox').fill('列车长')
    await roles.getByRole('button', { name: /林岚/u }).click()
    await expect(app.page.getByTestId('hua-asset-detail-panel')).toContainText('列车长')
    await write('雪原夜车')
    const domains = rows('SELECT DISTINCT scope_id FROM scripts')
    expect(domains).toHaveLength(1)
    expect([first?.project_id, snow]).not.toContain(domains[0]?.scope_id)
    expect(rows("SELECT id FROM script_methods WHERE library_state='builtin'")).toHaveLength(1)
    await expect(scripts).toHaveCount(2)
    await expect(scripts.filter({ hasText: '海边来信' })).toHaveCount(1)
    await shot('writing')
    expect(rows('SELECT DISTINCT project_id FROM canvases')).toHaveLength(2)
    const assets = rows('SELECT id,scope_id,name,ref_key,description FROM story_assets ORDER BY id')
    expect(assets.map(item => item.description)).toEqual(['守塔人', '列车长', '守塔人'])
    expect(assets[2]?.scope_id).toBe(assets[1]?.scope_id)
    expect(assets[0]?.scope_id).not.toBe(assets[1]?.scope_id)
    expect(assets[0]?.ref_key).toBe(assets[1]?.ref_key)

    // 复原旧版独立画布的数据布局，保留其主会话。
    const db = new DatabaseSync(join(app.home, 'hua.db'))
    try {
      db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
      for (const table of ['story_assets', 'story_asset_variants']) {
        db.prepare(`UPDATE ${table} SET scope_kind='canvas',scope_id=? WHERE scope_id=?`).run(String(first?.id), String(first?.project_id))
      }
      db.prepare('UPDATE canvases SET project_id=NULL WHERE id=?').run(String(first?.id))
      db.exec('COMMIT')
    } finally {
      db.close()
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      await app.restart()
      await panel(/^(Canvas|画布)$/u)
      await showAllWorkspaces()
      await expect(button(/^(Untitled canvas|未命名画布)/u)).toHaveCount(3)
      expect(rows('SELECT id,scope_id,name,ref_key,description FROM story_assets ORDER BY id')).toEqual(assets)
      expect(rows("SELECT id FROM story_asset_variants WHERE scope_kind='canvas'")).toHaveLength(0)
      if (attempt === 0) await shot('canvases')
    }
  })
})
